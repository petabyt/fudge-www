import { MemIO, StructType, cstring, i32, ptr, struct, u32, u64, union } from "./abi.js";
import type { PakWASM } from "./types.js";
import { Bt } from "./bluetooth.js";
import { USBDevice } from "./usb.js";

// ---------------------------------------------------------------------------
// C struct definitions (mirrors reference/libpak/include/runtime.h)
// ---------------------------------------------------------------------------

export const PakModuleLayout = struct({
  net: ptr,
  bt: ptr,
  rt: ptr,
  priv: ptr,
  init: ptr,
  free: ptr,
  on_try_connect_wifi: ptr,
  on_try_connect_bluetooth: ptr,
  on_try_connect_usb: ptr,
  on_find_connection: ptr,
  on_idle_tick: ptr,
  on_disconnect: ptr,
  on_switch_screen: ptr,
  on_request_file_contents: ptr,
  on_request_file_thumbnail: ptr,
  on_request_file_metadata: ptr,
  on_request_liveview_frame: ptr,
  on_setting_changed: ptr,
  on_run_test: ptr,
  on_custom_command: ptr,
});

const PakFileHandleLayout = struct({
  index_in_view: i32,
  storage_name: ptr,
  path: ptr,
});

const PakFileMetadataLayout = struct({
  filename: ptr,
  mime_type: ptr,
  file_size: u64,
  image_width: i32,
  image_height: i32,
  orientation: i32,
});

const PakWidgetLayout = struct({
  name: ptr,
  title: ptr,
  group: ptr,
  type: i32,
  u: union({
    boolv: struct({ v: i32 }),
    intv: struct({ v: i32 }),
    slider: struct({ v: i32, min: i32, max: i32 }),
    stringv: struct({ value: ptr }),
    dropdownv: struct({ list: ptr, index_value: i32 }),
    graphv: struct({ x_axis_name: ptr, y_axis_name: ptr, n_points: i32, points: ptr }),
  }),
});

const PakStorageInfoLayout = struct({
  n_files_total: u32,
  sorted_by: i32,
  size_bytes: u64,
  used_bytes: u64,
  is_live: i32,
});

