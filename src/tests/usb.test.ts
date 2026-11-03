import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemIO } from "../backend/structs.js";
import { DEFAULT_DEADLINE_MS, PAK_ERR } from "../backend/moduleBridge.js";
import {
    LIBUSB,
    usbImports,
    type UsbDeviceSnapshot,
    type UsbRuntimeHooks,
} from "../backend/usb.js";
import { parseConfigDescriptor } from "../backend/usbHost.js";

const SNAPSHOT: UsbDeviceSnapshot = {
    deviceId: "4a9:32b4:abc123",
    name: "Canon EOS",
    vendorId: 0x04a9,
    productId: 0x32b4,
    bcdUSB: 0x200,
    bDeviceClass: 0,
    bDeviceSubclass: 0,
    bDeviceProtocol: 0,
    maxPacketSize0: 64,
    serialNumber: "abc123",
    configurations: [
        {
            bConfigurationValue: 1,
            interfaces: [
                {
                    alternateSettings: [
                        {
                            bInterfaceNumber: 0,
                            bAlternateSetting: 0,
                            bInterfaceClass: 6, // still image
                            bInterfaceSubclass: 1,
                            bInterfaceProtocol: 1,
                            endpoints: [
                                {
                                    bEndpointAddress: 0x81,
                                    bmAttributes: 2,
                                    wMaxPacketSize: 512,
                                },
                                {
                                    bEndpointAddress: 0x02,
                                    bmAttributes: 2,
                                    wMaxPacketSize: 512,
                                },
                                {
                                    bEndpointAddress: 0x83,
                                    bmAttributes: 3,
                                    wMaxPacketSize: 8,
                                },
                            ],
                        },
                    ],
                },
            ],
        },
    ],
};

/** Bump allocator over a fixed wasm memory; free() is a no-op (tests don't
 * exhaust it). Mirrors the Runtime allocator's ptr contract. */
function hooksWith(
    handlers: Record<string, (args: any) => { rc: number; data?: Uint8Array }>
): UsbRuntimeHooks & { mem: MemIO } {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const mem = new MemIO(memory);
    let top = 64;
    return {
        mem,
        alloc(size: number): number {
            const p = top;
            top += size;
            return p;
        },
        free(): void {},
        bridge() {
            return {
                call(
                    svc: string,
                    op: string,
                    args: any = {},
                    _deadlineMs = DEFAULT_DEADLINE_MS
                ) {
                    const h = handlers[`${svc}:${op}`];
                    if (!h) return { ok: false, rc: PAK_ERR.UNSUPPORTED };
                    const r = h(args) as {
                        rc: number;
                        data?: Uint8Array;
                        ok?: boolean;
                    };
                    // handlers returning ok:false simulate bridge-transport
                    // failures (PAK_ERR scale); the rest are main-side results
                    if (r.ok === false)
                        return { ok: false, rc: r.rc } as const;
                    return { ok: true, rc: r.rc, data: r.data };
                },
            };
        },
    };
}

