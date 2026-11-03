// Main-side WebUSB radio serving the "usb" bridge service (peer of usb.ts).
// Mirrors BtHost: grant in-gesture, one BridgeResponder, ops dispatched to
// async handlers over the live navigator.usb device objects.
//
// Descriptors: the WebUSB spec builds the parsed configuration/interface
// objects from raw Get Descriptor(CONFIGURATION) control transfers and
// leaves their detail arrays empty when those reads fail — observed on
// Brave 152 (interfaces present, alternateSettings all empty). So, like
// real libusb, we read the raw config descriptors ourselves after
// open + selectConfiguration and parse the chain here; the parsed Chrome
// objects only bootstrap device identity + config values.
import { BridgeResponder, isRequest, PAK_ERR, type OpResult } from "./moduleBridge.js";
import type {
    UsbAltsettingSnapshot,
    UsbDeviceSnapshot,
    UsbEndpointSnapshot,
    UsbInterfaceSnapshot,
} from "./usb.js";

// Minimal WebUSB surface (same approach as BtHost's hand-rolled Bluetooth
// types): only what this host touches.
interface UsbSetup {
    requestType: "standard" | "class" | "vendor";
    recipient: "device" | "interface" | "endpoint" | "other";
    request: number;
    value: number;
    index: number;
}
interface UsbConfiguration {
    configurationValue: number;
    interfaces?: unknown[];
}
interface UsbDevice {
    readonly vendorId: number;
    readonly productId: number;
    readonly productName?: string;
    readonly serialNumber?: string;
    readonly usbVersionMajor: number;
    readonly usbVersionMinor: number;
    readonly usbVersionSubminor: number;
    readonly deviceClass: number;
    readonly deviceSubclass: number;
    readonly deviceProtocol: number;
    readonly maxPacketSize?: number;
    readonly configurations?: UsbConfiguration[];
    readonly configuration?: { configurationValue: number } | null;
    open(): Promise<void>;
    close(): Promise<void>;
    selectConfiguration(v: number): Promise<void>;
    claimInterface(v: number): Promise<void>;
    releaseInterface(v: number): Promise<void>;
    setInterfaceAltSetting?(v: number, alt: number): Promise<void>;
    selectAlternateInterface?(v: number, alt: number): Promise<void>;
    clearHalt(direction: "in" | "out", endpointNumber: number): Promise<void>;
    transferIn(endpoint: number, length: number): Promise<{ status: string; data?: DataView }>;
    transferOut(endpoint: number, data: Uint8Array): Promise<{ status: string; bytesWritten?: number }>;
    controlTransferIn(setup: UsbSetup, length: number): Promise<{ status: string; data?: DataView }>;
    controlTransferOut(setup: UsbSetup, data?: Uint8Array): Promise<{ status: string; bytesWritten?: number }>;
    addEventListener?(type: "disconnect", listener: (ev: Event) => void): void;
}

interface UsbApi {
    requestDevice(o: {
        filters: { vendorId?: number; productId?: number }[];
    }): Promise<UsbDevice>;
    getDevices(): Promise<UsbDevice[]>;
}

function usbApi(): UsbApi | null {
    return (navigator as unknown as { usb?: UsbApi }).usb ?? null;
}

export interface UsbGrant {
    deviceId: string;
    name: string;
}

const LIBUSB = {
    SUCCESS: 0,
    IO: -1,
    NO_DEVICE: -4,
    NOT_FOUND: -5,
    TIMEOUT: -7,
    OVERFLOW: -8,
    PIPE: -9,
} as const;

// WebUSB USBTransferStatus -> libusb error
function statusRc(status: string): number {
    if (status === "stall") return LIBUSB.PIPE;
    if (status === "babble") return LIBUSB.OVERFLOW;
    return LIBUSB.SUCCESS;
}

function errRc(e: unknown): number {
    const name = (e as DOMException)?.name ?? "";
    if (name === "NotFoundError") return LIBUSB.NO_DEVICE;
    if (name === "InvalidStateError" || name === "NetworkError") return LIBUSB.NO_DEVICE;
    return LIBUSB.IO;
}

// ============================== raw descriptor parsing ==============================

/** Walks a raw configuration descriptor chain (bLength/bDescriptorType
 * records) into the snapshot shape. Multiple interface descriptors with the
 * same bInterfaceNumber are alternate settings. Control-type endpoints are
 * skipped per the WebUSB spec's endpoint enumeration. */
