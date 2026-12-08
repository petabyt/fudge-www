import {
    MemIO,
    PakBtAdapter,
    PakBtDevice,
    PakGattCharacteristic,
    PakGattService,
    type AdapterSnapshot,
    type CharacteristicSnapshot,
    type DeviceSnapshot,
    type ServiceSnapshot,
} from "./structs.js";
import {
    DEFAULT_DEADLINE_MS,
    PAK_ERR,
    parseJson,
    type BtEvent,
    type ModuleBridge,
    type RpcResult,
} from "./moduleBridge.js";

export const BT_FEATURE = {
    BLE: 1,
    BLE_ADVERTISING: 2,
    BLE_AUDIO: 3,
    BTC: 4,
    PERIPHERAL_MODE: 5,
} as const;

const GATT_PROP = {
    BROADCAST: 0x01,
    READ: 0x02,
    WRITE_WITHOUT_RESPONSE: 0x04,
    WRITE: 0x08,
    NOTIFY: 0x10,
    INDICATE: 0x20,
    AUTH_SIGNED_WRITES: 0x40,
    EXTENDED: 0x80,
};

const PROP_BITS: Record<string, number> = {
    broadcast: GATT_PROP.BROADCAST,
    read: GATT_PROP.READ,
    writeWithoutResponse: GATT_PROP.WRITE_WITHOUT_RESPONSE,
    write: GATT_PROP.WRITE,
    notify: GATT_PROP.NOTIFY,
    indicate: GATT_PROP.INDICATE,
    authenticatedSignedWrites: GATT_PROP.AUTH_SIGNED_WRITES,
    extendedProps: GATT_PROP.EXTENDED,
};

export interface BtRuntimeHooks {
    mem: MemIO;
    alloc(size: number, align?: number): number;
    free(ptr: number): void;
    bridge(): ModuleBridge | null;
    invoke(fnPtr: number, ...args: number[]): number;
}

type Kind = "ctx" | "adapter" | "device" | "service" | "characteristic" | "socket";

interface MirrorEntry {
    objId: string;
    kind: Kind;
}

interface DeviceCallback {
    ctxPtr: number;
    cbPtr: number;
    arg: number;
}

function flagsToBits(flags: string[]): number {
    let bits = 0;
    for (const f of flags) bits |= PROP_BITS[f] ?? 0;
    return bits;
}

