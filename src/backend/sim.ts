import {
    PAK_ERR,
    jsonPayload,
    type OpResult,
    type SyncOpBackend,
} from "./moduleBridge.js";
import type { DeviceSnapshot } from "./structs.js";
import { PakDeviceFilter } from "./libpak.js";

/** Generic dummy radio for headless runs and the test suite. Answers every
 * bridge op with plain literal data - no real device personality. */

const SERVICE_UUID = "00000000-0000-0000-0000-00000000a001";
const TX_UUID = "00000000-0000-0000-0000-00000000a002";
const RX_UUID = "00000000-0000-0000-0000-00000000a003";

export class SimRadio implements SyncOpBackend {
    readonly deviceId = "dev:sim";
    private connected = false;
    private socketId: string | null = null;
    private rx: Uint8Array[] = [];

    private snapshot(): DeviceSnapshot {
        return {
            deviceId: this.deviceId,
            isClassic: false,
            isConnected: this.connected,
            isBonded: true,
            name: "Sim Device",
            macAddress: "00:11:22:33:44:55",
            btClass: 0,
        };
    }

    op(op: string, args: any): OpResult {
        switch (op) {
            case "isEnabled":
                return { rc: 0, data: new Uint8Array([1]) };
            case "isSupported":
                return { rc: 0, data: new Uint8Array([1]) };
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
            case "devices.count": {
                const n = args.filter === PakDeviceFilter.CONNECTED ? (this.connected ? 1 : 0) : 1;
                return { rc: 0, data: new Uint8Array(new Int32Array([n]).buffer) };
            }
            case "device.get":
                if (args.index !== 0 || (args.filter === PakDeviceFilter.CONNECTED && !this.connected))
                    return { rc: 0 };
                return { rc: 0, data: jsonPayload(this.snapshot()) };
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
            case "device.mfrData":
                return { rc: 0 };
            case "service.get":
                if (args.index !== 0 || args.deviceId !== this.deviceId) return { rc: 0 };
                return {
                    rc: 0,
                    data: jsonPayload({
                        serviceId: `svc:${SERVICE_UUID}`,
                        uuid: SERVICE_UUID,
                        handle: 0x0020,
                    }),
                };
            case "characteristic.get": {
                const chars = [
                    { characteristicId: `chr:${TX_UUID}`, uuid: TX_UUID, handle: 0x0021, mtu: 247, flags: ["write"] },
                    { characteristicId: `chr:${RX_UUID}`, uuid: RX_UUID, handle: 0x0022, mtu: 247, flags: ["notify", "read"] },
                ];
                if (args.serviceId !== `svc:${SERVICE_UUID}` || args.index < 0 || args.index >= chars.length)
                    return { rc: 0 };
                return { rc: 0, data: jsonPayload(chars[args.index]) };
            }
            case "characteristic.read":
            case "characteristic.write":
            case "characteristic.setWatching":
            case "characteristic.setCccd":
            case "characteristic.cachedValue":
                return { rc: 0 };
            case "characteristic.watch":
                return this.rx.shift()
                    ? { rc: 0, data: this.rx[0] }
                    : { rc: PAK_ERR.NON_FATAL };
            case "socket.open":
                if (args.uuid.toLowerCase() !== SERVICE_UUID)
                    return { rc: PAK_ERR.NO_CONNECTION };
                this.connected = true;
                this.socketId = "sock:sim";
                this.rx = [];
                return { rc: 0, data: jsonPayload({ socketId: this.socketId }) };
            case "socket.write": {
                if (args.socketId !== this.socketId) return { rc: PAK_ERR.DISCONNECTED };
                // Echo the written bytes back as the response.
                this.rx.push(new Uint8Array(args.data));
                return { rc: 0 };
            }
            case "socket.read": {
                if (args.socketId !== this.socketId) return { rc: PAK_ERR.DISCONNECTED };
                const next = this.rx.shift();
                return next ? { rc: 0, data: next } : { rc: 0 };
            }
            case "socket.close":
                if (args.socketId === this.socketId) {
                    this.socketId = null;
                    this.rx = [];
                }
                return { rc: 0 };
            default:
                return { rc: PAK_ERR.UNIMPLEMENTED };
        }
    }
}

/** Fresh dummy backend instance. */
export function simBackend(): SimRadio {
    return new SimRadio();
}
