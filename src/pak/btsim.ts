import { PAK_ERR, jsonPayload, type OpResult, type SyncOpBackend } from "./moduleBridge.js";
import { BT_FEATURE } from "./bluetooth.js";
import type { DeviceSnapshot } from "./structs.js";

const SERVICE_UUID = "aeac4a03-dff5-498f-843a-34487cf133eb";
const TX_UUID = "aeac4a04-a1c8-4e0f-9b2d-6f5a7c8d9e01";
const RX_UUID = "aeac4a05-b2d9-4f10-8c3e-706b8d9eaf02";

const GET_BATTERY = 0xc007;
const GET_FW_VER = 0xc042;

const FILTER_BONDED = 1;
const FILTER_CONNECTED = 2;

interface SocketState {
    rx: Uint8Array[];
}

function crc16Modbus(data: Uint8Array): number {
    let crc = 0xffff;
    for (const byte of data) {
        crc ^= byte;
        for (let j = 0; j < 8; j++) {
            crc = crc & 0x0001 ? (crc >> 1) ^ 0xa001 : crc >> 1;
        }
    }
    return crc;
}

function u16le(v: number): [number, number] {
    return [v & 0xff, (v >>> 8) & 0xff];
}

function buildResponse(command: number, payload: Uint8Array): Uint8Array {
    const frame = new Uint8Array(8 + payload.length + 2);
    frame[0] = 0x55;
    frame.set(u16le(0x0001), 1);
    frame.set(u16le(command), 3);
    frame.set(u16le(payload.length), 5);
    frame[7] = 0x00;
    frame.set(payload, 8);
    frame.set(u16le(crc16Modbus(frame.subarray(0, 8 + payload.length))), 8 + payload.length);
    return frame;
}

function batteryPayload(): Uint8Array {
    return new Uint8Array([3, 4, 0x80 | 92, 2, 0x80 | 85, 3, 0x80 | 77]);
}

function fwPayload(): Uint8Array {
    return new TextEncoder().encode("1.0.1.7.4");
}

export class SimBuds implements SyncOpBackend {
    readonly deviceId = "dev:sim-cmf";
    private connected = false;
    private nextSocket = 1;
    private sockets = new Map<string, SocketState>();

    private snapshot(): DeviceSnapshot {
        return {
            deviceId: this.deviceId,
            isClassic: false,
            isConnected: this.connected,
            isBonded: true,
            name: "CMF Buds Pro",
            macAddress: "AA:BB:CC:DD:EE:FF",
            btClass: 0x240404,
        };
    }

    private count(filter: number): number {
        if (filter === FILTER_CONNECTED) return this.connected ? 1 : 0;
        if (filter === FILTER_BONDED || filter === 0) return 1;
        return 0;
    }

    op(op: string, args: any): OpResult {
        switch (op) {
            case "isEnabled":
                return { rc: 0, data: new Uint8Array([1]) };
            case "isSupported":
                return { rc: 0, data: new Uint8Array([args.feat === BT_FEATURE.BLE ? 1 : 0]) };
            case "adapters.count":
                return { rc: 0, data: new Uint8Array([1, 0, 0, 0]) };
            case "adapter.get":
                if (args.index !== 0) return { rc: 0 };
                return {
                    rc: 0,
                    data: jsonPayload({
                        id: "adapter:sim",
                        address: "00:00:00:00:00:00",
                        name: "sim",
                        powered: true,
                    }),
                };
            case "devices.count":
                return { rc: 0, data: new Uint8Array(new Int32Array([this.count(args.filter)]).buffer) };
            case "device.get": {
                if (args.index !== 0 || !this.count(args.filter)) return { rc: 0 };
                return { rc: 0, data: jsonPayload(this.snapshot()) };
            }
            case "device.update":
                if (args.deviceId !== this.deviceId) return { rc: PAK_ERR.UNDEFINED };
                return { rc: 0, data: jsonPayload(this.snapshot()) };
            case "device.connect":
                if (args.deviceId !== this.deviceId) return { rc: PAK_ERR.NO_CONNECTION };
                this.connected = true;
                return { rc: 0 };
            case "device.disconnect":
                this.connected = false;
                return { rc: 0 };
            case "device.bond":
                return { rc: 0 };
            case "device.mfrData":
                return { rc: 0 };
            case "service.get": {
                if (args.index !== 0 || args.deviceId !== this.deviceId) return { rc: 0 };
                return {
                    rc: 0,
                    data: jsonPayload({ serviceId: `svc:${SERVICE_UUID}`, uuid: SERVICE_UUID, handle: 0x0020 }),
                };
            }
            case "characteristic.get": {
                const idx: number = args.index;
                const chars = [
                    { characteristicId: `chr:${TX_UUID}`, uuid: TX_UUID, handle: 0x0021, mtu: 247, flags: ["write"] },
                    { characteristicId: `chr:${RX_UUID}`, uuid: RX_UUID, handle: 0x0022, mtu: 247, flags: ["notify", "read"] },
                ];
                if (args.serviceId !== `svc:${SERVICE_UUID}` || idx < 0 || idx >= chars.length)
                    return { rc: 0 };
                return { rc: 0, data: jsonPayload(chars[idx]) };
            }
            case "characteristic.read":
            case "characteristic.write":
            case "characteristic.setWatching":
            case "characteristic.setCccd":
                return { rc: 0 };
            case "characteristic.cachedValue":
                return { rc: 0 };
            case "characteristic.watch": {
                for (const s of this.sockets.values()) {
                    const next = s.rx.shift();
                    if (next) return { rc: 0, data: next };
                }
                return { rc: PAK_ERR.NON_FATAL };
            }
            case "socket.open": {
                if (args.uuid.toLowerCase() !== SERVICE_UUID)
                    return { rc: PAK_ERR.NO_CONNECTION };
                this.connected = true;
                const socketId = `sock:sim-${this.nextSocket++}`;
                this.sockets.set(socketId, { rx: [] });
                return { rc: 0, data: jsonPayload({ socketId }) };
            }
            case "socket.write": {
                const sock = this.sockets.get(args.socketId);
                if (!sock) return { rc: PAK_ERR.DISCONNECTED };
                sock.rx.push(this.replyTo(new Uint8Array(args.data)));
                return { rc: 0 };
            }
            case "socket.read": {
                const sock = this.sockets.get(args.socketId);
                if (!sock) return { rc: PAK_ERR.DISCONNECTED };
                const next = sock.rx.shift();
                return next ? { rc: 0, data: next } : { rc: 0 };
            }
            case "socket.close":
                this.sockets.delete(args.socketId);
                return { rc: 0 };
            default:
                return { rc: PAK_ERR.UNIMPLEMENTED };
        }
    }

    private replyTo(req: Uint8Array): Uint8Array {
        if (req.length < 8 || req[0] !== 0x55) {
            return buildResponse(GET_BATTERY, new Uint8Array());
        }
        const cmd = (req[3] | (req[4] << 8)) >>> 0;
        switch (cmd) {
            case GET_BATTERY:
                return buildResponse(cmd, batteryPayload());
            case GET_FW_VER:
                return buildResponse(cmd, fwPayload());
            default:
                return buildResponse(cmd, new Uint8Array());
        }
    }
}

export function simBuds(): SimBuds {
    return new SimBuds();
}
