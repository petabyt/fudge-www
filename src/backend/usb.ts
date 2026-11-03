// Worker-side libusb_* env imports over the module bridge.
//
// The ptp2 wasm module's USB transport (gphoto2.c gp_port over libusb) calls
// these with real-libusb semantics: transfers return 0 with *transferred set
// on success and negative LIBUSB_ERROR_* on error. Descriptors are filled
// from a JSON snapshot taken on the main thread at grant time (WebUSB
// descriptors are static); only transfers cross the bridge.
//
// The main-side peer is UsbHost (usbHost.ts), serving the "usb" service.
// Without a bridge every call degrades to an error, like the BT imports.
import {
    DEFAULT_DEADLINE_MS,
    PAK_ERR,
    type ModuleBridge,
    type RpcResult,
} from "./moduleBridge.js";
import { MemIO } from "./structs.js";

export interface UsbRuntimeHooks {
    mem: MemIO;
    alloc(size: number, align?: number): number;
    free(ptr: number): void;
    bridge(): ModuleBridge | null;
    /** Optional debug-log sink (surfaces in the app's connect log). */
    log?(text: string): void;
}

// libusb_error
export const LIBUSB = {
    SUCCESS: 0,
    IO: -1,
    INVALID_PARAM: -2,
    ACCESS: -3,
    NO_DEVICE: -4,
    NOT_FOUND: -5,
    BUSY: -6,
    TIMEOUT: -7,
    OVERFLOW: -8,
    PIPE: -9,
    INTERRUPTED: -10,
    NO_MEM: -11,
    NOT_SUPPORTED: -12,
} as const;

/** WebUSB descriptor snapshot, serialized by UsbHost at grant time. */
export interface UsbEndpointSnapshot {
    bEndpointAddress: number; // number | 0x80 direction bit, libusb shape
    bmAttributes: number;
    wMaxPacketSize: number;
}

export interface UsbAltsettingSnapshot {
    bInterfaceNumber: number;
    bAlternateSetting: number;
    bInterfaceClass: number;
    bInterfaceSubclass: number;
    bInterfaceProtocol: number;
    endpoints: UsbEndpointSnapshot[];
}

export interface UsbInterfaceSnapshot {
    alternateSettings: UsbAltsettingSnapshot[];
}

export interface UsbConfigSnapshot {
    bConfigurationValue: number;
    interfaces: UsbInterfaceSnapshot[];
}

export interface UsbDeviceSnapshot {
    deviceId: string; // "vid:pid:serial" — stable across reconnects
    name: string;
    vendorId: number;
    productId: number;
    bcdUSB: number;
    bDeviceClass: number;
    bDeviceSubclass: number;
    bDeviceProtocol: number;
    maxPacketSize0: number;
    serialNumber: string | null;
    configurations: UsbConfigSnapshot[];
}

interface Mirror {
    snapshot: UsbDeviceSnapshot;
    kind: "dev" | "handle";
}

// wasm32 struct sizes/offsets, pinned by /tmp probe against libusb.h
// (clang --target=wasm32-wasip1 _Static_asserts): pointers are 4 bytes,
// natural alignment -> endpoint 20 B (pad at 9..11), config 24 B.
const SZ_DEVICE_DESC = 18;
const SZ_CONFIG = 24;
const SZ_INTERFACE = 8;
const SZ_IFDESC = 24;
const SZ_ENDPOINT = 20;

function writeDeviceDesc(mem: MemIO, p: number, s: UsbDeviceSnapshot): void {
    mem.setU8(p + 0, 18); // bLength
    mem.setU8(p + 1, 0x01); // bDescriptorType = DEVICE
    mem.setU16(p + 2, s.bcdUSB || 0x200);
    mem.setU8(p + 4, s.bDeviceClass);
    mem.setU8(p + 5, s.bDeviceSubclass);
    mem.setU8(p + 6, s.bDeviceProtocol);
    mem.setU8(p + 7, s.maxPacketSize0 || 8);
    mem.setU16(p + 8, s.vendorId);
    mem.setU16(p + 10, s.productId);
    mem.setU16(p + 12, 0x0100); // bcdDevice
    mem.setU8(p + 14, 0); // iManufacturer (no string indices via WebUSB)
    mem.setU8(p + 15, 0);
    mem.setU8(p + 16, 0);
    mem.setU8(p + 17, s.configurations.length);
}

/** Carves one config-descriptor block (config + interfaces + altsettings +
 * endpoints) into wasm memory; single allocation, freed with one free().
 *
 * Defensive against degraded snapshots: any missing level (interfaces,
 * alternateSettings, endpoints) is treated as empty, and an interface with
 * no altsettings writes NULL/0 — libusb-legal shapes gphoto2.c's
 * find_first_altsetting skips without touching. */
