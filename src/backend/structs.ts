// wasm32 struct layouts and codecs mirroring libpak/include/*.h. Each struct
// is a plain TS class with explicit sequential read()/write() functions driven
// by the Reader/Writer cursors; cursor.align() marks exactly where clang would
// insert ABI padding. The `priv` pointer of PakBt*/PakGatt* structs is an
// opaque handle mirrored host-side, so codecs leave it untouched (skip(4)).
// Views are re-created per call because memory.grow() detaches the buffer.

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** Linear memory access helpers over a WebAssembly.Memory. */
export class MemIO {
    constructor(readonly memory: WebAssembly.Memory) {}

    u8(ptr: number): number {
        return new Uint8Array(this.memory.buffer)[ptr];
    }
    u16(ptr: number): number {
        return new DataView(this.memory.buffer).getUint16(ptr, true);
    }
    i32(ptr: number): number {
        return new DataView(this.memory.buffer).getInt32(ptr, true);
    }
    u32(ptr: number): number {
        return new DataView(this.memory.buffer).getUint32(ptr, true);
    }
    u64(ptr: number): bigint {
        return new DataView(this.memory.buffer).getBigUint64(ptr, true);
    }

    setU8(ptr: number, v: number): void {
        new Uint8Array(this.memory.buffer)[ptr] = v;
    }

    setU16(ptr: number, v: number): void {
        new DataView(this.memory.buffer).setUint16(ptr, v, true);
    }
    setU32(ptr: number, v: number): void {
        new DataView(this.memory.buffer).setUint32(ptr, v >>> 0, true);
    }
    setI64(ptr: number, v: bigint | number): void {
        new DataView(this.memory.buffer).setBigInt64(ptr, BigInt(v), true);
    }

    bytes(ptr: number, len: number): Uint8Array {
        return new Uint8Array(this.memory.buffer.slice(ptr, ptr + len));
    }
    setBytes(ptr: number, data: ArrayLike<number>): void {
        new Uint8Array(this.memory.buffer, ptr, data.length).set(
            data as ArrayLike<number> & Uint8Array
        );
    }

    cstring(ptr: number, maxLen = 4096): string {
        const mem = new Uint8Array(this.memory.buffer);
        let end = ptr;
        const limit = Math.min(ptr + maxLen, mem.length);
        while (end < limit && mem[end] !== 0) end++;
        return TEXT_DECODER.decode(mem.subarray(ptr, end));
    }
}

/** Sequential read cursor over wasm32 linear memory. */
class Reader {
    constructor(private mem: MemIO, public p: number) {}

    align(a: number): void {
        this.p = Math.ceil(this.p / a) * a;
    }
    skip(n: number): void {
        this.p += n;
    }
    i32(): number {
        const v = this.mem.i32(this.p);
        this.p += 4;
        return v;
    }
    u16(): number {
        const v = this.mem.u16(this.p);
        this.p += 2;
        return v;
    }
    u32(): number {
        const v = this.mem.u32(this.p);
        this.p += 4;
        return v;
    }
    u64(): bigint {
        const v = this.mem.u64(this.p);
        this.p += 8;
        return v;
    }
    /** NUL-terminated inline char[n]. */
    chars(n: number): string {
        const s = this.mem.cstring(this.p, n);
        this.p += n;
        return s;
    }
}

/** Sequential write cursor over wasm32 linear memory. */
class Writer {
    constructor(private mem: MemIO, public p: number) {}

    align(a: number): void {
        this.p = Math.ceil(this.p / a) * a;
    }
    skip(n: number): void {
        this.p += n;
    }
    setI32(v: number): void {
        this.mem.setU32(this.p, v);
        this.p += 4;
    }
    setU16(v: number): void {
        this.mem.setU16(this.p, v);
        this.p += 2;
    }
    setU32(v: number): void {
        this.mem.setU32(this.p, v);
        this.p += 4;
    }
    /** NUL-padded inline char[n]; input truncated at n-1 bytes. */
    setChars(s: string, n: number): void {
        const bytes = TEXT_ENCODER.encode(s);
        const buf = new Uint8Array(this.mem.memory.buffer, this.p, n);
        buf.fill(0);
        buf.set(bytes.subarray(0, n - 1));
        this.p += n;
    }
}