export function parseConfigDescriptor(raw: Uint8Array): {
    bConfigurationValue: number;
    interfaces: UsbInterfaceSnapshot[];
} | null {
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.length < 9 || raw[1] !== 0x02) return null;

    const interfaces: UsbInterfaceSnapshot[] = [];
    const byNumber = new Map<number, UsbInterfaceSnapshot>();
    let cur: UsbAltsettingSnapshot | null = null;
    let bConfigurationValue = 0;

    let off = 0;
    while (off + 2 <= raw.length) {
        const len = raw[off];
        const type = raw[off + 1];
        if (len < 2 || off + len > raw.length) break; // truncated/garbage
        const p = off;
        off += len;
        if (type === 0x02 && len >= 9) {
            bConfigurationValue = raw[p + 5];
        } else if (type === 0x04 && len >= 9) {
            const num = raw[p + 2];
            let iface = byNumber.get(num);
            if (!iface) {
                iface = { alternateSettings: [] };
                byNumber.set(num, iface);
                interfaces.push(iface);
            }
            cur = {
                bInterfaceNumber: num,
                bAlternateSetting: raw[p + 3],
                bInterfaceClass: raw[p + 5],
                bInterfaceSubclass: raw[p + 6],
                bInterfaceProtocol: raw[p + 7],
                endpoints: [],
            };
            iface.alternateSettings.push(cur);
        } else if (type === 0x05 && len >= 7 && cur) {
            // skip control endpoints (bmAttributes bits 0..1 == 0)
            const attr = raw[p + 3];
            if ((attr & 0x03) === 0) continue;
            cur.endpoints.push({
                bEndpointAddress: raw[p + 2],
                bmAttributes: attr,
                wMaxPacketSize: dv.getUint16(p + 4, true),
            } satisfies UsbEndpointSnapshot);
        }
    }
    return { bConfigurationValue, interfaces };
}

/** Fetches one raw configuration descriptor via GET_DESCRIPTOR
 * (standard/device, spec-whitelisted; requires open + configured). */
async function readRawConfig(device: UsbDevice, index: number): Promise<Uint8Array | null> {
    const r = await device.controlTransferIn(
        { requestType: "standard", recipient: "device", request: 0x06, value: (0x02 << 8) | index, index: 0 },
        65535
    );
    if (r.status !== "ok" || !r.data || r.data.byteLength < 9) return null;
    const bytes = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (bytes[1] !== 0x02) return null;
    // Trim to wTotalLength when the device honored it
    const total = bytes[5] | (bytes[6] << 8);
    return total >= 9 && total <= bytes.length ? bytes.subarray(0, total) : bytes;
}

// ============================== host ==============================

interface Session {
    device: UsbDevice;
    snapshot: UsbDeviceSnapshot;
    opened: boolean;
}

function snapshotFromParsed(device: UsbDevice): UsbDeviceSnapshot {
    return {
        deviceId: `${device.vendorId.toString(16)}:${device.productId.toString(16)}:${
            device.serialNumber ?? ""
        }`,
        name: device.productName ?? "",
        vendorId: device.vendorId,
        productId: device.productId,
        bcdUSB:
            device.usbVersionMajor * 0x100 +
            device.usbVersionMinor * 0x10 +
            device.usbVersionSubminor,
        bDeviceClass: device.deviceClass,
        bDeviceSubclass: device.deviceSubclass,
        bDeviceProtocol: device.deviceProtocol,
        maxPacketSize0: device.maxPacketSize ?? 8,
        serialNumber: device.serialNumber ?? null,
        configurations: (device.configurations ?? []).map((cfg) => ({
            bConfigurationValue: cfg.configurationValue,
            interfaces: [],
        })),
    };
}

export class UsbHost {
    private sessions = new Map<string, Session>();
    private lastGrant: UsbDeviceSnapshot | null = null;
    private responder: BridgeResponder | null = null;
    private verbose: boolean;

    constructor(
        private port: MessagePort | null,
        _sab: SharedArrayBuffer | null,
        private postEvent: (ev: { evType: number; deviceId?: string }) => void
    ) {
        this.verbose =
            typeof location !== "undefined" &&
            new URLSearchParams(location.search).has("verbose");
        if (port && _sab) {
            this.responder = new BridgeResponder(port, _sab);
            // BtHost owns the port's onmessage; frontend routes "usb" svc
            // requests here via handleRequest().
        }
    }

