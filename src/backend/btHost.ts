import {
    BT_EVENT,
    BridgeResponder,
    DEFAULT_DEADLINE_MS,
    isRequest,
    jsonPayload,
    PAK_ERR,
    type BtEvent,
    type OpResult,
} from "./moduleBridge.js";
import { PakDeviceFilter } from "./libpak.js";
import {
    bleOptionalManufacturerData,
    bleOptionalServices,
    blePickerFilters,
    mfrBlob,
    mfrEntriesFromAdvertisement,
    normUuid,
    type MfrEntry,
    type PakBluetoothFilter,
} from "./manifest.js";
import type { AdvDump } from "./advdump.js";
import { isLinuxPlatform } from "./platform.js";

/** Info the wizard needs after a radio grant: the device id, its display
 * name (for the BlueZ dump command), and how much advertisement data the
 * platform captured (0 on Linux - no watchAdvertisements there). */
export interface BtGrant {
    deviceId: string;
    name: string;
    advCount: number;
    mfrCount: number;
}

// Minimal Web Bluetooth surface (not in TS DOM libs).
interface BtCharacteristic {
    uuid: string;
    properties: Record<string, boolean>;
    value: DataView | null;
    readValue(): Promise<DataView>;
    writeValueWithResponse(v: Uint8Array): Promise<void>;
    writeValueWithoutResponse(v: Uint8Array): Promise<void>;
    startNotifications(): Promise<BtCharacteristic>;
    stopNotifications(): Promise<BtCharacteristic>;
    addEventListener(t: "characteristicvaluechanged", cb: () => void): void;
}
interface BtService {
    uuid: string;
    getCharacteristics(): Promise<BtCharacteristic[]>;
}
interface BtServer {
    connected: boolean;
    connect(): Promise<BtServer>;
    disconnect(): void;
    getPrimaryService(u: string): Promise<BtService>;
    getPrimaryServices(): Promise<BtService[]>;
}
interface BtDevice {
    id: string;
    name?: string;
    gatt: BtServer;
    watchAdvertisements?: (o?: { signal?: AbortSignal }) => Promise<void>;
    addEventListener(t: string, cb: (ev: any) => void): void;
    removeEventListener?(t: string, cb: (ev: any) => void): void;
}
interface BluetoothApi {
    getAvailability(): Promise<boolean>;
    requestDevice(o: {
        filters?: { services?: string[]; namePrefix?: string }[];
        optionalServices?: string[];
        optionalManufacturerData?: number[];
        acceptAllDevices?: boolean;
    }): Promise<BtDevice>;
}
interface SerialPortLike {
    open(o: { baudRate: number; bufferSize?: number }): Promise<void>;
    close(): Promise<void>;
    readable: ReadableStream<Uint8Array> | null;
    writable: WritableStream<Uint8Array> | null;
    connected?: boolean;
    addEventListener?(t: "connect" | "disconnect", cb: () => void): void;
    getInfo(): { bluetoothServiceClassId?: string };
}
interface SerialApi {
    requestPort(o?: {
        filters?: { bluetoothServiceClassId?: string }[];
        allowedBluetoothServiceClassIds?: string[];
    }): Promise<SerialPortLike>;
    getPorts(): Promise<SerialPortLike[]>;
}

const btApi = (): BluetoothApi | null =>
    (navigator as any).bluetooth ?? null;
const serialApi = (): SerialApi | null => (navigator as any).serial ?? null;

function dvBytes(v: DataView): Uint8Array {
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
}

interface GattEntry {
    deviceId: string;
    device: BtDevice;
    server: BtServer | null;
    services: BtService[] | null;
    /** Service UUIDs captured from advertisements (index 0 = the one brand
     * matching code expects first). */
    advUuids: string[];
    /** Manufacturer data from advertisements (cid + payload, no empty blobs). */
    mfr: MfrEntry[];
    /** Device name from the advertisement, if the GATT device lacks one. */
    advName: string;
    /** Grant filter serviceUuids + usedGattServiceUuids union (the
     * requestDevice.optionalServices allow-list). */
    grantUuids: string[];
}

interface SerialEntry {
    deviceId: string;
    port: SerialPortLike;
    open: boolean;
}

interface CharState {
    chr: BtCharacteristic;
    queue: Uint8Array[];
    cached: Uint8Array | null;
    notifying: boolean;
}

interface SockState {
    deviceId: string;
    tx: BtCharacteristic | null;
    rxId: string | null;
    queue: Uint8Array[];
    serial: SerialEntry | null;
    reader: ReadableStreamDefaultReader<Uint8Array> | null;
    writer: WritableStreamDefaultWriter<Uint8Array> | null;
    closed: boolean;
}

/**
 * Main-thread bluetooth service. Answers ModuleBridge rpc requests over the
 * session port and pushes bt-event messages back for module callbacks.
 * Real radios (Web Bluetooth GATT / Web Serial RFCOMM) are wrapped inline.
 */
