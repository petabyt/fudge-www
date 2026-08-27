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
import { normUuid } from "./manifest.js";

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
    watchAdvertisements?: () => Promise<void>;
    addEventListener(t: "gattserverdisconnected", cb: () => void): void;
}
interface BluetoothApi {
    getAvailability(): Promise<boolean>;
    requestDevice(o: {
        filters?: { services?: string[]; namePrefix?: string }[];
        optionalServices?: string[];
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

    constructor(
        port: MessagePort,
        sab: SharedArrayBuffer | null,
        private postEvent: (ev: BtEvent) => void
    ) {
        this.responder = new BridgeResponder(port, sab!);
        port.onmessage = (ev: MessageEvent) => {
            const msg = ev.data;
            if (!isRequest(msg)) return;
            void this.dispatch(msg).then(
                (r) => this.responder.reply(msg.seq, r.rc, r.data),
                () => this.responder.fail(msg.seq, PAK_ERR.UNDEFINED)
            );
        };
    }

    /** User-gesture driven grant of a BLE device from the Web Bluetooth picker. */
    async grantBle(
        serviceUuids: string[],
        namePrefixes: string[] = []
    ): Promise<string> {
        const api = btApi();
        if (!api) throw new Error("Web Bluetooth unavailable in this browser");
        const filtered = serviceUuids.length > 0 || namePrefixes.length > 0;
        const filters = filtered
            ? [
                    {
                        ...(serviceUuids.length
                            ? { services: serviceUuids.map(normUuid) }
                            : {}),
                        ...(namePrefixes.length ? { namePrefix: namePrefixes[0] } : {}),
                    },
                ]
            : undefined;
        const device = await api.requestDevice({
            filters,
            optionalServices: serviceUuids.map(normUuid),
            acceptAllDevices: !filtered,
        });
        let entry = [...this.gatt.values()].find((g) => g.device.id === device.id);
        if (!entry) {
            entry = { deviceId: `dev:${device.id}`, device, server: null, services: null };
            this.gatt.set(entry.deviceId, entry);
            device.addEventListener("gattserverdisconnected", () => {
                this.postEvent({ evType: BT_EVENT.DISCONNECTED, deviceId: entry!.deviceId });
            });
        }
        entry.device = device;
        return entry.deviceId;
    }

    /** User-gesture driven grant of a classic RFCOMM/SPP device via Web Serial. */
    async grantClassic(serviceClassIds: string[]): Promise<string> {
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
        const existing = [...this.serial.values()].find((s) => s.port === port);
        if (existing) return existing.deviceId;
        const id = `ser:${this.nextSerial++}`;
        this.serial.set(id, { deviceId: id, port, open: false });
        port.addEventListener?.("disconnect", () => {
            const ser = this.serial.get(id);
            if (ser) this.dropSerial(ser);
        });
        return id;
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
                try {
                    void s.port.close();
                } catch {
                    /* ignore */
                }
                s.open = false;
            }
        }
        this.serial.clear();
    }

    // -- rpc dispatch -------------------------------------------------------

    private async dispatch(req: {
        op: string;
        args: any;
    }): Promise<OpResult> {
        try {
            return await this.handleOp(req.op, req.args ?? {});
        } catch (e: any) {
            const msg = String(e?.message ?? e);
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
                    (a.feat === 2 && !!btApi() && "watchAdvertisements" in (btApi() as any)) ||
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
                if (!g.server?.connected) g.server = await g.device.gatt.connect();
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
            case "device.mfrData":
                return { rc: 0 };
            case "service.get": {
                const g = this.requireGatt(a.deviceId);
                const svc = (await this.servicesOf(g))[a.index];
                if (!svc) return { rc: 0 };
                return {
                    rc: 0,
                    data: jsonPayload({
                        serviceId: `svc:${normUuid(svc.uuid)}@${a.deviceId}`,
                        uuid: normUuid(svc.uuid),
                        handle: 0,
                    }),
                };
            }
            case "characteristic.get": {
                const g = this.charOwner(a.serviceId);
                if (!g) return { rc: 0 };
                const svc = (await this.servicesOf(g)).find((s) => `svc:${normUuid(s.uuid)}` === a.serviceId);
                if (!svc) return { rc: 0 };
                const chrs = await svc.getCharacteristics();
                const chr = chrs[a.index];
                if (!chr) return { rc: 0 };
                const flags = Object.entries(chr.properties)
                    .filter(([, v]) => v)
                    .map(([k]) => k);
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
                this.postEvent({ evType: BT_EVENT.GATT_CHAR_WRITTEN, characteristicId: a.characteristicId });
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
                return { rc: 0 };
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
                name: g.device.name ?? "",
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

    private async onCharValue(st: CharState, id: string): Promise<void> {
        if (!st.chr.value) return;
        const bytes = dvBytes(st.chr.value);
        st.cached = bytes;
        st.queue.push(bytes);
        this.postEvent({ evType: BT_EVENT.GATT_CHAR_CHANGED, characteristicId: id, data: bytes });
    }

    private serialLive(s: SerialEntry): boolean {
        return s.open && s.port.connected !== false;
    }

    private dropSerial(s: SerialEntry): void {
        if (!s.open) return;
        s.open = false;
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

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}