    /** Called by the frontend router for BridgeRequests with svc "usb". */
    handleRequest(msg: unknown): void {
        const req = msg as { seq: number; op: string; args: any };
        if (!isRequest(msg)) return;
        void this.dispatch({ op: req.op, args: req.args }).then(
            (r) =>
                this.responder?.reply(
                    req.seq,
                    r.rc,
                    r.data ? new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength) : null
                ),
            () => this.responder?.fail(req.seq, PAK_ERR.UNDEFINED)
        );
    }

    async connectUsb(usbFilter: { vid?: string; pid?: string }): Promise<UsbGrant> {
        const api = usbApi();
        if (!api) throw new Error("WebUSB unavailable in this browser");
        const vid = usbFilter.vid !== undefined ? parseInt(usbFilter.vid, 16) : undefined;
        const pid = usbFilter.pid !== undefined ? parseInt(usbFilter.pid, 16) : undefined;
        const filters: { vendorId?: number; productId?: number }[] = [];
        if (vid !== undefined && !Number.isNaN(vid))
            filters.push(
                pid !== undefined && !Number.isNaN(pid)
                    ? { vendorId: vid, productId: pid }
                    : { vendorId: vid }
            );
        if (!filters.length) throw new Error("target has no usable USB filter");
        const device = await api.requestDevice({ filters });
        return this.adopt(device);
    }

    /** Reconnect a previously granted device without a picker. */
    async reconnectUsb(deviceId: string): Promise<UsbGrant> {
        const api = usbApi();
        if (!api) throw new Error("WebUSB unavailable in this browser");
        const known = await api.getDevices();
        const device = known.find(
            (d) =>
                `${d.vendorId.toString(16)}:${d.productId.toString(16)}:${d.serialNumber ?? ""}` ===
                deviceId
        );
        if (!device) throw new Error("device no longer granted");
        return this.adopt(device);
    }

    private async adopt(device: UsbDevice): Promise<UsbGrant> {
        // Open + configure before descriptor reads: raw GET_DESCRIPTOR is
        // spec-gated on opened + configured. Failures don't block the grant
        // (the open op retries); the snapshot just stays degraded.
        let opened = false;
        try {
            await device.open();
            opened = true;
        } catch (e) {
            if (this.verbose) console.info("pak usb adopt open failed:", String(e));
        }

        const snapshot = snapshotFromParsed(device);
        if (opened) {
            // Pick a configuration (the camlib will claim into the first
            // one with endpoints; select its value so GET_DESCRIPTOR works).
            const first = snapshot.configurations[0]?.bConfigurationValue;
            if (first !== undefined && device.configuration === null) {
                try {
                    await device.selectConfiguration(first);
                } catch (e) {
                    if (this.verbose) console.info("pak usb adopt select failed:", String(e));
                }
            }
            for (let i = 0; i < snapshot.configurations.length; i++) {
                try {
                    const raw = await readRawConfig(device, i);
                    if (!raw) continue;
                    const parsed = parseConfigDescriptor(raw);
                    if (!parsed) continue;
                    snapshot.configurations[i] = {
                        bConfigurationValue: parsed.bConfigurationValue,
                        interfaces: parsed.interfaces,
                    };
                } catch (e) {
                    if (this.verbose) console.info(`pak usb raw cfg[${i}] failed:`, String(e));
                }
            }
            if (this.verbose) {
                const shape = snapshot.configurations.map((cfg) => ({
                    cfg: cfg.bConfigurationValue,
                    ifaces: (cfg.interfaces ?? []).map((iface) => ({
                        alts: iface.alternateSettings.map((alt) => ({
                            n: alt.bInterfaceNumber,
                            alt: alt.bAlternateSetting,
                            cls: alt.bInterfaceClass,
                            eps: alt.endpoints.length,
                        })),
                    })),
                }));
                console.info("pak usb raw:", JSON.stringify(shape));
            }
        }
        this.sessions.set(snapshot.deviceId, { device, snapshot, opened });
        this.lastGrant = snapshot;
        device.addEventListener?.("disconnect", () => {
            this.sessions.delete(snapshot.deviceId);
            this.postEvent({ evType: 2 /* DISCONNECTED */, deviceId: snapshot.deviceId });
        });
        if (this.verbose) console.info("pak usb grant:", snapshot.deviceId, snapshot.name);
        return { deviceId: snapshot.deviceId, name: snapshot.name };
    }

    private session(deviceId: string): Session {
        const s = this.sessions.get(deviceId);
        if (!s) throw Object.assign(new Error("no session"), { rc: LIBUSB.NO_DEVICE });
        return s;
    }

    /** The configuration the camlib's descriptor walk will claim into:
     * first config (index order) with any endpoint, else the first. */
    private claimConfigValue(s: Session): number | undefined {
        for (const cfg of s.snapshot.configurations) {
            for (const iface of cfg.interfaces ?? []) {
                for (const alt of iface.alternateSettings ?? []) {
                    if ((alt.endpoints ?? []).length > 0) return cfg.bConfigurationValue;
                }
            }
        }
        return s.snapshot.configurations[0]?.bConfigurationValue;
    }

    private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const t = setTimeout(
                () => reject(Object.assign(new Error("timeout"), { rc: LIBUSB.TIMEOUT })),
                ms
            );
            p.then(
                (v) => {
                    clearTimeout(t);
                    resolve(v);
                },
                (e) => {
                    clearTimeout(t);
                    reject(e);
                }
            );
        });
    }

    private async dispatch(req: { op: string; args: any }): Promise<OpResult> {
        if (this.verbose && req.op !== "transfer") {
            console.info(`pak usb -> ${req.op}`, req.args ?? {});
        }
        try {
            return await this.handleOp(req.op, req.args ?? {});
        } catch (e) {
            const err = e as { rc?: number; name?: string; message?: string };
            const rc = err.rc ?? errRc(e);
            if (this.verbose) {
                console.info(`pak usb <- ${req.op} failed: ${err.name ?? "?"} (${rc})`);
            }
            // The exception name is the only real cause information; carry it
            // to the worker as op-result data so it can word a hint.
            return {
                rc,
                data: new TextEncoder().encode(JSON.stringify({ reason: err.name ?? String(e) })),
            };
        }
    }

    private async handleOp(op: string, a: any): Promise<OpResult> {
        switch (op) {
            case "granted": {
                if (!this.lastGrant) return { rc: PAK_ERR.NO_CONNECTION };
                return {
                    rc: 0,
                    data: new TextEncoder().encode(JSON.stringify(this.lastGrant)),
                };
            }
            case "open": {
                const s = this.session(a.deviceId);
                if (!s.opened) {
                    await s.device.open();
                    s.opened = true;
                }
                return { rc: 0 };
            }
            case "claim": {
                const s = this.session(a.deviceId);
                const want = this.claimConfigValue(s);
                if (want !== undefined && s.device.configuration?.configurationValue !== want) {
                    await s.device.selectConfiguration(want);
                }
                await s.device.claimInterface(a.iface);
                return { rc: 0 };
            }
            case "release": {
                const s = this.session(a.deviceId);
                if (s.opened) await s.device.releaseInterface(a.iface);
                return { rc: 0 };
            }
            case "alt": {
                const s = this.session(a.deviceId);
                await s.device.selectAlternateInterface?.(a.iface, a.alt);
                return { rc: 0 };
            }
            case "close": {
                const s = this.sessions.get(a.deviceId);
                if (s?.opened) await s.device.close();
                this.sessions.delete(a.deviceId);
                return { rc: 0 };
            }
            case "clearhalt": {
                const s = this.session(a.deviceId);
                const ep = a.endpoint as number;
                await s.device.clearHalt(ep & 0x80 ? "in" : "out", ep & 0x0f);
                return { rc: 0 };
            }
            case "transfer": {
                const s = this.session(a.deviceId);
                const ep = a.endpoint as number;
                const num = ep & 0x0f;
                const timeoutMs = (a.timeoutMs as number) ?? 10000;
                if (ep & 0x80) {
                    // rc = bytes transferred (>=0) or negative libusb error
                    const r = await this.withTimeout(s.device.transferIn(num, a.len as number), timeoutMs);
                    const rc = statusRc(r.status);
                    if (rc !== LIBUSB.SUCCESS) return { rc };
                    return {
                        rc: r.data?.byteLength ?? 0,
                        data: r.data
                            ? new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength)
                            : undefined,
                    };
                }
                const r = await this.withTimeout(
                    s.device.transferOut(num, (a.payload as Uint8Array) ?? new Uint8Array(0)),
                    timeoutMs
                );
                const rc = statusRc(r.status);
                if (rc !== LIBUSB.SUCCESS) return { rc };
                return { rc: r.bytesWritten ?? 0 };
            }
            case "control": {
                const s = this.session(a.deviceId);
                const setup: UsbSetup = {
                    requestType: (a.bmRequestType & 0x60) === 0x20 ? "class" : "standard",
                    recipient: (a.bmRequestType & 0x1f) as unknown as UsbSetup["recipient"],
                    request: a.bRequest as number,
                    value: a.wValue as number,
                    index: a.wIndex as number,
                };
                const timeoutMs = (a.timeoutMs as number) ?? 10000;
                if (a.bmRequestType & 0x80) {
                    const r = await this.withTimeout(
                        s.device.controlTransferIn(setup, a.wLength as number),
                        timeoutMs
                    );
                    const rc = statusRc(r.status);
                    if (rc !== LIBUSB.SUCCESS) return { rc };
                    return {
                        rc: r.data?.byteLength ?? 0,
                        data: r.data
                            ? new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength)
                            : undefined,
                    };
                }
                const r = await this.withTimeout(
                    s.device.controlTransferOut(setup, (a.payload as Uint8Array) ?? undefined),
                    timeoutMs
                );
                const rc = statusRc(r.status);
                if (rc !== LIBUSB.SUCCESS) return { rc };
                return { rc: r.bytesWritten ?? 0 };
            }
            default:
                return { rc: PAK_ERR.UNSUPPORTED };
        }
    }
}