export class BtHost {
    private responder: BridgeResponder;
    private gatt = new Map<string, GattEntry>();
    private serial = new Map<string, SerialEntry>();
    private chars = new Map<string, CharState>();
    private sockets = new Map<string, SockState>();
    private availability: boolean | null = null;
    private nextSerial = 1;
    private nextSock = 1;
    /** ?verbose in the URL: trace every BLE op to the console. */
    private verbose: boolean;

    constructor(
        port: MessagePort,
        sab: SharedArrayBuffer | null,
        private postEvent: (ev: BtEvent) => void
    ) {
        this.verbose =
            typeof location !== "undefined" &&
            new URLSearchParams(location.search).has("verbose");
        this.responder = new BridgeResponder(port, sab!);
        // The frontend may replace this with a router that also serves the
        // "usb" service on the same port (see Frontend.spawn).
        port.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
    }

    /** Dispatch one bridge request (public so the frontend can route
     * multiple services sharing this port). */
    handleMessage(msg: unknown): void {
        const req = msg as { seq: number; op: string; args: any };
        if (!isRequest(msg)) return;
        void this.dispatch({ op: req.op, args: req.args }).then(
            (r) => this.responder.reply(msg.seq, r.rc, r.data),
            () => this.responder.fail(msg.seq, PAK_ERR.UNDEFINED)
        );
    }

    /** User-gesture driven grant of a BLE device from the Web Bluetooth picker.
     * Filters arrive in manifest shape; a filter list with mfgData-only
     * entries (Sony) still opens the picker. opts.acceptAllDevices skips all
     * filters (workaround for bluetoothd builds that crash on multi-UUID
     * discovery filters) while optionalServices still grant GATT access. */
    async grantBle(
        filters: PakBluetoothFilter[],
        usedGattServiceUuids: string[] = [],
        opts: {
            acceptAllDevices?: boolean;
            /** Fired as soon as the picker resolves, before advertisement
             * capture (which can take seconds). */
            onPicked?: (name: string) => void;
        } = {}
    ): Promise<BtGrant> {
        const api = btApi();
        if (!api) throw new Error("Web Bluetooth unavailable in this browser");
        const picker = blePickerFilters(filters);
        const optional = bleOptionalServices(filters, usedGattServiceUuids);
        const mfrCids = bleOptionalManufacturerData(filters);
        const filtered = picker.length > 0 && !opts.acceptAllDevices;
        const request: Parameters<BluetoothApi["requestDevice"]>[0] = {
            filters: filtered ? picker : undefined,
            optionalServices: optional,
            acceptAllDevices: !filtered,
        };
        if (mfrCids.length) request.optionalManufacturerData = mfrCids;
        console.info("pak requestDevice:", request);
        const device = await api.requestDevice(request);
        opts.onPicked?.(device.name || "");
        let entry = [...this.gatt.values()].find((g) => g.device.id === device.id);
        if (!entry) {
            entry = {
                deviceId: `dev:${device.id}`,
                device,
                server: null,
                services: null,
                advUuids: [],
                mfr: [],
                advName: "",
                grantUuids: [],
            };
            this.gatt.set(entry.deviceId, entry);
            device.addEventListener("gattserverdisconnected", () => {
                if (this.verbose) {
                    console.info(`pak bt <- gattserverdisconnected ${entry!.deviceId}`);
                }
                this.invalidateGatt(entry!);
                this.postEvent({ evType: BT_EVENT.DISCONNECTED, deviceId: entry!.deviceId });
            });
        }
        entry.device = device;
        entry.grantUuids = optional;
        await this.captureAdvertisements(device, entry);
        console.info(
            `pak ads: ${entry.advUuids.length} uuids, ${entry.mfr.length} mfr`
        );
        return {
            deviceId: entry.deviceId,
            name: entry.device.name || entry.advName || "",
            advCount: entry.advUuids.length,
            mfrCount: entry.mfr.length,
        };
    }