describe("usb imports", () => {
    it("grants a device and mirrors it as a libusb_device*", () => {
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        assert.notEqual(dev, 0);
        // second grant reuses the mirror for the same deviceId
        assert.equal(usb.grantedDev(), dev);
        // no grant -> 0
        const none = hooksWith({ "usb:granted": () => ({ rc: PAK_ERR.NO_CONNECTION }) });
        assert.equal(usbImports(none).grantedDev(), 0);
    });

    it("fills the 18-byte device descriptor", () => {
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const out = h.alloc(4, 4);
        assert.equal(usb.imports["libusb_get_device_descriptor"](dev, out), 0);
        assert.equal(h.mem.u8(out), 18); // bLength
        assert.equal(h.mem.u8(out + 1), 0x01); // DEVICE
        assert.equal(h.mem.u16(out + 2), 0x200); // bcdUSB
        assert.equal(h.mem.u8(out + 7), 64); // bMaxPacketSize0
        assert.equal(h.mem.u16(out + 8), 0x04a9);
        assert.equal(h.mem.u16(out + 10), 0x32b4);
        assert.equal(h.mem.u8(out + 17), 1); // bNumConfigurations
    });

    it("packs config/interface/endpoint structs find_ep can walk", () => {
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const cfgOut = h.alloc(4, 4);
        assert.equal(usb.imports["libusb_get_config_descriptor"](dev, 0, cfgOut), 0);
        const cfg = h.mem.u32(cfgOut);

        // config header
        assert.equal(h.mem.u8(cfg + 0), 9);
        assert.equal(h.mem.u8(cfg + 1), 0x02);
        assert.equal(h.mem.u8(cfg + 4), 1); // bNumInterfaces
        assert.equal(h.mem.u8(cfg + 5), 1); // bConfigurationValue
        assert.equal(h.mem.u32(cfg + 12), cfg + 24); // interface array

        // interface[0] -> altsetting[0]
        const iface = cfg + 24;
        assert.equal(h.mem.u32(iface + 4), 1); // num_altsetting
        const ifd = h.mem.u32(iface + 0);
        assert.equal(h.mem.u8(ifd + 0), 9);
        assert.equal(h.mem.u8(ifd + 1), 0x04);
        assert.equal(h.mem.u8(ifd + 4), 3); // bNumEndpoints
        assert.equal(h.mem.u8(ifd + 5), 6); // still image class

        // endpoint walk, exactly like gphoto2.c's gp_libusb1_find_ep
        const eps = h.mem.u32(ifd + 12);
        assert.equal(h.mem.u8(eps + 2), 0x81); // bulk in
        assert.equal(h.mem.u16(eps + 4), 512);
        assert.equal(h.mem.u8(eps + 20 + 2), 0x02); // bulk out
        assert.equal(h.mem.u8(eps + 40 + 2), 0x83); // interrupt in
        assert.equal(h.mem.u16(eps + 40 + 4), 8);

        // out-of-range config index
        assert.equal(usb.imports["libusb_get_config_descriptor"](dev, 1, cfgOut), -5);
        assert.equal(usb.imports["libusb_get_config_descriptor"](dev, -1, cfgOut), -5);
    });

    it("resolves max packet sizes from the snapshot", () => {
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        assert.equal(usb.imports["libusb_get_max_packet_size"](dev, 0x81), 512);
        assert.equal(usb.imports["libusb_get_max_packet_size"](dev, 0x83), 8);
        assert.equal(usb.imports["libusb_get_max_packet_size"](dev, 0x99), -5);
    });

    it("routes bulk OUT payloads and bulk IN results", () => {
        let sent: Uint8Array | null = null;
        let gotIn = false;
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
            "usb:open": () => ({ rc: 0 }),
            "usb:transfer": (args) => {
                if (args.endpoint & 0x80) {
                    gotIn = true;
                    // rc = transferred byte count
                    return { rc: 4, data: new Uint8Array([1, 2, 3, 4]) };
                }
                sent = args.payload as Uint8Array;
                return { rc: 4 }; // bytesWritten
            },
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const handleOut = h.alloc(4, 4);
        assert.equal(usb.imports["libusb_open"](dev, handleOut), 0);
        const handle = h.mem.u32(handleOut);

        // OUT: payload read from wasm memory
        const outBuf = h.alloc(4, 1);
        h.mem.setBytes(outBuf, [0xde, 0xad, 0xbe, 0xef]);
        const tOut = h.alloc(4, 4);
        assert.equal(
            usb.imports["libusb_bulk_transfer"](handle, 0x02, outBuf, 4, tOut, 1000),
            0
        );
        assert.equal(h.mem.u32(tOut), 4); // transferred == len
        assert.deepEqual([...(sent as unknown as Uint8Array)], [0xde, 0xad, 0xbe, 0xef]);

        // IN: result written back, transferred = min(got, len)
        const inBuf = h.alloc(16, 1);
        const tIn = h.alloc(4, 4);
        assert.equal(
            usb.imports["libusb_bulk_transfer"](handle, 0x81, inBuf, 16, tIn, 1000),
            0
        );
        assert.equal(gotIn, true);
        assert.equal(h.mem.u32(tIn), 4);
        assert.deepEqual([...h.mem.bytes(inBuf, 4)], [1, 2, 3, 4]);
    });

    it("propagates main-side rc (raced timeout) and maps bridge failures", () => {
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
            "usb:open": () => ({ rc: 0 }),
            "usb:transfer": () => ({ rc: LIBUSB.TIMEOUT }),
            "usb:claim": () => ({ ok: false, rc: PAK_ERR.UNDEFINED }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const handleOut = h.alloc(4, 4);
        usb.imports["libusb_open"](dev, handleOut);
        const handle = h.mem.u32(handleOut);
        const t = h.alloc(4, 4);
        // main-side TIMEOUT rides ok=true as rc -7 -> propagates verbatim
        assert.equal(
            usb.imports["libusb_bulk_transfer"](handle, 0x81, 0, 16, t, 100),
            -7
        );
        assert.equal(h.mem.u32(t), 0);
        // bridge-level failure (PAK_ERR scale) maps coarsely to LIBUSB.IO
        assert.equal(usb.imports["libusb_claim_interface"](handle, 0), -1);
    });

    it("degrades without a bridge like the BT imports", () => {
        const memory = new WebAssembly.Memory({ initial: 1 });
        const usb = usbImports({
            mem: new MemIO(memory),
            alloc: (p) => p,
            free: () => {},
            bridge: () => null,
        });
        assert.equal(usb.grantedDev(), 0);
    });

    it("survives degraded snapshots (missing levels -> libusb-legal empties)", () => {
        // Plain object -> JSON round-trip: deliberately omits fields the
        // real snapshot type requires.
        const degraded = JSON.parse(
            JSON.stringify({
                ...SNAPSHOT,
                configurations: [
                {
                    bConfigurationValue: 1,
                    // interfaces omitted entirely
                },
                {
                    bConfigurationValue: 2,
                    interfaces: [
                        {
                            // alternateSettings omitted
                        },
                        {
                            alternateSettings: [
                                {
                                    bInterfaceNumber: 0,
                                    // endpoints omitted
                                },
                                {
                                    bInterfaceNumber: 0,
                                    bAlternateSetting: 1,
                                    bInterfaceClass: 6,
                                    endpoints: [],
                                },
                            ],
                        },
                    ],
                },
                ],
            })
        ) as UsbDeviceSnapshot;
        const h = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(degraded)),
            }),
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const cfgOut = h.alloc(4, 4);

        // config 0: no interfaces -> bNumInterfaces 0
        assert.equal(usb.imports["libusb_get_config_descriptor"](dev, 0, cfgOut), 0);
        assert.equal(h.mem.u8(h.mem.u32(cfgOut) + 4), 0);

        // config 1: interface 0 has no altsettings -> NULL/0 (libusb-legal,
        // find_first_altsetting skips it); interface 1 has empty-alt
        // + endpoint-less alts, also skippable but written
        assert.equal(usb.imports["libusb_get_config_descriptor"](dev, 1, cfgOut), 0);
        const cfg = h.mem.u32(cfgOut);
        assert.equal(h.mem.u8(cfg + 4), 2);
        const iface0 = h.mem.u32(cfg + 12);
        assert.equal(h.mem.u32(iface0 + 0), 0); // altsetting NULL
        assert.equal(h.mem.u32(iface0 + 4), 0); // num_altsetting 0
        const iface1 = h.mem.u32(cfg + 12) + 8;
        assert.equal(h.mem.u32(iface1 + 4), 2); // num_altsetting 2
        const ifd0 = h.mem.u32(iface1 + 0);
        assert.equal(h.mem.u8(ifd0 + 4), 0); // bNumEndpoints 0

        // no endpoints anywhere -> max packet size NOT_FOUND
        assert.equal(usb.imports["libusb_get_max_packet_size"](dev, 0x81), -5);
    });
});