// enum WidgetType
export enum WidgetType {
  Button = 0,
  Boolean,
  Int,
  Slider,
  String,
  Dropdown,
  Graph,
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export interface ModuleEvents {
  /** pak_debug_log / pak_global_log output */
  log: { source: "debug" | "global"; text: string };
  /** pak_rt_set_session_property / _int */
  property: { key: string; value: string };
  /** pak_rt_set_screen_supported */
  screen: { screen: number; supported: boolean };
  widget: ReturnType<typeof decodeWidget>;
  storage: { name: string } & Record<string, unknown>;
  tickInterval: { us: number };
  progress: { job: number; percent: number };
  fileMetadata: { index: number; storage: string; path: string } & Record<string, unknown>;
  fileChunk: { index: number; offset: number; total: number; bytes: Uint8Array; done: boolean };
  fileThumbnail: { index: number; bytes: Uint8Array };
  stdout: { fd: number; text: string };
}

type EventName = keyof ModuleEvents;

function decodeWidget(mem: MemIO, wPtr: number) {
  const w = PakWidgetLayout.read(mem, wPtr);
  const out: Record<string, unknown> = {
    name: mem.cstring(w.name as number),
    title: mem.cstring(w.title as number),
    group: w.group ? mem.cstring(w.group as number) : null,
    type: w.type,
  };
  const u = w.u as Record<string, unknown>;
  switch (w.type as WidgetType) {
    case WidgetType.Boolean:
      out.value = (u.boolv as { v: number }).v;
      break;
    case WidgetType.Int:
      out.value = (u.intv as { v: number }).v;
      break;
    case WidgetType.Slider:
      out.slider = u.slider;
      break;
    case WidgetType.String:
      out.value = mem.cstring((u.stringv as { value: number }).value);
      break;
    case WidgetType.Dropdown: {
      const dd = u.dropdownv as { list: number; index_value: number };
      const items: string[] = [];
      let p = dd.list;
      while (p) {
        const s = mem.u32(p);
        if (!s) break;
        items.push(mem.cstring(s));
        p += 4;
      }
      out.options = items;
      out.value = dd.index_value;
      break;
    }
    case WidgetType.Graph:
      out.graph = u.graphv;
      break;
  }
  return out;
}

/** Minimal printf formatter over raw wasm i32 args. */
function printfLite(mem: MemIO, fmtPtr: number, args: unknown[]): string {
  if (!fmtPtr) return "";
  const fmt = mem.cstring(fmtPtr);
  let ai = 0;
  return fmt.replace(
    /%[-+ #0]*\d*(?:hh|h|ll|l|z|j|t)?([diuxXcsSp%])/g,
    (_m, conv: string): string => {
      if (conv === "%") return "%";
      if (ai >= args.length) return _m; // arg not passed through the wasm ABI
      const a = args[ai++];
      switch (conv) {
        case "s":
          return typeof a === "number" ? mem.cstring(a >>> 0) : String(a);
        case "x":
          return (Number(a) >>> 0).toString(16);
        case "X":
          return (Number(a) >>> 0).toString(16).toUpperCase();
        case "u":
          return (Number(a) >>> 0).toString(10);
        case "c":
          return String.fromCharCode(Number(a) & 0xff);
        case "p":
          return "0x" + (Number(a) >>> 0).toString(16);
        default:
          return String(Number(a) | 0);
      }
    }
  );
}

export class WasmExitError extends Error {
  constructor(readonly code: number) {
    super(`proc_exit(${code})`);
  }
}

interface Exports {
  memory: WebAssembly.Memory;
  get_module: (modPtr: number) => number;
  [k: string]: any;
}

export interface ModuleOptions {
  /** Value returned by pak_rt_get_setup_option ("camera"|"slow"|"tethered"|...). */
  setupOption?: string;
  /** Raw stdout/stderr sink from wasi fd_write. */
  stdout?: (fd: number, text: string) => void;
}

// ---------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------

/**
 * Loads a libpak module .wasm blob and exposes its PakModule callbacks.
 * Environment-agnostic: works in Node and in the browser/worker.
 */
export class Module {
  readonly mem: MemIO;
  private exports!: Exports;
  private table!: WebAssembly.Table;
  private modPtr = 0;
  private fns: Record<string, number> = {};
  private listeners: { [E in EventName]?: ((p: ModuleEvents[E]) => void)[] } = {};
  private cancelledJobs = new Set<number>();
  private setupOptionPtr = 0;
  private bump = 0;
  private stdoutSink: (fd: number, text: string) => void;

  static async load(bytes: Uint8Array, opts: ModuleOptions = {}): Promise<Module> {
    const m = new Module(opts);
    await m.instantiate(bytes);
    return m;
  }

  private constructor(private opts: ModuleOptions) {
    this.mem = new MemIO(null as unknown as WebAssembly.Memory); // replaced in instantiate
    this.stdoutSink =
      opts.stdout ??
      ((fd, text) => {
        (fd === 2 ? console.error : console.log)(text);
        this.emit("stdout", { fd, text });
      });
  }

  // -- events -------------------------------------------------------------

  on<E extends EventName>(event: E, cb: (payload: ModuleEvents[E]) => void): () => void {
    (this.listeners[event] ??= []).push(cb as never);
    return () => {
      this.listeners[event] = (this.listeners[event] as ((p: never) => void)[]).filter(
        (f) => f !== cb
      ) as never;
    };
  }

  private emit<E extends EventName>(event: E, payload: ModuleEvents[E]): void {
    for (const cb of this.listeners[event] ?? []) cb(payload);
  }

  // -- setup --------------------------------------------------------------

  private async instantiate(bytes: Uint8Array): Promise<void> {
    // Host-side scratch lives in pages grown beyond the module's initial
    // memory. The module's own heap starts at __heap_base well below this;
    // collision only occurs if the module allocates ~100s of KB.
    const imports: Record<string, Record<string, (...a: any[]) => unknown>> = {
      env: {},
      wasi_snapshot_preview1: {},
    };

    const e = imports.env;
    e.pak_debug_log = (mod: number, fmt: number, ...rest: unknown[]) => {
      this.emit("log", { source: "debug", text: printfLite(this.mem, fmt, rest) });
    };
    e.pak_global_log = (fmt: number, ...rest: unknown[]) => {
      this.emit("log", { source: "global", text: printfLite(this.mem, fmt, rest) });
    };
    e.pak_rt_set_session_property = (mod: number, key: number, val: number) => {
      const k = this.mem.cstring(key);
      const v = this.mem.cstring(val);
      this.emit("property", { key: k, value: v });
      return 0;
    };
    e.pak_rt_set_session_property_int = (mod: number, key: number, val: number) => {
      this.emit("property", { key: this.mem.cstring(key), value: String(val | 0) });
      return 0;
    };
    e.pak_rt_get_setup_option = () => this.setupOptionPtr;
    e.pak_rt_set_screen_supported = (mod: number, screen: number, v: number) => {
      this.emit("screen", { screen, supported: !!v });
      return 0;
    };
    e.pak_rt_set_widget = (mod: number, widget: number) => {
      this.emit("widget", decodeWidget(this.mem, widget));
      return 0;
    };
    e.pak_rt_set_storage_info = (mod: number, name: number, info: number) => {
      const s = PakStorageInfoLayout.read(this.mem, info);
      this.emit("storage", {
        name: this.mem.cstring(name),
        n_files_total: s.n_files_total,
        sorted_by: s.sorted_by,
        size_bytes: Number(s.size_bytes),
        used_bytes: Number(s.used_bytes),
        is_live: s.is_live,
      });
      return 0;
    };
    e.pak_rt_set_tick_interval = (mod: number, us: number) => {
      this.emit("tickInterval", { us });
      return 0;
    };
    e.pak_rt_is_job_cancelled = (mod: number, job: number) =>
      this.cancelledJobs.has(job) ? 1 : 0;
    e.pak_rt_set_progress_bar = (mod: number, job: number, percent: number) => {
      this.emit("progress", { job, percent });
      return 0;
    };
    e.exif_start_raw = () => -1; // stub: thumbnails disabled for now
    e.pak_rt_add_file_metadata = (mod: number, file: number, meta: number) => {
      const h = PakFileHandleLayout.read(this.mem, file);
      const md = PakFileMetadataLayout.read(this.mem, meta);
      this.emit("fileMetadata", {
        index: h.index_in_view,
        storage: h.storage_name ? this.mem.cstring(h.storage_name) : "",
        path: h.path ? this.mem.cstring(h.path) : "",
        filename: md.filename ? this.mem.cstring(md.filename) : "",
        mime_type: md.mime_type ? this.mem.cstring(md.mime_type) : "",
        file_size: Number(md.file_size),
        image_width: md.image_width,
        image_height: md.image_height,
        orientation: md.orientation,
      });
      return 0;
    };
    e.pak_rt_add_file_contents = (
      mod: number,
      file: number,
      data: number,
      len: number,
      offset: bigint | number,
      total: bigint | number
    ) => {
      const h = PakFileHandleLayout.read(this.mem, file);
      const off = Number(offset);
      const tot = Number(BigInt(total));
      const chunk = new Uint8Array(this.mem.bytes(data, len));
      this.emit("fileChunk", {
        index: h.index_in_view,
        offset: off,
        total: tot,
        bytes: chunk,
        done: tot === 0 || off + len >= tot,
      });
      return 0;
    };
    e.pak_rt_add_file_thumbnail = (mod: number, file: number, data: number, len: number) => {
      const h = PakFileHandleLayout.read(this.mem, file);
      this.emit("fileThumbnail", { index: h.index_in_view, bytes: new Uint8Array(this.mem.bytes(data, len)) });
      return 0;
    };

    const w = imports.wasi_snapshot_preview1;
    // Host transport APIs without a web implementation yet; stubbed so
    // modules can instantiate. Pointer-style returns are NULL, I/O returns -1.
    const stubEnv = [
      "pak_bt_device_connect",
      "pak_bt_device_create_bond",
      "pak_bt_device_disconnect",
      "pak_bt_device_update",
      "pak_bt_connect_to_service_channel",
      "pak_bt_close_socket",
      "pak_bt_unref_device",
      "pak_rt_fatal_error",
    ];
    for (const n of stubEnv) if (!(n in e)) e[n] = () => 0;
    if (!("pak_bt_write" in e)) e.pak_bt_write = () => -1;
    if (!("pak_bt_read" in e)) e.pak_bt_read = () => -1;
    w.args_sizes_get = (argcPtr: number, bufSizePtr: number) => {
      this.mem.setU32(argcPtr, 0);
      this.mem.setU32(bufSizePtr, 0);
      return 0;
    };
    w.args_get = () => 0;
    w.sched_yield = () => 0;
    w.fd_fdstat_get = () => 0;
    w.fd_close = () => 0;
    w.fd_seek = (fd: number, offset: bigint, whence: number, newOffsetPtr: number) => {
      this.mem.setI64(newOffsetPtr, 0n);
      return 0;
    };
    w.fd_write = (fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) => {
      let total = 0;
      const parts: Uint8Array[] = [];
      for (let i = 0; i < iovsLen; i++) {
        const base = this.mem.u32(iovsPtr + i * 8);
        const len = this.mem.u32(iovsPtr + i * 8 + 4);
        parts.push(new Uint8Array(this.mem.bytes(base, len)));
        total += len;
      }
      this.mem.setU32(nwrittenPtr, total);
      const all = new Uint8Array(total);
      let o = 0;
      for (const p of parts) {
        all.set(p, o);
        o += p.length;
      }
      this.stdoutSink(fd, new TextDecoder().decode(all));
      return 0;
    };
    w.poll_oneoff = (inPtr: number, outPtr: number, nsubs: number, nreventsPtr: number) => {
      // subscription_t: userdata u64@0, tag u8@8, clock payload@16
      //   clock_t: id u32@0, timeout ns u64@8, precision u64@16, flags u16@24
      let nevents = 0;
      for (let i = 0; i < nsubs; i++) {
        const sub = inPtr + i * 48;
        const ev = outPtr + i * 24;
        const userdata = this.mem.u64(sub);
        const tag = this.mem.u8(sub + 8);
        if (tag === 0 /* clock */) {
          const clockId = this.mem.u32(sub + 16);
          const timeoutNs = this.mem.u64(sub + 24);
          if (clockId <= 1 /* realtime|monotonic */ && timeoutNs > 0n) {
            this.sleepMs(Number(timeoutNs / 1_000_000n));
          }
        }
        this.mem.setI64(ev, userdata);
        // event_t: userdata u64@0, error u16@8, type u8@10
        this.mem.setU32(ev + 8, (tag << 16) | 0);
        nevents++;
      }
      this.mem.setU32(nreventsPtr, nevents);
      return 0;
    };
    w.proc_exit = (code: number) => {
      throw new WasmExitError(code);
    };

    const compiled = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
    const inst = new WebAssembly.Instance(compiled, imports);
    this.exports = inst.exports as Exports;
    // Table export name varies ("table", "__indirect_function_table", ...);
    // locate it by kind.
    this.table = Object.values(inst.exports).find(
      (x): x is WebAssembly.Table => x instanceof WebAssembly.Table
    )!;
    if (!this.table) {
      throw new Error("module does not export a function table; relink with -Wl,--export-table");
    }
    (this.mem as { memory: WebAssembly.Memory }).memory = this.exports.memory;

    // Carve host scratch space past the module's initial memory.
    this.bump = this.exports.memory.buffer.byteLength;
    this.exports.memory.grow(1);

    if (this.opts.setupOption) {
      this.setupOptionPtr = this.allocString(this.opts.setupOption);
    }

    // Allocate and populate the PakModule instance the module writes into.
    this.modPtr = this.alloc(PakModuleLayout.size, PakModuleLayout.align);
    const rc = this.exports.get_module(this.modPtr);
    if (rc !== 0) throw new Error(`get_module() returned ${rc}`);

    const mod = PakModuleLayout.read(this.mem, this.modPtr);
    for (const [name, fnIdx] of Object.entries(mod)) {
      this.fns[name] = fnIdx;
    }
  }

  // -- host memory ----------------------------------------------------------

  private alloc(size: number, align = 16): number {
    const p = Math.ceil(this.bump / align) * align;
    const end = p + size;
    const cap = this.exports.memory.buffer.byteLength;
    if (end > cap) this.exports.memory.grow(Math.ceil((end - cap) / 65536));
    this.bump = end;
    return p;
  }

  private allocString(s: string): number {
    const bytes = new TextEncoder().encode(s + "\0");
    const p = this.alloc(bytes.length, 1);
    this.mem.setBytes(p, bytes);
    return p;
  }

  cancelJob(job: number): void {
    this.cancelledJobs.add(job);
  }

  // -- callbacks ---------------------------------------------------------

  private callFn(name: string, ...args: (number | bigint)[]): number {
    const idx = this.fns[name];
    if (!idx) return 0; // callback not implemented by this module
    const fn = this.table.get(idx) as (...a: unknown[]) => number;
    return fn(...args);
  }

  init(): number {
    return this.callFn("init", this.modPtr);
  }

  free(): number {
    return this.callFn("free", this.modPtr);
  }

  runTest(job = 0): number {
    return this.callFn("on_run_test", this.modPtr, job);
  }

  findConnection(job = 0): number {
    return this.callFn("on_find_connection", this.modPtr, job);
  }

  idleTick(usSinceLastTick: number, ): number {
    return this.callFn("on_idle_tick", this.modPtr, usSinceLastTick >>> 0);
  }

  disconnect(): number {
    return this.callFn("on_disconnect", this.modPtr);
  }

  sleepMs(ms: number): void {
    if (ms <= 0) return;
    // Atomics.wait requires a SharedArrayBuffer (crossOriginIsolated pages).
    // Fall back to a busy-wait inside the worker when unavailable (e.g. GH Pages).
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
    } catch {
      const end = Date.now() + ms;
      while (Date.now() < end) {}
    }
  }
}

// ---------------------------------------------------------------------------
// Placeholder JS API surface (kept from earlier scaffold)
// ---------------------------------------------------------------------------

export class Runtime {
  private wasm: PakWASM | null = null;
  private bt: Bt | null = null;
  private usb: USBDevice | null = null;

  async init(): Promise<void> {
    this.wasm = {
      init: async () => {},
      scan: async () => [],
      connect: async () => {
        // @ts-ignore - Bt class from bluetooth module
        if (!this.bt) this.bt = new Bt();
        // @ts-ignore - getDefaultAdapter returns BluetoothAdapter
        return this.bt.getDefaultAdapter();
      },
      disconnect: async () => {},
    };
  }

  // @ts-ignore - BluetoothAdapter type from browser globals
  async btConnect(address: string): Promise<BluetoothAdapter> {
    if (!this.bt) this.bt = new Bt();
    return this.bt.getDefaultAdapter();
  }

  async usbConnect(vendorId: number, productId: number): Promise<USBDevice> {
    if (!this.usb) this.usb = await USBDevice.request();
    return this.usb;
  }

  async classicConnect(vendorId: number, productId: number): Promise<void> {
    // Classic BT via native/HCI - placeholder
  }
}