    /**
     * Grab one advertisement in the still-active user gesture: Fuji pairing
     * needs the mfr token and Sony the full mfr payload; advertisement UUIDs
     * back isAdvertisingService/getServiceUUID. Timeout or missing API is not
     * fatal - Canon/Nikon/Ricoh can match on service UUIDs alone.
     */
    private async captureAdvertisements(
        device: BtDevice,
        entry: GattEntry
    ): Promise<void> {
        // BlueZ never delivers advertisementreceived (the API resolves and
        // sits silent on Linux) — skip the dead 8 s wait entirely there.
        if (isLinuxPlatform()) return;
        if (!device.watchAdvertisements) {
            console.warn("pak btHost: watchAdvertisements unavailable");
            return;
        }
        try {
            const ctrl = new AbortController();
            await new Promise<void>((resolve) => {
                const done = (ev?: any): void => {
                    device.removeEventListener?.("advertisementreceived", done);
                    clearTimeout(timer);
                    ctrl.abort();
                    if (ev) {
                        try {
                            entry.advUuids = ((ev.uuids ?? []) as string[]).map(normUuid);
                            entry.advName = typeof ev.name === "string" ? ev.name : "";
                            entry.mfr = mfrEntriesFromAdvertisement(
                                ev.manufacturerData ?? new Map()
                            );
                        } catch (e) {
                            console.warn("pak btHost: ad parse failed:", String(e));
                        }
                    }
                    resolve();
                };
                const timer = setTimeout(() => done(), 8_000);
                device.addEventListener("advertisementreceived", done);
                device
                    .watchAdvertisements!({ signal: ctrl.signal })
                    .catch((e) => {
                        console.warn("pak btHost: watchAdvertisements failed:", String(e));
                        done();
                    });
            });
        } catch (e) {
            console.warn("pak btHost: advertisement capture failed:", String(e));
        }
    }

    /** Saved-device reconnect: no picker. Looks the device up in the origin's
     * granted set (getDevices), rebuilds its GATT entry and returns its
     * identity. Returns null when getDevices is unavailable or the saved
     * device is no longer granted (permission revoked, forget(), pre-102
     * Chromium) — the caller then falls back to the normal picker flow. */
    async reconnectBle(deviceId: string): Promise<BtGrant> {
        const api = btApi();
        if (!api || typeof (api as any).getDevices !== "function") {
            console.info("pak saved: getDevices unavailable - using picker");
            throw new Error("not granted");
        }
        const granted: BtDevice[] = await (api as any).getDevices();
        const wanted = deviceId.replace(/^dev:/, "");
        const device = granted.find((d) => d.id === wanted);
        if (!device) {
            console.info(
                `pak saved: ${deviceId} not in granted devices - using picker`
            );
            throw new Error("not granted");
        }
        console.info(`pak saved: reconnecting to ${deviceId} without picker`);
        let entry = this.gatt.get(deviceId);
        if (!entry) {
            entry = {
                deviceId,
                device,
                server: null,
                services: null,
                advUuids: [],
                mfr: [],
                advName: "",
                grantUuids: [],
            };
            this.gatt.set(deviceId, entry);
            device.addEventListener("gattserverdisconnected", () => {
                if (this.verbose) {
                    console.info(`pak bt <- gattserverdisconnected ${entry!.deviceId}`);
                }
                this.invalidateGatt(entry!);
                this.postEvent({ evType: BT_EVENT.DISCONNECTED, deviceId: entry!.deviceId });
            });
        }
        entry.device = device;
        return {
            deviceId,
            name: device.name || entry.advName || "",
            advCount: entry.advUuids.length,
            mfrCount: entry.mfr.length,
        };
    }

    /** User-gesture driven grant of a classic RFCOMM/SPP device via Web Serial. */
    async grantClassic(
        serviceClassIds: string[],
        opts: { onPicked?: (name: string) => void } = {}
    ): Promise<BtGrant> {
        const api = serialApi();
        if (!api) throw new Error("Web Serial unavailable in this browser");
        const ids = serviceClassIds.map(normUuid);
        const port = await api.requestPort(
            ids.length
                ? {
                      allowedBluetoothServiceClassIds: ids,
                      filters: ids.map((id) => ({ bluetoothServiceClassId: id })),
                  }
                : {}
        );
        opts.onPicked?.("");
        const existing = [...this.serial.values()].find((s) => s.port === port);
        if (existing) {
            return { deviceId: existing.deviceId, name: "", advCount: 0, mfrCount: 0 };
        }
        const id = `ser:${this.nextSerial++}`;
        this.serial.set(id, { deviceId: id, port, open: false });
        port.addEventListener?.("disconnect", () => {
            const ser = this.serial.get(id);
            if (ser) this.dropSerial(ser);
        });
        return { deviceId: id, name: "", advCount: 0, mfrCount: 0 };
    }

    /** Device name of a granted BLE device (feeds the BlueZ dump command). */
    deviceName(deviceId: string): string {
        const g = this.gatt.get(deviceId);
        return g?.device.name || g?.advName || "";
    }

    /**
     * Connect (if needed) and return the discovered service UUIDs
     * (normalized, allowed set only). Discovery is unencrypted and does not
     * trigger pairing, so this is safe before OS bonding.
     */
    async listServices(deviceId: string): Promise<string[]> {
        const g = this.requireGatt(deviceId);
        const services = await this.servicesOf(g);
        return services.map((s) => normUuid(s.uuid));
    }

    /**
     * Drop the GATT link and cached state. Used before OS bonding: bonding
     * while a browser-held link is up aborts Chromium, and the bond also
     * invalidates the pre-bond handle (a fresh grant is needed afterwards).
     */
    disconnectGatt(deviceId: string): void {
        const g = this.gatt.get(deviceId);
        if (g?.server?.connected) {
            try {
                g.server.disconnect();
            } catch {
                /* ignore */
            }
        }
        if (g) this.invalidateGatt(g);
    }