function writeConfigDesc(
    h: UsbRuntimeHooks,
    s: UsbDeviceSnapshot,
    configIndex: number
): number {
    const cfg = s.configurations[configIndex];
    if (!cfg) return 0;
    const interfaces = cfg.interfaces ?? [];

    // One shared plan: config, interface array, then per interface, per
    // altsetting: [ifd][endpoints]. Layout and writer iterate the same plan.
    let size = SZ_CONFIG + SZ_INTERFACE * interfaces.length;
    const plan = interfaces.map((iface) =>
        (iface?.alternateSettings ?? []).map((alt) => {
            const ifdOff = size;
            size += SZ_IFDESC;
            const epOff = size;
            size += SZ_ENDPOINT * (alt?.endpoints ?? []).length;
            return { ifdOff, epOff };
        })
    );

    const base = h.alloc(size, 4);
    const mem = h.mem;

    interfaces.forEach((iface, i) => {
        const alts = iface?.alternateSettings ?? [];
        const row = plan[i] ?? [];
        const ip = base + SZ_CONFIG + SZ_INTERFACE * i;
        if (!alts.length) {
            // No altsettings: NULL array pointer, num_altsetting 0.
            mem.setU32(ip + 0, 0);
            mem.setU32(ip + 4, 0);
            return;
        }
        const arr = base + row[0].ifdOff;
        mem.setU32(ip + 0, arr);
        mem.setU32(ip + 4, alts.length);

        alts.forEach((alt, a) => {
            const eps = alt?.endpoints ?? [];
            const p = base + row[a].ifdOff;
            mem.setU8(p + 0, 9); // bLength
            mem.setU8(p + 1, 0x04); // bDescriptorType = INTERFACE
            mem.setU8(p + 2, alt?.bInterfaceNumber ?? 0);
            mem.setU8(p + 3, alt?.bAlternateSetting ?? 0);
            mem.setU8(p + 4, eps.length);
            mem.setU8(p + 5, alt?.bInterfaceClass ?? 0);
            mem.setU8(p + 6, alt?.bInterfaceSubclass ?? 0);
            mem.setU8(p + 7, alt?.bInterfaceProtocol ?? 0);
            mem.setU8(p + 8, 0); // iInterface
            mem.setU32(p + 12, base + row[a].epOff);
            mem.setU32(p + 16, 0); // extra
            mem.setU32(p + 20, 0); // extra_length

            eps.forEach((ep, e) => {
                const epP = base + row[a].epOff + SZ_ENDPOINT * e;
                mem.setU8(epP + 0, 7); // bLength
                mem.setU8(epP + 1, 0x05); // bDescriptorType = ENDPOINT
                mem.setU8(epP + 2, ep?.bEndpointAddress ?? 0);
                mem.setU8(epP + 3, ep?.bmAttributes ?? 0);
                mem.setU16(epP + 4, ep?.wMaxPacketSize ?? 0);
                mem.setU8(epP + 6, 0); // bInterval
                mem.setU8(epP + 7, 0); // bRefresh
                mem.setU8(epP + 8, 0); // bSynchAddress
                mem.setU32(epP + 12, 0); // extra
                mem.setU32(epP + 16, 0); // extra_length
            });
        });
    });

    mem.setU8(base + 0, 9); // bLength
    mem.setU8(base + 1, 0x02); // bDescriptorType = CONFIG
    mem.setU16(base + 2, 0); // wTotalLength (unused by the camlib)
    mem.setU8(base + 4, interfaces.length);
    mem.setU8(base + 5, cfg.bConfigurationValue);
    mem.setU8(base + 6, 0); // iConfiguration
    mem.setU8(base + 7, 0x80); // bmAttributes: bus-powered
    mem.setU8(base + 8, 50); // MaxPower (100 mA units of 2 mA)
    mem.setU32(base + 12, base + SZ_CONFIG);
    mem.setU32(base + 16, 0); // extra
    mem.setU32(base + 20, 0); // extra_length
    return base;
}

function maxPacketSize(s: UsbDeviceSnapshot, endpoint: number): number {
    for (const cfg of s.configurations ?? [])
        for (const iface of cfg?.interfaces ?? [])
            for (const alt of iface?.alternateSettings ?? [])
                for (const ep of alt?.endpoints ?? [])
                    if (ep?.bEndpointAddress === endpoint)
                        return ep.wMaxPacketSize ?? 0;
    return LIBUSB.NOT_FOUND;
}

/**
 * Rc conventions across the bridge: main-side ops return LIBUSB codes in
 * `rc` with ok=true. Transfers additionally use rc as the transferred-byte
 * count on success (>= 0); negative = error (e.g. -7 raced timeout, -9
 * stall). Other ops return 0/negative only. !ok means the bridge transport
 * itself failed (no SAB, deadline, host crash) — its rc is a PAK_ERR whose
 * scale collides with LIBUSB's, so map coarsely instead of propagating.
 */