describe("raw config descriptor parsing", () => {
    // Fixture mirroring vcam's canon_1300d: config value 1, still-image
    // interface (class 6/1/1), bulk-in 0x81 (512), bulk-out 0x02 (512),
    // interrupt-in 0x83 (8).
    const raw = new Uint8Array([
        // config descriptor (9)
        9, 0x02, 0x27, 0x00, 1, 1, 0, 0x80, 50,
        // interface descriptor (9), altsetting 0
        9, 0x04, 0, 0, 3, 6, 1, 1, 0,
        // endpoint 0x81 bulk (7)
        7, 0x05, 0x81, 0x02, 0x00, 0x02, 0,
        // endpoint 0x02 bulk (7)
        7, 0x05, 0x02, 0x02, 0x00, 0x02, 0,
        // endpoint 0x83 interrupt (7)
        7, 0x05, 0x83, 0x03, 0x08, 0x00, 0,
    ]);

    it("parses the vcam-shaped descriptor chain", () => {
        const parsed = parseConfigDescriptor(raw);
        assert.ok(parsed);
        assert.equal(parsed.bConfigurationValue, 1);
        assert.equal(parsed.interfaces.length, 1);
        const alts = parsed.interfaces[0].alternateSettings;
        assert.equal(alts.length, 1);
        assert.equal(alts[0].bInterfaceClass, 6);
        assert.equal(alts[0].bInterfaceSubclass, 1);
        assert.equal(alts[0].bInterfaceProtocol, 1);
        assert.deepEqual(
            alts[0].endpoints.map((e) => e.bEndpointAddress),
            [0x81, 0x02, 0x83]
        );
        assert.deepEqual(
            alts[0].endpoints.map((e) => e.wMaxPacketSize),
            [512, 512, 8]
        );
        assert.deepEqual(
            alts[0].endpoints.map((e) => e.bmAttributes),
            [2, 2, 3]
        );
    });

    it("groups same-numbered interface descriptors as alternate settings", () => {
        const two = new Uint8Array([
            9, 0x02, 0x2d, 0x00, 1, 2, 0, 0x80, 50,
            9, 0x04, 0, 0, 1, 6, 1, 1, 0, // iface 0 alt 0
            7, 0x05, 0x81, 0x02, 0x00, 0x02, 0,
            9, 0x04, 0, 1, 1, 6, 1, 1, 0, // iface 0 alt 1
            7, 0x05, 0x82, 0x02, 0x00, 0x02, 0,
        ]);
        const parsed = parseConfigDescriptor(two);
        assert.ok(parsed);
        assert.equal(parsed.bConfigurationValue, 2);
        assert.equal(parsed.interfaces.length, 1);
        assert.equal(parsed.interfaces[0].alternateSettings.length, 2);
        assert.equal(parsed.interfaces[0].alternateSettings[1].bAlternateSetting, 1);
    });

    it("rejects garbage and tolerates truncation", () => {
        assert.equal(parseConfigDescriptor(new Uint8Array([0, 0])), null);
        assert.equal(parseConfigDescriptor(new Uint8Array([9, 0x01, 0, 0, 0, 0, 0, 0, 0])), null);
        // truncated endpoint descriptor: stops cleanly, keeps what parsed
        const cut = raw.subarray(0, 20); // config + interface + 4 bytes of ep
        const parsed = parseConfigDescriptor(cut);
        assert.ok(parsed);
        assert.equal(parsed.interfaces.length, 1);
        assert.equal(parsed.interfaces[0].alternateSettings[0].endpoints.length, 0);
    });
});