    /**
     * Chrome invalidates GATT attribute objects across reconnects - drop all
     * cached services/characteristics for the device so the next query
     * re-discovers on the fresh connection. Chrome also tears notifications
     * down with the link, so no stopNotifications here: on the dead server
     * it can only reject with NetworkError.
     */
    private invalidateGatt(entry: GattEntry): void {
        entry.server = null;
        entry.services = null;
        for (const id of [...this.chars.keys()]) {
            if (id.endsWith(`@${entry.deviceId}`)) this.chars.delete(id);
        }
    }

    /** Ingest a user-pasted BlueZ dump as if it were an advertisement.
     * Returns the normalized advertised-UUID list plus the device's Bonded /
     * Connected state (the wizard gates on both). */
    ingestAdvDump(deviceId: string, dump: AdvDump): {
        advUuids: string[];
        bonded: boolean;
        connected: boolean;
        hasMfr: boolean;
    } {
        const entry = this.gatt.get(deviceId);
        if (!entry) throw new Error(`unknown device ${deviceId}`);
        entry.advUuids = dump.uuids.map(normUuid);
        entry.mfr = dump.mfr;
        if (dump.name) entry.advName = dump.name;
        console.info(
            `pak ads: ${entry.advUuids.length} uuids, ${entry.mfr.length} mfr (dump)`
        );
        return {
            advUuids: entry.advUuids,
            bonded: dump.bonded,
            connected: dump.connected,
            hasMfr: entry.mfr.length > 0,
        };
    }

    releaseSession(): void {
        for (const sock of this.sockets.values()) void this.teardownSocket(sock);
        this.sockets.clear();
        for (const g of this.gatt.values()) {
            try {
                if (g.server?.connected) g.server.disconnect();
            } catch {
                /* ignore */
            }
        }
        this.gatt.clear();
        this.chars.clear();
        for (const s of this.serial.values()) {
            if (s.open) {
                s.open = false;
                s.port.close().catch(() => {
                    /* port already gone */
                });
            }
        }
        this.serial.clear();
    }

    // -- rpc dispatch -------------------------------------------------------

    private async dispatch(req: {
        op: string;
        args: any;
    }): Promise<OpResult> {
        // device.update fires every tick - too noisy to trace.
        const trace = this.verbose && req.op !== "device.update";
        if (trace) {
            console.info(`pak bt -> ${req.op}`, summarizeArgs(req.args));
        }
        try {
            const r = await this.handleOp(req.op, req.args ?? {});
            if (trace) {
                console.info(
                    `pak bt <- ${req.op} rc=${r.rc}${r.data ? ` len=${r.data.length}` : ""}`
                );
            }
            return r;
        } catch (e: any) {
            const msg = String(e?.message ?? e);
            if (this.verbose) {
                console.info(`pak bt <- ${req.op} threw: ${msg}`);
            }
            if (/cancel|dismiss|choose/i.test(msg)) return { rc: PAK_ERR.CANCELLED };
            console.warn("pak btHost:", req.op, msg);
            return { rc: PAK_ERR.IO };
        }
    }