export function btImports(h: BtRuntimeHooks): {
    imports: Record<string, (...a: any[]) => unknown>;
    drain(events: BtEvent[]): void;
} {
    const mirror = new Map<number, MirrorEntry>();
    const byObjId = new Map<string, Set<number>>();
    const devCallbacks = new Map<number, DeviceCallback>();
    let nextCtx = 1;

    const track = (p: number, objId: string, kind: Kind): void => {
        mirror.set(p, { objId, kind });
        let set = byObjId.get(objId);
        if (!set) byObjId.set(objId, (set = new Set()));
        set.add(p);
    };

    const release = (p: number): void => {
        const e = mirror.get(p);
        if (!e) return;
        mirror.delete(p);
        devCallbacks.delete(p);
        const set = byObjId.get(e.objId);
        if (set) {
            set.delete(p);
            if (!set.size) byObjId.delete(e.objId);
        }
        h.free(p);
    };

    const objIdOf = (p: number): string | null => mirror.get(p)?.objId ?? null;

    const call = (
        op: string,
        args?: any,
        deadlineMs?: number
    ): RpcResult | null => h.bridge()?.call("bt", op, args, deadlineMs) ?? null;

    const rcOf = (r: RpcResult | null): number =>
        r ? r.rc : PAK_ERR.UNSUPPORTED;

    const jsonOf = <T>(r: RpcResult | null): T | null =>
        r && r.ok && r.data ? parseJson<T>(r.data) : null;

    const bytesOf = (r: RpcResult | null): Uint8Array | null =>
        r && r.ok ? (r.data ?? null) : null;

    const writeAdapter = (p: number, s: AdapterSnapshot): void =>
        PakBtAdapter.write(h.mem, p, {
            address: s.address,
            name: s.name,
            powered: s.powered ? 1 : 0,
        });

    const writeDevice = (p: number, s: DeviceSnapshot): void =>
        PakBtDevice.write(h.mem, p, {
            is_classic: s.isClassic ? 1 : 0,
            is_connected: s.isConnected ? 1 : 0,
            is_bonded: s.isBonded ? 1 : 0,
            name: s.name,
            mac_address: s.macAddress,
            btclass: s.btClass >>> 0,
        });

    const e: Record<string, (...a: any[]) => unknown> = {};

    e.pak_bt_get_context = (): number => {
        const p = h.alloc(4);
        track(p, `ctx:${nextCtx++}`, "ctx");
        return p;
    };

    e.pak_bt_unref_context = (ctx: number): number => {
        release(ctx);
        return 0;
    };

    e.pak_bt_is_enabled = (): number => {
        const r = call("isEnabled", {}, DEFAULT_DEADLINE_MS);
        const b = bytesOf(r);
        return b && b.length ? b[0] : 0;
    };

    e.pak_bt_is_supported = (_ctx: number, feat: number): number => {
        const r = call("isSupported", { feat }, DEFAULT_DEADLINE_MS);
        const b = bytesOf(r);
        return b && b.length ? b[0] : feat === BT_FEATURE.BLE ? 1 : 0;
    };

    e.pak_bt_get_n_adapters = (): number => {
        const r = call("adapters.count");
        const b = bytesOf(r);
        return b && b.length >= 4 ? new DataView(b.buffer, b.byteOffset).getInt32(0, true) : 0;
    };

    e.pak_bt_get_adapter = (_ctx: number, index: number): number => {
        const r = call("adapter.get", { index });
        const snap = jsonOf<AdapterSnapshot>(r);
        if (!snap) return 0;
        const p = h.alloc(PakBtAdapter.size, PakBtAdapter.align);
        writeAdapter(p, snap);
        track(p, snap.id ?? `adapter:${index}`, "adapter");
        return p;
    };

    e.pak_bt_unref_adapter = (_ctx: number, adapter: number): number => {
        release(adapter);
        return 0;
    };

    e.pak_bt_get_n_devices = (_ctx: number, _adapter: number, filter: number): number => {
        const r = call("devices.count", { filter });
        const b = bytesOf(r);
        return b && b.length >= 4 ? new DataView(b.buffer, b.byteOffset).getInt32(0, true) : 0;
    };

    e.pak_bt_get_device = (
        _ctx: number,
        _adapter: number,
        index: number,
        filter: number
    ): number => {
        const r = call("device.get", { index, filter });
        const snap = jsonOf<DeviceSnapshot>(r);
        if (!snap) return 0;
        const p = h.alloc(PakBtDevice.size, PakBtDevice.align);
        writeDevice(p, snap);
        track(p, snap.deviceId, "device");
        return p;
    };

    e.pak_bt_unref_device = (_ctx: number, dev: number): number => {
        release(dev);
        return 0;
    };

    e.pak_bt_device_update = (_ctx: number, dev: number): number => {
        const id = objIdOf(dev);
        if (!id) return PAK_ERR.UNDEFINED;
        const r = call("device.update", { deviceId: id });
        const snap = jsonOf<DeviceSnapshot>(r);
        if (!snap) return rcOf(r);
        writeDevice(dev, snap);
        return 0;
    };

    // The mailbox bridge waits for Web Bluetooth operations even when a module
    // requests PAK_NONBLOCK; the browser host has no asynchronous RPC path yet.
    e.pak_bt_device_connect = (_ctx: number, dev: number, _blocking: number): number => {
        const id = objIdOf(dev);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("device.connect", { deviceId: id }));
    };

    e.pak_bt_device_disconnect = (_ctx: number, dev: number): number => {
        const id = objIdOf(dev);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("device.disconnect", { deviceId: id }));
    };

    e.pak_bt_device_create_bond = (_ctx: number, dev: number, _blocking: number): number => {
        const id = objIdOf(dev);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("device.bond", { deviceId: id }));
    };

    e.pak_bt_get_manufacturer_data = (
        _ctx: number,
        dev: number,
        index: number,
        buf: number,
        max: number
    ): number => {
        const id = objIdOf(dev);
        if (!id) return PAK_ERR.UNDEFINED;
        const data = bytesOf(call("device.mfrData", { deviceId: id, index, max }));
        if (!data) return 0;
        const n = Math.min(data.length, max);
        if (n > 0) h.mem.setBytes(buf, data.subarray(0, n));
        return n;
    };

    e.pak_bt_get_gatt_service = (
        _ctx: number,
        dev: number,
        index: number
    ): number => {
        const id = objIdOf(dev);
        if (!id) return 0;
        const snap = jsonOf<ServiceSnapshot>(call("service.get", { deviceId: id, index }));
        if (!snap) return 0;
        const p = h.alloc(PakGattService.size, PakGattService.align);
        PakGattService.write(h.mem, p, { uuid: snap.uuid, handle: snap.handle });
        track(p, snap.serviceId, "service");
        return p;
    };

    e.pak_bt_unref_gatt_service = (_ctx: number, service: number): number => {
        release(service);
        return 0;
    };

    e.pak_bt_get_gatt_characteristic = (
        _ctx: number,
        service: number,
        index: number
    ): number => {
        const id = objIdOf(service);
        if (!id) return 0;
        const snap = jsonOf<CharacteristicSnapshot>(
            call("characteristic.get", { serviceId: id, index })
        );
        if (!snap) return 0;
        const p = h.alloc(
            PakGattCharacteristic.size,
            PakGattCharacteristic.align
        );
        PakGattCharacteristic.write(h.mem, p, {
            flags: flagsToBits(snap.flags),
            uuid: snap.uuid,
            handle: snap.handle,
            mtu: snap.mtu,
        });
        track(p, snap.characteristicId, "characteristic");
        return p;
    };

    e.pak_bt_unref_gatt_characteristic = (_ctx: number, chr: number): number => {
        release(chr);
        return 0;
    };

    e.pak_bt_read_characteristic = (
        _ctx: number,
        chr: number,
        blocking: number
    ): number => {
        const id = objIdOf(chr);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("characteristic.read", { characteristicId: id, blocking: !!blocking }));
    };

    e.pak_bt_write_characteristic = (
        _ctx: number,
        chr: number,
        data: number,
        length: number,
        blocking: number
    ): number => {
        const id = objIdOf(chr);
        if (!id) return PAK_ERR.UNDEFINED;
        const bytes = new Uint8Array(h.mem.bytes(data, length));
        return rcOf(
            call("characteristic.write", {
                characteristicId: id,
                data: bytes,
                blocking: !!blocking,
            })
        );
    };

    e.pak_bt_read_characteristic_cached_value = (
        _ctx: number,
        chr: number,
        buf: number,
        max: number
    ): number => {
        const id = objIdOf(chr);
        if (!id) return 0;
        const data = bytesOf(call("characteristic.cachedValue", { characteristicId: id, max }));
        if (!data) return 0;
        const n = Math.min(data.length, max);
        if (n > 0) h.mem.setBytes(buf, data.subarray(0, n));
        return n;
    };

    e.pak_bt_watch_characteristic = (
        _ctx: number,
        chr: number,
        ms: number
    ): number => {
        const id = objIdOf(chr);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("characteristic.watch", { characteristicId: id, ms }, ms + 2000));
    };

    e.pak_bt_set_watching_characteristic = (
        _ctx: number,
        chr: number,
        v: number
    ): number => {
        const id = objIdOf(chr);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("characteristic.setWatching", { characteristicId: id, v: !!v }));
    };

    e.pak_bt_set_cccd = (_ctx: number, chr: number, v: number): number => {
        const id = objIdOf(chr);
        if (!id) return PAK_ERR.UNDEFINED;
        return rcOf(call("characteristic.setCccd", { characteristicId: id, v: !!v }));
    };

    e.pak_bt_connect_to_service_channel = (
        _ctx: number,
        dev: number,
        uuidPtr: number,
        _flags: number // Web Serial does not expose RFCOMM security selection.
    ): number => {
        const id = objIdOf(dev);
        if (!id) return 0;
        const uuid = h.mem.cstring(uuidPtr);
        const r = call("socket.open", { deviceId: id, uuid }, 15_000);
        const snap = jsonOf<{ socketId: string }>(r);
        if (!snap) return 0;
        const p = h.alloc(4);
        track(p, snap.socketId, "socket");
        return p;
    };

    e.pak_bt_write = (sock: number, data: number, length: number): number => {
        const id = objIdOf(sock);
        if (!id) return PAK_ERR.UNDEFINED;
        const bytes = new Uint8Array(h.mem.bytes(data, length));
        const rc = rcOf(call("socket.write", { socketId: id, data: bytes }, 15_000));
        return rc === 0 ? length : rc;
    };

    e.pak_bt_read = (sock: number, buf: number, max: number): number => {
        const id = objIdOf(sock);
        if (!id) return PAK_ERR.UNDEFINED;
        const r = call(
            "socket.read",
            { socketId: id, max },
            DEFAULT_DEADLINE_MS + 2000
        );
        const data = bytesOf(r);
        if (!data || data.length === 0) {
            const rc = r && !r.ok ? r.rc : r?.rc ?? 0;
            return rc === 0 ? 0 : rc;
        }
        const n = Math.min(data.length, max);
        h.mem.setBytes(buf, data.subarray(0, n));
        return n;
    };

    e.pak_bt_close_socket = (sock: number): number => {
        const id = objIdOf(sock);
        if (id) void rcOf(call("socket.close", { socketId: id }));
        release(sock);
        return 0;
    };

    e.pak_bt_set_device_callback = (
        ctx: number,
        dev: number,
        cb: number,
        arg: number
    ): number => {
        if (!cb) {
            devCallbacks.delete(dev);
            return 0;
        }
        devCallbacks.set(dev, { ctxPtr: ctx, cbPtr: cb, arg });
        return 0;
    };

    const ptrsForObjId = (kind: Kind, objId?: string): number[] => {
        if (!objId) return [];
        return [...(byObjId.get(objId) ?? [])].filter(
            (p) => mirror.get(p)?.kind === kind
        );
    };

    function drain(events: BtEvent[]): void {
        for (const ev of events) {
            const devPtrs = ptrsForObjId("device", ev.deviceId);
            for (const p of devPtrs) {
                const cb = devCallbacks.get(p);
                if (!cb) continue;
                let chrPtr = 0;
                if (ev.characteristicId) {
                    chrPtr = ptrsForObjId("characteristic", ev.characteristicId)[0] ?? 0;
                }
                h.invoke(cb.cbPtr, cb.ctxPtr, ev.evType, p, chrPtr, cb.arg);
            }
        }
    }

    return { imports: e, drain };
}