// ---------------------------------------------------------------------------
// Core structs (libpak/include/runtime.h)
// ---------------------------------------------------------------------------

/** struct PakModule — instance handle + callback function pointers. Size 88. */
export class PakModule {
    net!: number;
    bt!: number;
    rt!: number;
    priv!: number;
    init!: number;
    free!: number;
    on_try_connect_wifi!: number;
    on_try_connect_bluetooth!: number;
    on_try_connect_usb!: number;
    on_find_connection!: number;
    on_idle_tick!: number;
    on_disconnect!: number;
    on_switch_screen!: number;
    on_switch_storage_device!: number;
    on_request_file_contents!: number;
    on_request_file_thumbnail!: number;
    on_request_object_info!: number;
    on_request_liveview_frame!: number;
    on_receive_file_contents!: number;
    on_widget_updated!: number;
    on_run_test!: number;
    on_custom_command!: number;

    static readonly size = 88;
    static readonly align = 4;
    /** Offset of `struct PakBt *bt` — the runtime keeps one context alive
     * there for the session (NimBLE glue null-checks it before pak_bt_*). */
    static readonly btOffset = 4;

    static read(mem: MemIO, ptr: number): PakModule {
        const m = new PakModule();
        const r = new Reader(mem, ptr);
        m.net = r.u32();
        m.bt = r.u32();
        m.rt = r.u32();
        m.priv = r.u32();
        m.init = r.u32();
        m.free = r.u32();
        m.on_try_connect_wifi = r.u32();
        m.on_try_connect_bluetooth = r.u32();
        m.on_try_connect_usb = r.u32();
        m.on_find_connection = r.u32();
        m.on_idle_tick = r.u32();
        m.on_disconnect = r.u32();
        m.on_switch_screen = r.u32();
        m.on_switch_storage_device = r.u32();
        m.on_request_file_contents = r.u32();
        m.on_request_file_thumbnail = r.u32();
        m.on_request_object_info = r.u32();
        m.on_request_liveview_frame = r.u32();
        m.on_receive_file_contents = r.u32();
        m.on_widget_updated = r.u32();
        m.on_run_test = r.u32();
        m.on_custom_command = r.u32();
        return m;
    }
}

/** struct PakFileHandle { int index_in_view; const char *storage_name;
 *  const char *path; } — size 12. */
export class PakFileHandle {
    index_in_view!: number;
    storage_name!: number;
    path!: number;

    static readonly size = 12;
    static readonly align = 4;

    static read(mem: MemIO, ptr: number): PakFileHandle {
        const h = new PakFileHandle();
        const r = new Reader(mem, ptr);
        h.index_in_view = r.i32();
        h.storage_name = r.u32();
        h.path = r.u32();
        return h;
    }
}

/** struct PakFileMetadata { const char *filename; const char *mime_type;
 *  uint64_t file_size; int image_width; int image_height; int orientation;
 *  const char *created_date; }
 *  — size 32. */
export class PakFileMetadata {
    filename!: number;
    mime_type!: number;
    file_size!: bigint;
    image_width!: number;
    image_height!: number;
    orientation!: number;
    created_date!: number;

    static readonly size = 32;
    static readonly align = 8;

    static read(mem: MemIO, ptr: number): PakFileMetadata {
        const md = new PakFileMetadata();
        const r = new Reader(mem, ptr);
        md.filename = r.u32();
        md.mime_type = r.u32();
        r.align(8); // uint64_t
        md.file_size = r.u64();
        md.image_width = r.i32();
        md.image_height = r.i32();
        md.orientation = r.i32();
        md.created_date = r.u32();
        return md;
    }
}

import { WidgetGroup, WidgetType } from "./libpak.js";

export { WidgetGroup, WidgetType };

/** Plain-object shape emitted by decodeWidget() — the module widget format
 * the UI consumes (also shipped in worker "widget" event payloads). */