    private async handleOp(op: string, a: any): Promise<OpResult> {
        switch (op) {
            case "isEnabled": {
                this.availability ??= btApi() ? await btApi()!.getAvailability() : false;
                return { rc: 0, data: new Uint8Array([this.availability ? 1 : 0]) };
            }
            case "isSupported": {
                const ok =
                    a.feat === 1 ||
                    (a.feat === 2 &&
                        !!(window as any).BluetoothDevice?.prototype
                            ?.watchAdvertisements) ||
                    (a.feat === 4 && !!serialApi());
                return { rc: 0, data: new Uint8Array([ok ? 1 : 0]) };
            }
            case "adapters.count":
                return { rc: 0, data: new Uint8Array([1, 0, 0, 0]) };
            case "adapter.get":
                return a.index === 0
                    ? {
                            rc: 0,
                            data: jsonPayload({
                                id: "adapter:0",
                                address: "",
                                name: "web",
                                powered: true,
                            }),
                        }
                    : { rc: 0 };

            case "devices.count":
                return { rc: 0, data: u32(this.listDevices(a.filter).length) };
            case "device.get": {
                const list = this.listDevices(a.filter);
                if (a.index < 0 || a.index >= list.length) return { rc: 0 };
                return { rc: 0, data: jsonPayload(list[a.index]) };
            }
            case "device.update":
                return { rc: 0, data: jsonPayload(await this.snapshotOf(a.deviceId)) };
            case "device.connect": {
                const g = this.gattEntry(a.deviceId);
                if (!g) return { rc: this.isSerial(a.deviceId) ? 0 : PAK_ERR.NO_CONNECTION };
                const reconnected = !g.server?.connected;
                if (reconnected) g.server = await g.device.gatt.connect();
                // Discovery that ran during match may be partial; re-query.
                g.services = null;
                const services = await this.servicesOf(g);
                if (this.verbose) {
                    console.info(
                        `pak bt <- device.connect ${reconnected ? "reconnected" : "reused"} services=${services.length}`
                    );
                }
                this.postEvent({ evType: BT_EVENT.SERVICES_DISCOVERED, deviceId: g.deviceId });
                return { rc: 0, data: jsonPayload(await this.snapshotOf(g.deviceId)) };
            }
            case "device.disconnect": {
                const g = this.gatt.get(a.deviceId);
                if (g?.server?.connected) g.server.disconnect();
                return { rc: 0 };
            }
            case "device.bond":
                return { rc: 0 };
            case "device.mfrData": {
                const e = this.gatt.get(a.deviceId)?.mfr[a.index];
                if (!e) return { rc: 0 };
                return { rc: 0, data: mfrBlob(e) };
            }
            case "service.get": {
                const g = this.requireGatt(a.deviceId);
                const item = (await this.serviceListFor(g))[a.index];
                if (!item) return { rc: 0 };
                if (this.verbose) {
                    console.info(
                        `pak bt <- service.get index=${a.index} uuid=${item.uuid} ${item.svc ? "real" : "synthetic"}`
                    );
                }
                return {
                    rc: 0,
                    data: jsonPayload({
                        serviceId: `svc:${item.uuid}@${a.deviceId}`,
                        uuid: item.uuid,
                        handle: 0,
                    }),
                };
            }
            case "characteristic.get": {
                const g = this.charOwner(a.serviceId);
                if (!g) return { rc: 0 };
                const find = async () => {
                    const list = await this.serviceListFor(g);
                    // a.serviceId carries the device suffix (svc:<uuid>@<dev>);
                    // serviceListFor entries are bare uuids.
                    return list.find(
                        (s) => `svc:${s.uuid}@${g.deviceId}` === a.serviceId
                    );
                };
                let item = await find();
                let chrs: BtCharacteristic[] = [];
                let reason = "no-item";
                if (item?.svc) {
                    chrs = await item.svc.getCharacteristics();
                    if (!chrs.length) {
                        // Chrome/BlueZ may still be discovering children for a
                        // freshly connected device; force one refresh of the
                        // service list and retry.
                        g.services = null;
                        item = await find();
                        chrs = item?.svc
                            ? await item.svc.getCharacteristics()
                            : [];
                        if (!chrs.length) {
                            await sleep(500);
                            g.services = null;
                            item = await find();
                            chrs = item?.svc
                                ? await item.svc.getCharacteristics()
                                : [];
                            reason = "empty-after-retry";
                        }
                    }
                } else if (item) {
                    reason = "synthetic";
                }
                if (this.verbose) {
                    const dump = chrs
                        .map(
                            (c) =>
                                `${normUuid(c.uuid).slice(0, 8)}[${chrProps(c).join(",")}]`
                        )
                        .join(" ");
                    console.info(
                        `pak bt <- characteristic.get index=${a.index} chars=${chrs.length}` +
                            (chrs.length ? ` ${dump}` : ` reason=${reason}`)
                    );
                }
                const chr = chrs[a.index];
                if (!chr) return { rc: 0 };
                const flags = chrProps(chr);
                const id = `chr:${normUuid(chr.uuid)}@${g.deviceId}`;
                this.chars.set(id, this.chars.get(id) ?? { chr, queue: [], cached: chr.value ? dvBytes(chr.value) : null, notifying: false });
                this.chars.get(id)!.chr = chr;
                return {
                    rc: 0,
                    data: jsonPayload({
                        characteristicId: id,
                        uuid: normUuid(chr.uuid),
                        handle: 0,
                        mtu: 512,
                        flags,
                    }),
                };
            }
            case "characteristic.read": {
                const st = this.requireChar(a.characteristicId);
                const v = await st.chr.readValue();
                st.cached = dvBytes(v);
                this.postEvent({
                    evType: BT_EVENT.GATT_CHAR_READ,
                    deviceId: deviceIdOfChar(a.characteristicId),
                    characteristicId: a.characteristicId,
                    data: st.cached,
                });
                return { rc: 0 };
            }
            case "characteristic.write": {
                const st = this.requireChar(a.characteristicId);
                const bytes: Uint8Array = a.data;
                if (st.chr.properties.write) await st.chr.writeValueWithResponse(bytes);
                else await st.chr.writeValueWithoutResponse(bytes);
                this.postEvent({
                    evType: BT_EVENT.GATT_CHAR_WRITTEN,
                    deviceId: deviceIdOfChar(a.characteristicId),
                    characteristicId: a.characteristicId,
                });
                return { rc: 0 };
            }
            case "characteristic.cachedValue": {
                const st = this.chars.get(a.characteristicId);
                return st?.cached ? { rc: 0, data: st.cached.slice(0, a.max) } : { rc: 0 };
            }
            case "characteristic.setWatching": {
                const st = this.requireChar(a.characteristicId);
                if (a.v && !st.notifying) {
                    await st.chr.startNotifications();
                    st.chr.addEventListener("characteristicvaluechanged", () => {
                        void this.onCharValue(st, a.characteristicId);
                    });
                    st.notifying = true;
                } else if (!a.v && st.notifying) {
                    await st.chr.stopNotifications();
                    st.notifying = false;
                }
                return { rc: 0 };
            }
            case "characteristic.setCccd":
                // Glue subscribe() only uses pak_bt_set_cccd: 1 = notify,
                // 2 = indicate, both start notifications here.
                return this.handleOp("characteristic.setWatching", {
                    characteristicId: a.characteristicId,
                    v: !!a.v,
                });
            case "characteristic.watch": {
                const st = this.requireChar(a.characteristicId);
                if (!st.notifying) await this.handleOp("characteristic.setWatching", { characteristicId: a.characteristicId, v: true });
                const deadline = Date.now() + Math.min(a.ms ?? DEFAULT_DEADLINE_MS, 60_000);
                while (Date.now() < deadline) {
                    const next = st.queue.shift();
                    if (next) return { rc: 0, data: next };
                    await sleep(15);
                }
                return { rc: PAK_ERR.NON_FATAL };
            }
            case "socket.open":
                return this.openSocket(a);
            case "socket.write":
                return this.writeSocket(a);
            case "socket.read":
                return this.readSocket(a);
            case "socket.close": {
                const sock = this.sockets.get(a.socketId);
                if (sock) {
                    await this.teardownSocket(sock);
                    this.sockets.delete(a.socketId);
                }
                return { rc: 0 };
            }
            default:
                return { rc: PAK_ERR.UNIMPLEMENTED };
        }
    }