function rcOf(res: RpcResult): number {
    if (res.ok) return res.rc;
    return res.rc === PAK_ERR.UNSUPPORTED ? LIBUSB.NOT_SUPPORTED : LIBUSB.IO;
}

export interface UsbImports {
    imports: Record<string, (...a: any[]) => unknown>;
    /** Resolves the currently granted USB device to a libusb_device* mirror,
     * or 0 when nothing is granted. Called by tryConnectUsb. */
    grantedDev(): number;
}

export function usbImports(h: UsbRuntimeHooks): UsbImports {
    const mirrors = new Map<number, Mirror>();
    let nextPtr = 1;

    const mirrorFor = (ptr: number): Mirror | null => {
        const m = mirrors.get(ptr);
        if (!m) {
            // A stale/foreign pointer: real libusb would segfault; we just
            // report invalid parameter.
            return null;
        }
        return m;
    };

    const call = (
        op: string,
        args: Record<string, unknown>,
        deadlineMs = DEFAULT_DEADLINE_MS
    ): RpcResult => {
        const br = h.bridge();
        if (!br) return { ok: false, rc: PAK_ERR.UNSUPPORTED };
        return br.call("usb", op, args, deadlineMs);
    };

    /** A failed op's reason (DOMException name) rides the result data; on
     * failure we emit a user-facing hint through the runtime log. */
    const callChecked = (
        op: string,
        args: Record<string, unknown>,
        hintFor: Record<string, string>
    ): RpcResult => {
        const res = call(op, args);
        if (res.ok && res.rc >= 0) return res;
        const reasonBytes = res.ok ? res.data : undefined;
        const reason = reasonBytes
            ? ((JSON.parse(new TextDecoder().decode(reasonBytes)) as { reason?: string }).reason ??
              "?")
            : "?";
        h.log?.(
            `[usb] ${op} failed (${reason})${hintFor[reason] ? `: ${hintFor[reason]}` : ""}`
        );
        return res;
    };

    const grantedDev = (): number => {
        const res = call("granted", {});
        if (!res.ok || !res.data) return 0;
        const snapshot = JSON.parse(new TextDecoder().decode(res.data)) as UsbDeviceSnapshot;
        for (const [ptr, m] of mirrors)
            if (m.snapshot.deviceId === snapshot.deviceId) return ptr;
        const ptr = h.alloc(4, 4);
        mirrors.set(ptr, { snapshot, kind: "dev" });
        return ptr;
    };

    const CLAIM_HINTS: Record<string, string> = {
        NotFoundError: "interface not found in the descriptor",
        InvalidStateError: "device not opened or not configured",
        NetworkError: "device busy, claimed by the OS or another program (unmount it?)",
        AbortError: "device busy, claimed by the OS or another program (unmount it?)",
        SecurityError: "protected interface class or permission denied",
    };
    const OPEN_HINTS: Record<string, string> = {
        NotFoundError: "device no longer connected",
        NetworkError: "could not open the device (in use by another program?)",
        AbortError: "could not open the device (in use by another program?)",
    };

    const imports: Record<string, (...a: any[]) => unknown> = {};

    imports["libusb_open"] = (dev: number, handleOut: number): number => {
        const m = mirrorFor(dev);
        if (!m) return LIBUSB.INVALID_PARAM;
        if (rcOf(callChecked("open", { deviceId: m.snapshot.deviceId }, OPEN_HINTS)) !== LIBUSB.SUCCESS)
            return LIBUSB.NO_DEVICE;
        const ptr = h.alloc(4, 4);
        mirrors.set(ptr, { snapshot: m.snapshot, kind: "handle" });
        h.mem.setU32(handleOut, ptr);
        return LIBUSB.SUCCESS;
    };

    imports["libusb_close"] = (handle: number): void => {
        const m = mirrorFor(handle);
        if (!m) return;
        void call("close", { deviceId: m.snapshot.deviceId });
        mirrors.delete(handle);
        h.free(handle);
    };

    imports["libusb_claim_interface"] = (handle: number, iface: number): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        return rcOf(
            callChecked("claim", { deviceId: m.snapshot.deviceId, iface }, CLAIM_HINTS)
        );
    };

    imports["libusb_release_interface"] = (handle: number, iface: number): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        return rcOf(call("release", { deviceId: m.snapshot.deviceId, iface }));
    };

    imports["libusb_set_interface_alt_setting"] = (
        handle: number,
        iface: number,
        alt: number
    ): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        return rcOf(call("alt", { deviceId: m.snapshot.deviceId, iface, alt }));
    };

    imports["libusb_set_auto_detach_kernel_driver"] = (): number => LIBUSB.SUCCESS;

    imports["libusb_clear_halt"] = (handle: number, endpoint: number): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        return rcOf(call("clearhalt", { deviceId: m.snapshot.deviceId, endpoint }));
    };

    imports["libusb_get_device_descriptor"] = (dev: number, desc: number): number => {
        const m = mirrorFor(dev);
        if (!m) return LIBUSB.INVALID_PARAM;
        writeDeviceDesc(h.mem, desc, m.snapshot);
        return LIBUSB.SUCCESS;
    };

    imports["libusb_get_config_descriptor"] = (
        dev: number,
        index: number,
        configOut: number
    ): number => {
        const m = mirrorFor(dev);
        if (!m) return LIBUSB.INVALID_PARAM;
        if (index < 0 || index >= m.snapshot.configurations.length)
            return LIBUSB.NOT_FOUND;
        const block = writeConfigDesc(h, m.snapshot, index);
        if (!block) return LIBUSB.NOT_FOUND;
        h.mem.setU32(configOut, block);
        return LIBUSB.SUCCESS;
    };

    imports["libusb_free_config_descriptor"] = (config: number): void => {
        if (config) h.free(config);
    };

    imports["libusb_get_max_packet_size"] = (dev: number, endpoint: number): number => {
        const m = mirrorFor(dev);
        if (!m) return LIBUSB.NOT_FOUND;
        return maxPacketSize(m.snapshot, endpoint);
    };

    // Bulk/interrupt share one bridge op: direction comes from the endpoint
    // address (bit 7), interrupt matters for the host-side endpoint type.
    const doTransfer = (
        handle: number,
        endpoint: number,
        data: number,
        len: number,
        transferredOut: number,
        timeout: number,
        interrupt: boolean
    ): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        if (transferredOut) h.mem.setU32(transferredOut, 0);
        const out = (endpoint & 0x80) === 0;
        const args: Record<string, unknown> = {
            deviceId: m.snapshot.deviceId,
            endpoint,
            len,
            interrupt,
            timeoutMs: timeout || DEFAULT_DEADLINE_MS,
        };
        if (out && len > 0) args.payload = new Uint8Array(h.mem.bytes(data, len));
        const res = call("transfer", args, (timeout || DEFAULT_DEADLINE_MS) + 2000);
        if (!res.ok) return rcOf(res);
        if (res.rc < 0) return res.rc; // negative libusb error (e.g. stall, raced timeout)
        const n = Math.min(res.rc, out ? len : len);
        if (out) {
            if (transferredOut) h.mem.setU32(transferredOut, n);
            return LIBUSB.SUCCESS;
        }
        const got = res.data ?? new Uint8Array(0);
        if (got.length > 0 && n > 0)
            h.mem.setBytes(data, got.subarray(0, n));
        if (transferredOut) h.mem.setU32(transferredOut, n);
        return LIBUSB.SUCCESS;
    };

    imports["libusb_bulk_transfer"] = (
        handle: number,
        endpoint: number,
        data: number,
        len: number,
        transferredOut: number,
        timeout: number
    ): number => doTransfer(handle, endpoint, data, len, transferredOut, timeout, false);

    imports["libusb_interrupt_transfer"] = (
        handle: number,
        endpoint: number,
        data: number,
        len: number,
        transferredOut: number,
        timeout: number
    ): number => doTransfer(handle, endpoint, data, len, transferredOut, timeout, true);

    imports["libusb_control_transfer"] = (
        handle: number,
        bmRequestType: number,
        bRequest: number,
        wValue: number,
        wIndex: number,
        data: number,
        wLength: number,
        timeout: number
    ): number => {
        const m = mirrorFor(handle);
        if (!m) return LIBUSB.INVALID_PARAM;
        const setup = {
            bmRequestType,
            bRequest,
            wValue,
            wIndex,
        };
        const res = call(
            "control",
            {
                deviceId: m.snapshot.deviceId,
                ...setup,
                wLength,
                payload:
                    !(bmRequestType & 0x80) && wLength > 0
                        ? new Uint8Array(h.mem.bytes(data, wLength))
                        : undefined,
                timeoutMs: timeout || DEFAULT_DEADLINE_MS,
            },
            (timeout || DEFAULT_DEADLINE_MS) + 2000
        );
        if (!res.ok) return rcOf(res);
        if (res.rc < 0) return res.rc; // negative libusb error
        if (bmRequestType & 0x80) {
            const got = res.data ?? new Uint8Array(0);
            const n = Math.min(got.length, wLength, res.rc);
            h.mem.setBytes(data, got.subarray(0, n));
            return n;
        }
        return res.rc; // bytesWritten
    };

    return { imports, grantedDev };
}