export interface DecodedWidget {
    name: string;
    title: string;
    group: WidgetGroup;
    disabled: boolean;
    type: WidgetType;
    value?: number | string;
    slider?: { v: number; min: number; max: number };
    options?: string[];
    graph?: { x_axis_name: string; y_axis_name: string; values: number[]; add_refresh_button: boolean };
    equalizer?: { bands: { name: string; value: number; min: number; max: number }[] };
}

/** struct PakWidget { const char *title; enum WidgetGroup group;
 *  int disabled; enum WidgetType type; union SettingUnion u; } — size 36,
 *  union base @16. The widget's name lives outside the struct since the
 *  libpak API change (pak_rt_set_widget / on_widget_updated take it as a
 *  separate argument). Decoded straight into a plain object for the UI. */
export function decodeWidget(
    mem: MemIO,
    wPtr: number,
    name: string
): DecodedWidget {
    const r = new Reader(mem, wPtr);
    const title = r.u32();
    const group = r.i32() as WidgetGroup;
    const disabled = r.i32();
    const type = r.i32() as WidgetType;
    const out: DecodedWidget = {
        name,
        title: title ? mem.cstring(title) : "",
        group,
        disabled: !!disabled,
        type,
    };
    // union SettingUnion sits right after `type`
    const u = new Reader(mem, wPtr + 16);
    switch (type as WidgetType) {
        case WidgetType.Boolean:
            out.value = u.i32();
            break;
        case WidgetType.Int:
            out.value = u.i32();
            break;
        case WidgetType.Slider:
            out.slider = { v: u.i32(), min: u.i32(), max: u.i32() };
            break;
        case WidgetType.String:
            out.value = mem.cstring(u.u32());
            break;
        case WidgetType.Dropdown: {
            const list = u.u32(); // const char **list
            const items: string[] = [];
            let p = list;
            while (p) {
                const s = mem.u32(p);
                if (!s) break;
                items.push(mem.cstring(s));
                p += 4;
            }
            out.options = items;
            out.value = u.i32(); // int index_value (-1 = nothing selected)
            break;
        }
        case WidgetType.Graph: {
            const refresh = !!mem.u8(u.p);
            u.skip(4); // _Bool and padding before the first pointer
            const xAxis = u.u32();
            const yAxis = u.u32();
            const n = Math.max(0, u.i32());
            const ptsPtr = u.u32(); // int *
            const points: number[] = [];
            if (ptsPtr) {
                const pr = new Reader(mem, ptsPtr);
                for (let i = 0; i < n && i < 4096; i++) points.push(pr.i32());
            }
            out.graph = {
                add_refresh_button: refresh,
                x_axis_name: xAxis ? mem.cstring(xAxis) : "",
                y_axis_name: yAxis ? mem.cstring(yAxis) : "",
                values: points,
            };
            break;
        }
        case WidgetType.Equalizer: {
            // struct PakEqualizer { struct PakBand { const char *name; int
            // value; int min; int max; } *bands; } — NULL terminated list.
            const bandsPtr = u.u32(); // struct PakBand *
            const bands: NonNullable<
                DecodedWidget["equalizer"]
            >["bands"] = [];
            if (bandsPtr) {
                const br = new Reader(mem, bandsPtr);
                for (let i = 0; i < 64; i++) {
                    const namePtr = br.u32();
                    if (!namePtr) break;
                    const value = br.i32();
                    const min = br.i32();
                    const max = br.i32();
                    bands.push({
                        name: mem.cstring(namePtr),
                        value,
                        min,
                        max,
                    });
                }
            }
            out.equalizer = { bands };
            break;
        }
    }
    return out;
}

/** Fill a 36-byte PakWidget describing a user setting change so the module's
 * on_widget_updated sees the same struct shape it registered with. The
 * widget's name rides as a separate callback argument (see
 * Module.setWidgetValue); for equalizers the host passes the complete new
 * band array. `allocStr` must allocate a NUL-terminated string in linear
 * memory and return its pointer; `alloc` reserves N bytes (both freed by
 * the caller after the callback returns). */