    // -- helpers ------------------------------------------------------------

    private isSerial(id: string): boolean {
        return id.startsWith("ser:");
    }

    private gattEntry(id: string): GattEntry | null {
        return this.gatt.get(id) ?? null;
    }

    private requireGatt(id: string): GattEntry {
        const g = this.gattEntry(id);
        if (!g) throw new Error(`unknown device ${id}`);
        return g;
    }

    private charOwner(serviceId: string): GattEntry | null {
        const devId = serviceId.split("@")[1];
        return devId ? this.gatt.get(devId) ?? null : null;
    }

    private requireChar(id: string): CharState {
        const st = this.chars.get(id);
        if (!st) throw new Error(`unknown characteristic ${id}`);
        return st;
    }
    private listDevices(filter: number): any[] {
        const out: any[] = [];
        for (const g of this.gatt.values()) {
            const connected = !!g.server?.connected;
            if (filter === PakDeviceFilter.CONNECTED && !connected) continue;
            out.push({
                deviceId: g.deviceId,
                isClassic: false,
                isConnected: connected,
                isBonded: true,
                name: g.device.name || g.advName || "",
                macAddress: g.deviceId,
                btClass: 0x240404,
            });
        }
        for (const s of this.serial.values()) {
            const connected = this.serialLive(s);
            if (filter === PakDeviceFilter.CONNECTED && !connected) continue;
            out.push({
                deviceId: s.deviceId,
                isClassic: true,
                isConnected: connected,
                isBonded: true,
                name: "",
                macAddress: s.deviceId,
                btClass: 0,
            });
        }
        return out;
    }

    private async snapshotOf(deviceId: string): Promise<any> {
        const list = this.listDevices(0);
        return (
            list.find((d) => d.deviceId === deviceId) ?? {
                deviceId,
                isClassic: false,
                isConnected: false,
                isBonded: false,
                name: "",
                macAddress: deviceId,
                btClass: 0,
            }
        );
    }

    private async servicesOf(g: GattEntry): Promise<BtService[]> {
        if (!g.server?.connected) g.server = await g.device.gatt.connect();
        if (!g.services) {
            g.services = await g.server.getPrimaryServices();
            this.postEvent({ evType: BT_EVENT.SERVICES_DISCOVERED, deviceId: g.deviceId });
        }
        return g.services;
    }