describe("claim failure reporting", () => {
    function hooksClaimFail(): UsbRuntimeHooks & { mem: MemIO; logs: string[] } {
        const base = hooksWith({
            "usb:granted": () => ({
                rc: 0,
                data: new TextEncoder().encode(JSON.stringify(SNAPSHOT)),
            }),
            "usb:open": () => ({ rc: 0 }),
            "usb:claim": () => ({
                // main-side failure: ok=true, rc = libusb code, reason rides data
                rc: -4,
                data: new TextEncoder().encode(JSON.stringify({ reason: "NetworkError" })),
            }),
        });
        const logs: string[] = [];
        return {
            ...base,
            logs,
            log: (text: string) => logs.push(text),
        } as UsbRuntimeHooks & { mem: MemIO; logs: string[] };
    }

    it("words a hint when the interface claim fails", () => {
        const h = hooksClaimFail();
        const usb = usbImports(h);
        const dev = usb.grantedDev();
        const handleOut = h.alloc(4, 4);
        assert.equal(usb.imports["libusb_open"](dev, handleOut), 0);
        const handle = h.mem.u32(handleOut);
        // the mapped libusb rc reaches the module (NO_DEVICE -> gp IO_USB_FIND)
        assert.equal(usb.imports["libusb_claim_interface"](handle, 0), -4);
        assert.equal(h.logs.length, 1);
        assert.match(h.logs[0], /\[usb\] claim failed \(NetworkError\)/);
        assert.match(h.logs[0], /busy, claimed by the OS or another program/);
    });

    it("stays silent on successful ops", () => {
        const h = hooksClaimFail();
        // replace claim with success
        (h as any).bridge = () => ({
            call(_svc: string, op: string, _args?: any) {
                if (op === "claim") return { ok: true, rc: 0 };
                return { ok: false, rc: PAK_ERR.UNSUPPORTED };
            },
        });
        const usb = usbImports(h);
        const dev = usb.grantedDev(); // will fail now (granted op gone) -> 0
        assert.equal(dev, 0);
        assert.equal(h.logs.length, 0); // no claim attempted, no log
    });
});