export function writeSettingWidget(
    mem: MemIO,
    ptr: number,
    v: {
        type: number;
        value: number | string;
        bands?: { name: string; value: number; min: number; max: number }[];
    },
    allocStr: (s: string) => number,
    alloc: (bytes: number) => number
): void {
    // zero first: the free-list hands back dirty scratch
    mem.setBytes(ptr, new Uint8Array(36));
    const w = new Writer(mem, ptr);
    w.setU32(0); // title
    w.setI32(WidgetGroup.Default);
    w.setI32(0); // disabled
    w.setI32(v.type);
    switch (v.type as WidgetType) {
        case WidgetType.Boolean:
        case WidgetType.Int:
        case WidgetType.Button:
            w.setI32(Number(v.value));
            break;
        case WidgetType.Slider:
            w.setI32(Number(v.value));
            w.skip(8); // min/max are not known to the host
            break;
        case WidgetType.String:
            w.setU32(allocStr(String(v.value)));
            break;
        case WidgetType.Dropdown:
            w.setU32(0); // list
            w.setI32(Number(v.value)); // index_value (-1 = nothing selected)
            break;
        case WidgetType.Equalizer: {
            // PakBand array: { const char *name; int value; int min; int max; }
            // NULL terminated — the trailing zeroed entry is explicit because
            // the free-list hands back dirty scratch.
            const bands = v.bands ?? [];
            const stride = 16;
            const arrPtr = bands.length ? alloc((bands.length + 1) * stride) : 0;
            bands.forEach((b, i) => {
                const bw = new Writer(mem, arrPtr + i * stride);
                bw.setU32(allocStr(b.name));
                bw.setI32(b.value);
                bw.setI32(b.min);
                bw.setI32(b.max);
            });
            if (arrPtr) {
                const tw = new Writer(mem, arrPtr + bands.length * stride);
                tw.setU32(0);
                tw.setI32(0);
                tw.setI32(0);
                tw.setI32(0);
            }
            w.setU32(arrPtr); // bands (NULL terminated)
            break;
        }
        default:
            break;
    }
}

/** struct PakStorageInfo { unsigned n_files_root; enum PakSortedBy sorted_by;
 *  enum PakStorageType type; uint64_t size_bytes; uint64_t used_bytes; } — size 32. */
export class PakStorageInfo {
    n_files_root!: number;
    sorted_by!: number;
    type!: number;
    size_bytes!: bigint;
    used_bytes!: bigint;

    static readonly size = 32;
    static readonly align = 8;

    static read(mem: MemIO, ptr: number): PakStorageInfo {
        const s = new PakStorageInfo();
        const r = new Reader(mem, ptr);
        s.n_files_root = r.u32();
        s.sorted_by = r.i32();
        s.type = r.i32();
        r.align(8); // uint64_t
        s.size_bytes = r.u64();
        s.used_bytes = r.u64();
        return s;
    }
}

/** struct PakSavedConnection { const char *unique_id; const char *name;
 *  const uint8_t *aux_data; unsigned int aux_data_length; } — size 16. */
export class PakSavedConnection {
    static readonly size = 16;
    static readonly align = 4;

    static write(
        mem: MemIO,
        ptr: number,
        v: { unique_id: number; name: number; aux_data: number; aux_data_length: number }
    ): void {
        const w = new Writer(mem, ptr);
        w.setU32(v.unique_id);
        w.setU32(v.name);
        w.setU32(v.aux_data);
        w.setU32(v.aux_data_length);
    }

    /** Pointers resolved through linear memory; aux copied out (or null). */
    static read(mem: MemIO, ptr: number): {
        uniqueId: string;
        name: string;
        aux: Uint8Array | null;
    } {
        const r = new Reader(mem, ptr);
        const uniqueIdPtr = r.u32();
        const namePtr = r.u32();
        const auxPtr = r.u32();
        const auxLen = r.u32();
        return {
            uniqueId: uniqueIdPtr ? mem.cstring(uniqueIdPtr) : "",
            name: namePtr ? mem.cstring(namePtr) : "",
            aux: auxPtr && auxLen ? mem.bytes(auxPtr, auxLen) : null,
        };
    }
}