    /**
     * Merged service list: advertisement UUIDs first (Canon/Nikon match
     * getServiceUUID(0)), then grant UUIDs, then real GATT. Advertised UUIDs
     * upgrade to the real service object when GATT has one, so
     * characteristics stay reachable. On ad-less platforms (Linux) grant
     * UUIDs the camera actually exposes in GATT come before blind grant
     * order, so index 0 is the camera's real PRI (Canon Smart vs Remote).
     */
    private async serviceListFor(
        g: GattEntry
    ): Promise<{ uuid: string; svc: BtService | null }[]> {
        let real: BtService[] = [];
        try {
            real = await this.servicesOf(g);
        } catch (e) {
            // Discovery is impossible right now (stale handle, radio hiccup).
            // Advertise the known uuids as synthetic services so matching can
            // still run - the failure resurfaces at device.connect.
            console.warn(
                "pak btHost: discovery failed, using advertised services:",
                String(e)
            );
        }
        const byUuid = new Map<string, BtService>();
        for (const s of real) byUuid.set(normUuid(s.uuid), s);
        const out: { uuid: string; svc: BtService | null }[] = [];
        const push = (uuid: string): void => {
            const n = normUuid(uuid);
            const found = out.find((s) => s.uuid === n);
            const svc = byUuid.get(n) ?? null;
            if (found) {
                if (svc) found.svc = svc;
                return;
            }
            out.push({ uuid: n, svc });
        };
        for (const u of g.advUuids) push(u);
        for (const u of g.grantUuids) {
            if (byUuid.has(normUuid(u))) push(u);
        }
        for (const u of g.grantUuids) push(u);
        for (const s of real) push(s.uuid);
        return out;
    }

    private async onCharValue(st: CharState, id: string): Promise<void> {
        if (!st.chr.value) return;
        const bytes = dvBytes(st.chr.value);
        st.cached = bytes;
        st.queue.push(bytes);
        this.postEvent({
            evType: BT_EVENT.GATT_CHAR_CHANGED,
            deviceId: deviceIdOfChar(id),
            characteristicId: id,
            data: bytes,
        });
    }

    private serialLive(s: SerialEntry): boolean {
        return s.open && s.port.connected !== false;
    }

    private dropSerial(s: SerialEntry): void {
        if (!s.open) return;
        s.open = false;
        if (this.verbose) {
            console.info(`pak bt <- serial disconnected ${s.deviceId}`);
        }
        this.postEvent({ evType: BT_EVENT.DISCONNECTED, deviceId: s.deviceId });
    }

    private async ensureSerialOpen(s: SerialEntry): Promise<void> {
        if (!s.open) {
            await s.port.open({ baudRate: 115200 });
            s.open = true;
        }
        if (s.port.connected === false && s.port.addEventListener) {
            await new Promise<void>((resolve, reject) => {
                const t = setTimeout(() => reject(new Error("serial connect timeout")), 8_000);
                s.port.addEventListener!("connect", () => {
                    clearTimeout(t);
                    resolve();
                });
            });
        }
    }

    private grabSerialStreams(sock: SockState): void {
        const port = sock.serial!.port;
        if (!port.writable || !port.readable) {
            throw new Error(
                `serial streams unavailable (readable=${!!port.readable} writable=${!!port.writable} connected=${port.connected})`
            );
        }
        if (!sock.writer) sock.writer = port.writable.getWriter();
        this.pumpSerial(sock);
        if (!sock.reader) throw new Error("serial reader failed to start");
    }

    private pumpSerial(sock: SockState): void {
        if (sock.reader || sock.closed) return;
        const readable = sock.serial!.port.readable;
        if (!readable) return;
        const reader = readable.getReader();
        sock.reader = reader;
        void (async () => {
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (value?.length) {
                        sock.queue.push(value.slice());
                    }
                }
            } catch {
                /* port closed */
            } finally {
                sock.reader = null;
                if (sock.serial) this.dropSerial(sock.serial);
            }
        })();
    }

    private async openSocket(a: { deviceId: string; uuid: string }): Promise<OpResult> {
        const uuid = normUuid(a.uuid);
        const g = this.gattEntry(a.deviceId);
        if (g) {
            const svcs = await this.servicesOf(g);
            let svc = svcs.find((s) => normUuid(s.uuid) === uuid);
            if (!svc && a.uuid === "") svc = svcs[0];
            if (!svc) return { rc: PAK_ERR.NO_CONNECTION };
            const chrs = await svc.getCharacteristics();
            const writers = chrs.filter((c) => c.properties.write || c.properties.writeWithoutResponse);
            const tx =
                writers.find((c) => c.properties.write) ??
                writers.find((c) => c.properties.writeWithoutResponse) ??
                null;
            const notifiers = chrs.filter((c) => c.properties.notify || c.properties.indicate);
            const rx = notifiers[0] ?? null;
            if (!tx && !rx) return { rc: PAK_ERR.NO_CONNECTION };
            const sockId = `sock:${this.nextSock++}`;
            const state: SockState = {
                deviceId: g.deviceId,
                tx,
                rxId: rx ? `chr:${normUuid(rx.uuid)}@${g.deviceId}` : null,
                queue: [],
                serial: null,
                reader: null,
                writer: null,
                closed: false,
            };
            if (rx) {
                const rxId = state.rxId!;
                this.chars.set(rxId, this.chars.get(rxId) ?? { chr: rx, queue: [], cached: null, notifying: false });
                const st = this.chars.get(rxId)!;
                st.chr = rx;
                if (!st.notifying) {
                    await rx.startNotifications();
                    rx.addEventListener("characteristicvaluechanged", () => void this.onCharValue(st, rxId));
                    st.notifying = true;
                }
            }
            this.sockets.set(sockId, state);
            return { rc: 0, data: jsonPayload({ socketId: sockId }) };
        }

        const ser = this.serial.get(a.deviceId);
        if (ser) {
            await this.ensureSerialOpen(ser);
            const sockId = `sock:${this.nextSock++}`;
            const state: SockState = {
                deviceId: ser.deviceId,
                tx: null,
                rxId: null,
                queue: [],
                serial: ser,
                reader: null,
                writer: null,
                closed: false,
            };
            this.sockets.set(sockId, state);
            try {
                this.grabSerialStreams(state);
            } catch (e) {
                this.sockets.delete(sockId);
                throw e;
            }
            return { rc: 0, data: jsonPayload({ socketId: sockId }) };
        }
        return { rc: PAK_ERR.NO_CONNECTION };
    }

    private async writeSocket(a: { socketId: string; data: Uint8Array }): Promise<OpResult> {
        const sock = this.sockets.get(a.socketId);
        if (!sock || sock.closed) return { rc: PAK_ERR.DISCONNECTED };
        try {
            if (sock.tx) {
                if (sock.tx.properties.write) await sock.tx.writeValueWithResponse(a.data);
                else await sock.tx.writeValueWithoutResponse(a.data);
                return { rc: 0 };
            }
            if (sock.serial) {
                const writer = sock.writer;
                if (!writer) return { rc: PAK_ERR.IO };
                await writer.write(a.data);
                return { rc: 0 };
            }
            return { rc: PAK_ERR.NO_CONNECTION };
        } catch (e) {
            console.warn("pak btHost write:", String(e));
            if (sock.serial) {
                this.dropSerial(sock.serial);
                return { rc: PAK_ERR.DISCONNECTED };
            }
            return { rc: PAK_ERR.IO };
        }
    }

    private async readSocket(a: { socketId: string; max: number }): Promise<OpResult> {
        const sock = this.sockets.get(a.socketId);
        if (!sock || sock.closed) return { rc: PAK_ERR.DISCONNECTED };
        const deadline = Date.now() + DEFAULT_DEADLINE_MS;
        while (Date.now() < deadline) {
            const chunk = sock.queue.shift();
            if (chunk) {
                return { rc: 0, data: chunk.subarray(0, Math.min(chunk.length, a.max)) };
            }
            await sleep(10);
        }
        return { rc: 0 };
    }

    private async teardownSocket(sock: SockState): Promise<void> {
        sock.closed = true;
        if (sock.reader) {
            try {
                await sock.reader.cancel();
            } catch {
                /* ignore */
            }
            sock.reader = null;
        }
        if (sock.writer) {
            try {
                sock.writer.releaseLock();
            } catch {
                /* ignore */
            }
            sock.writer = null;
        }
        if (sock.rxId) {
            const st = this.chars.get(sock.rxId);
            if (st?.notifying) {
                try {
                    await st.chr.stopNotifications();
                } catch {
                    /* ignore */
                }
                st.notifying = false;
            }
        }
        sock.queue.length = 0;
    }
}

function u32(v: number): Uint8Array {
    const b = new ArrayBuffer(4);
    new DataView(b).setInt32(0, v, true);
    return new Uint8Array(b);
}

/** "chr:uuid@dev:xyz" -> "dev:xyz". */
function deviceIdOfChar(characteristicId: string): string | undefined {
    return characteristicId.split("@")[1];
}

/** Compact single-line arg summary for the ?verbose op trace. */
function summarizeArgs(args: any): string {
    if (!args || typeof args !== "object") return "";
    const parts: string[] = [];
    for (const [k, v] of Object.entries(args)) {
        if (v instanceof Uint8Array) {
            const head = Array.from(v.slice(0, 8))
                .map((b) => b.toString(16).padStart(2, "0"))
                .join(" ");
            parts.push(`${k}=[${head}${v.length > 8 ? " …" : ""}] (${v.length}b)`);
        } else if (
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean"
        ) {
            parts.push(`${k}=${v}`);
        }
    }
    return parts.join(" ");
}

/**
 * Workaround 2 (see libfurble.md §9): Chrome can report a writable
 * characteristic as writeWithoutResponse-only, but furble's canWrite()
 * (lib code, BLE_GATT_CHR_F_WRITE gate) would silently refuse it. The
 * write op below already picks with/without response transparently, so
 * surface "write" to the module whenever the radio can write at all.
 */
function chrProps(c: BtCharacteristic): string[] {
    const props = Object.entries(c.properties)
        .filter(([, v]) => v)
        .map(([k]) => k);
    if (
        !props.includes("write") &&
        (c.properties.write || c.properties.writeWithoutResponse)
    ) {
        props.push("write");
    }
    return props;
}

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}