// ---------------------------------------------------------------------------
// Bluetooth structs (libpak/include/bluetooth.h)
// ---------------------------------------------------------------------------

/** struct PakBtAdapter { priv; char address[64]; char name[64]; int powered; }
 *  — size 136. */
export class PakBtAdapter {
    static readonly size = 136;
    static readonly align = 4;

    static write(
        mem: MemIO,
        ptr: number,
        v: { address: string; name: string; powered: number }
    ): void {
        const w = new Writer(mem, ptr);
        w.skip(4); // priv
        w.setChars(v.address, 64);
        w.setChars(v.name, 64);
        w.setI32(v.powered);
    }
}

/** struct PakBtDevice { priv; _Bool flags[3]; char name[64];
 *  char mac_address[64]; uint32_t btclass; } — size 140. */
export class PakBtDevice {
    is_classic!: number;
    is_connected!: number;
    is_bonded!: number;
    name!: string;
    mac_address!: string;
    btclass!: number;

    static readonly size = 140;
    static readonly align = 4;

    static read(mem: MemIO, ptr: number): PakBtDevice {
        const d = new PakBtDevice();
        const r = new Reader(mem, ptr);
        r.skip(4); // priv
        d.is_classic = mem.u8(r.p++);
        d.is_connected = mem.u8(r.p++);
        d.is_bonded = mem.u8(r.p++);
        d.name = r.chars(64);
        d.mac_address = r.chars(64);
        r.align(4);
        d.btclass = r.u32();
        return d;
    }

    static write(
        mem: MemIO,
        ptr: number,
        v: {
            is_classic: number;
            is_connected: number;
            is_bonded: number;
            name: string;
            mac_address: string;
            btclass: number;
        }
    ): void {
        const w = new Writer(mem, ptr);
        w.skip(4); // priv
        mem.setU8(w.p++, v.is_classic ? 1 : 0);
        mem.setU8(w.p++, v.is_connected ? 1 : 0);
        mem.setU8(w.p++, v.is_bonded ? 1 : 0);
        w.setChars(v.name, 64);
        w.setChars(v.mac_address, 64);
        w.align(4);
        w.setU32(v.btclass);
    }
}

/** struct PakGattService { priv; char uuid[37]; uint16_t handle; } — size 44
 *  (handle lands at offset 42, unaligned by design). */
export class PakGattService {
    static readonly size = 44;
    static readonly align = 4;

    static write(mem: MemIO, ptr: number, v: { uuid: string; handle: number }): void {
        const w = new Writer(mem, ptr);
        w.skip(4); // priv
        w.setChars(v.uuid, 37);
        w.align(2); // uint16_t
        w.setU16(v.handle);
    }
}

/** struct PakGattCharacteristic { priv; int flags; char uuid[37];
 *  uint16_t handle; uint16_t mtu; } — size 52 (handle @46, mtu @48). */
export class PakGattCharacteristic {
    static readonly size = 52;
    static readonly align = 4;

    static write(
        mem: MemIO,
        ptr: number,
        v: { flags: number; uuid: string; handle: number; mtu: number }
    ): void {
        const w = new Writer(mem, ptr);
        w.skip(4); // priv
        w.setI32(v.flags);
        w.setChars(v.uuid, 37);
        w.align(2); // uint16_t
        w.setU16(v.handle);
        w.setU16(v.mtu);
    }
}

// ---------------------------------------------------------------------------
// Host-side snapshot types exchanged with the main thread
// ---------------------------------------------------------------------------

export interface AdapterSnapshot {
    id: string;
    address: string;
    name: string;
    powered: boolean;
}

export interface DeviceSnapshot {
    deviceId: string;
    isClassic: boolean;
    isConnected: boolean;
    isBonded: boolean;
    name: string;
    macAddress: string;
    btClass: number;
}

export interface ServiceSnapshot {
    serviceId: string;
    uuid: string;
    handle: number;
}

export interface CharacteristicSnapshot {
    characteristicId: string;
    uuid: string;
    handle: number;
    mtu: number;
    flags: string[];
}
