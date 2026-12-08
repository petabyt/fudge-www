import {
    MemIO,
    PakBtDevice,
    PakFileHandle,
    PakFileMetadata,
    PakModule,
    PakSavedConnection,
    PakStorageInfo,
    decodeWidget,
    writeSettingWidget,
} from "./structs.js";
import { btImports } from "./bluetooth.js";
import { usbImports, type UsbImports } from "./usb.js";
import { PAK_ERR, type BtEvent, type ModuleBridge } from "./moduleBridge.js";

/** Count printf conversions so varargs are read without touching stack junk. */
function countConversions(fmt: string): number {
    return (
        fmt.match(/%[-+ #0]*\d*(?:hh|h|ll|l|z|j|t)?([diuxXcsSp%])/g)?.filter((m) => m !== "%%")
            .length ?? 0
    );
}

/** Minimal printf formatter; varargs are read from linear memory by the caller. */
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
    /** Value returned by pak_rt_get_client_name (e.g. "Brave (Chromium 152,
     * Linux x86_64)"). Defaults to a generic name. */
    clientName?: string;
    /** Host-call bridge (main thread agent or local backend). Absent => bt/usb calls degrade. */
    bridge?: ModuleBridge | null;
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
    private clientNamePtr = 0;
    private heapEnd = 0;
    private freeList: { ptr: number; size: number }[] = [];
    private allocSize = new Map<number, number>();
    private btDrain: ((events: BtEvent[]) => void) | null = null;
    private btEnv: Record<string, (...a: any[]) => unknown> | null = null;
    private usb: UsbImports | null = null;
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
        // clang >= 17 lowers wasm32 variadic calls to (fmt, pointerToArgsInMemory);
        // each vararg is a sequential i32 in the caller's stack frame.
        const varargs = (argsPtr: number, want: number): unknown[] => {
            if (!argsPtr || want <= 0) return [];
            const out: number[] = [];
            try {
                for (let i = 0; i < Math.min(want, 16); i++) {
                    out.push(this.mem.u32(argsPtr + i * 4));
                }
            } catch {
                /* partial read on truncated frame */
            }
            return out;
        };
        const vlog = (fmtPtr: number, argsPtr: number): string => {
            const fmt = this.mem.cstring(fmtPtr);
            return printfLite(this.mem, fmtPtr, varargs(argsPtr, countConversions(fmt)));
        };
        e.pak_debug_log = (mod: number, fmt: number, argsPtr: number) => {
            this.emit("log", { source: "debug", text: vlog(fmt, argsPtr) });
        };
        e.pak_verbose_log = (mod: number, fmt: number, argsPtr: number) => {
            this.emit("log", { source: "debug", text: vlog(fmt, argsPtr) });
        };
        e.pak_global_log = (fmt: number, argsPtr: number) => {
            this.emit("log", { source: "global", text: vlog(fmt, argsPtr) });
        };
        e.pak_error_log = (fmt: number, argsPtr: number) => {
            this.emit("log", { source: "global", text: vlog(fmt, argsPtr) });
        };
        e.pak_error = e.pak_error_log; // older modules
        // The worker executes module calls serially regardless of policy.
        e.pak_rt_set_thread_policy = (): number => 0;
        e.pak_rt_set_session_property = (mod: number, key: number, val: number) => {
            const k = this.mem.cstring(key);
            // NULL value unsets the property
            this.emit("property", { key: k, value: val ? this.mem.cstring(val) : null });
            return 0;
        };
        e.pak_rt_set_session_property_int = (mod: number, key: number, val: number) => {
            this.emit("property", { key: this.mem.cstring(key), value: String(val | 0) });
            return 0;
        };
        e.pak_rt_get_setup_option = () => this.setupOptionPtr;
        e.pak_rt_get_client_name = (): number => {
            if (!this.clientNamePtr) {
                this.clientNamePtr = this.allocString(
                    this.opts.clientName ?? "fudge web client"
                );
            }
            return this.clientNamePtr;
        };
        e.pak_rt_save_session_signature = (mod: number, info: number): number => {
            if (!info) return PAK_ERR.NON_FATAL;
            const { uniqueId, name, aux } = PakSavedConnection.read(this.mem, info);
            this.emit("saveDevice", { uniqueId, name, aux });
            return 0;
        };
        // No download progress UI (gallery lives in the Android app): no-op.
        e.pak_rt_set_download_stats = (
            _mod: number,
            _job: number,
            _time: number,
            _nBytes: number
        ): number => 0;
        // WiFi is bridge/Android territory; the web runtime never has an AP
        // connection, so the wifi host-calls degrade to UNSUPPORTED.
        e.pak_wifi_unref_adapter = (): number => 0;
        e.pak_wifi_bind_socket_to_adapter = (): number => PAK_ERR.UNSUPPORTED;
        e.pak_rt_add_wifi_connection = (): number => PAK_ERR.UNSUPPORTED;
        // Instructions are visible in the existing module console; this host
        // does not yet offer the upstream popup UI.
        e.pak_rt_add_user_instruction = (_mod: number, message: number): number => {
            this.emit("log", { source: "debug", text: this.mem.cstring(message) });
            return 0;
        };
        e.pak_get_timestamp = (ptr: number): number => {
            const now = new Date();
            const fields = [now.getFullYear(), now.getMonth() + 1, now.getDate(),
                now.getHours(), now.getMinutes(), now.getSeconds(),
                Math.floor(now.getMilliseconds() / 10)];
            fields.forEach((value, i) => this.mem.setU32(ptr + i * 4, value));
            return 0;
        };
        e.pak_get_location = (): number => PAK_ERR.UNSUPPORTED;
        e.pak_rt_set_screen_supported = (mod: number, screen: number, v: number) => {
            this.emit("screen", { screen, supported: !!v });
            return 0;
        };
        e.pak_rt_set_widget = (mod: number, name: number, widget: number) => {
            const n = this.mem.cstring(name);
            if (!widget) {
                // NULL widget deletes the registered widget
                this.emit("widget", { name: n, deleted: true });
                return 0;
            }
            this.emit("widget", decodeWidget(this.mem, widget, n));
            return 0;
        };
        e.pak_rt_set_storage_info = (mod: number, name: number, info: number) => {
            const s = PakStorageInfo.read(this.mem, info);
            this.emit("storage", {
                name: this.mem.cstring(name),
                n_files_root: s.n_files_root,
                sorted_by: s.sorted_by,
                type: s.type,
                size_bytes: Number(s.size_bytes),
                used_bytes: Number(s.used_bytes),
            });
            return 0;
        };
        e.pak_rt_add_folder_info = (
            _mod: number,
            file: number,
            nItems: number,
            sortedBy: number
        ) => {
            const h = PakFileHandle.read(this.mem, file);
            this.emit("folder", {
                index: h.index_in_view,
                storage: h.storage_name ? this.mem.cstring(h.storage_name) : "",
                path: h.path ? this.mem.cstring(h.path) : "",
                n_items: nItems,
                sorted_by: sortedBy,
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
            const h = PakFileHandle.read(this.mem, file);
            // NULL metadata reports the file as invalid/unknown
            const md = meta ? PakFileMetadata.read(this.mem, meta) : null;
            this.emit("fileMetadata", {
                index: h.index_in_view,
                storage: h.storage_name ? this.mem.cstring(h.storage_name) : "",
                path: h.path ? this.mem.cstring(h.path) : "",
                filename: md?.filename ? this.mem.cstring(md.filename) : "",
                mime_type: md?.mime_type ? this.mem.cstring(md.mime_type) : "",
                file_size: md ? Number(md.file_size) : 0,
                image_width: md?.image_width ?? 0,
                image_height: md?.image_height ?? 0,
                orientation: md?.orientation ?? 0,
                created_date: md?.created_date ? this.mem.cstring(md.created_date) : "",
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
            const h = PakFileHandle.read(this.mem, file);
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
            const h = PakFileHandle.read(this.mem, file);
            // NULL data reports the thumbnail as invalid/unknown
            this.emit("fileThumbnail", {
                index: h.index_in_view,
                bytes: data ? new Uint8Array(this.mem.bytes(data, len)) : null,
            });
            return 0;
        };
        e.pak_rt_fatal_error = (mod: number, fmt: number, argsPtr: number) => {
            this.emit("log", { source: "global", text: `fatal: ${vlog(fmt, argsPtr)}` });
            return 0;
        };
        // Temporary libusb_* stubs so modules with the USB transport
        // (ptp2) still instantiate; the real wasm libusb layer will replace
        // them. All transfers/devices error out without a host radio.
        const usb = usbImports({
            mem: this.mem,
            alloc: (size, align) => this.alloc(size, align),
            free: (p) => this.free(p),
            bridge: () => this.opts.bridge ?? null,
            log: (text) => this.emit("log", { source: "debug", text }),
        });
        Object.assign(e, usb.imports);
        this.usb = usb;

        const bt = btImports({
            mem: this.mem,
            alloc: (size, align) => this.alloc(size, align),
            free: (p) => this.free(p),
            bridge: () => this.opts.bridge ?? null,
            invoke: (fnPtr, ...args) => this.invokePointer(fnPtr, ...args),
        });
        Object.assign(e, bt.imports);
        this.btDrain = bt.drain;
        this.btEnv = bt.imports as Record<string, (...a: any[]) => unknown>;

        const w = imports.wasi_snapshot_preview1;
        w.args_sizes_get = (argcPtr: number, bufSizePtr: number) => {
            this.mem.setU32(argcPtr, 0);
            this.mem.setU32(bufSizePtr, 0);
            return 0;
        };
        w.args_get = () => 0;
        w.environ_sizes_get = (countPtr: number, bufSizePtr: number) => {
            this.mem.setU32(countPtr, 0);
            this.mem.setU32(bufSizePtr, 0);
            return 0;
        };
        w.environ_get = () => 0;
        w.clock_time_get = (_id: number, _precision: bigint, timePtr: number) => {
            this.mem.setI64(timePtr, BigInt(Date.now()) * 1_000_000n);
            return 0;
        };
        w.clock_res_get = (_id: number, resPtr: number) => {
            this.mem.setI64(resPtr, 1_000_000n);
            return 0;
        };
        w.random_get = (buf: number, len: number) => {
            this.mem.setBytes(buf, new Uint8Array(len));
            return 0;
        };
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

        // Socket shims: modules built against toolchain/shim_sockets.h import
        // the POSIX socket wrappers as env.* functions, and wasi-libc's
        // socket extension surfaces as sock_*. No sockets exist in this
        // runtime (networking is bridge-based), so every call fails cleanly:
        // env wrappers return -1 (POSIX failure), sock_*/fd_read return
        // errno 58 (__WASI_ERRNO_NOSYS). fd_prestat_* return 8 (BADF) to
        // terminate libc's preopen scan; fd_fdstat_set_flags is a benign
        // success (libc calls it opportunistically).
        e.socket = () => -1;
        e.setsockopt = () => -1;
        e.bind = () => -1;
        e.listen = () => -1;
        e.connect = () => -1;
        e.getsockname = () => -1;
        e.recvfrom = () => -1;
        e.sendto = () => -1;
        w.sock_accept = () => 58;
        w.sock_recv = () => 58;
        w.sock_send = () => 58;
        w.fd_read = () => 58;
        w.fd_fdstat_set_flags = () => 0;
        w.fd_prestat_get = () => 8;
        w.fd_prestat_dir_name = () => 8;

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
        this.heapEnd = this.exports.memory.buffer.byteLength;
        this.exports.memory.grow(1);

        if (this.opts.setupOption) {
            this.setupOptionPtr = this.allocString(this.opts.setupOption);
        }

        // Allocate and populate the PakModule instance the module writes into.
        this.modPtr = this.alloc(PakModule.size, PakModule.align);
        const rc = this.exports.get_module(this.modPtr);
        if (rc !== 0) throw new Error(`get_module() returned ${rc}`);

        // mod->bt: the NimBLE glue null-checks it before every pak_bt_* call,
        // so keep one bt context alive for the whole session.
        const btCtx = this.btEnv?.pak_bt_get_context() as number | undefined;
        if (btCtx) this.mem.setU32(this.modPtr + PakModule.btOffset, btCtx);

        const mod = PakModule.read(this.mem, this.modPtr);
        for (const [name, fnIdx] of Object.entries(mod)) {
            this.fns[name] = fnIdx;
        }
    }

    // -- host memory ----------------------------------------------------------

    alloc(size: number, align = 16): number {
        if (align < 1) align = 1;
        for (let i = 0; i < this.freeList.length; i++) {
            const blk = this.freeList[i];
            const start = Math.ceil(blk.ptr / align) * align;
            if (start >= blk.ptr && start + size <= blk.ptr + blk.size) {
                this.freeList.splice(i, 1);
                const back = { ptr: start + size, size: blk.ptr + blk.size - (start + size) };
                const front = { ptr: blk.ptr, size: start - blk.ptr };
                if (back.size > 0) this.reinsertFree(back);
                if (front.size > 0) this.reinsertFree(front);
                this.allocSize.set(start, size);
                return start;
            }
        }
        const p = Math.ceil(this.heapEnd / align) * align;
        const end = p + size;
        const cap = this.exports.memory.buffer.byteLength;
        if (end > cap) this.exports.memory.grow(Math.ceil((end - cap) / 65536));
        this.heapEnd = end;
        this.allocSize.set(p, size);
        return p;
    }

    free(ptr: number): void {
        const size = this.allocSize.get(ptr);
        if (size === undefined) return;
        this.allocSize.delete(ptr);
        this.reinsertFree({ ptr, size });
    }

    private reinsertFree(blk: { ptr: number; size: number }): void {
        const list = this.freeList;
        let i = 0;
        while (i < list.length && list[i].ptr < blk.ptr) i++;
        list.splice(i, 0, blk);
        if (i > 0 && list[i - 1].ptr + list[i - 1].size === blk.ptr) {
            list[i - 1].size += blk.size;
            list.splice(i, 1);
            i--;
        }
        const cur = list[i];
        const next = list[i + 1];
        if (next && cur.ptr + cur.size === next.ptr) {
            cur.size += next.size;
            list.splice(i + 1, 1);
        }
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

    private invokePointer(fnPtr: number, ...args: number[]): number {
        if (!fnPtr) return 0;
        const fn = this.table.get(fnPtr) as ((...a: number[]) => number) | null;
        if (!fn) return 0;
        return fn(...args);
    }

    /** Deliver queued host->module bluetooth callbacks at a safe point. */
    drainBt(events: BtEvent[]): void {
        if (events.length && this.btDrain) this.btDrain(events);
    }

    /**
     * Host-side connect orchestration: enumerates granted devices and hands the
     * first candidate to on_try_connect_bluetooth. Ownership of the accepted
     * PakBtDevice transfers to the module (it unrefs on disconnect).
     */
    tryConnectBluetooth(
        job = 1,
        filter = 0,
        saved?: { uniqueId: string; name?: string; aux?: Uint8Array | null }
    ): number {
        const bt = this.btEnv;
        if (!bt) return PAK_ERR.UNSUPPORTED;
        // A module without on_try_connect_bluetooth cannot handle any
        // connection attempt: return NO_CONNECTION so the host falls back to
        // on_find_connection (callFn maps NULL handlers to 0, which would
        // otherwise fake a successful connect).
        if (!this.hasCallback("on_try_connect_bluetooth")) {
            return PAK_ERR.NO_CONNECTION;
        }
        const ctx = bt.pak_bt_get_context() as number;
        if (!ctx) return PAK_ERR.UNDEFINED;
        try {
            const nAdapters = bt.pak_bt_get_n_adapters(ctx) as number;
            if (nAdapters <= 0) return PAK_ERR.NO_CONNECTION;
            const adapter = bt.pak_bt_get_adapter(ctx, 0) as number;
            if (!adapter) return PAK_ERR.NO_CONNECTION;
            try {
                const n = bt.pak_bt_get_n_devices(ctx, adapter, filter) as number;
                for (let i = 0; i < n; i++) {
                    const dev = bt.pak_bt_get_device(ctx, adapter, i, filter) as number;
                    if (!dev) continue;
                    const savedPtr = this.buildSavedConnection(dev, saved);
                    const rc = this.callFn(
                        "on_try_connect_bluetooth",
                        this.modPtr,
                        dev,
                        savedPtr,
                        job
                    );
                    this.free(savedPtr);
                    if (rc === 0) return 0;
                    bt.pak_bt_unref_device(ctx, dev);
                }
                return PAK_ERR.NO_CONNECTION;
            } finally {
                bt.pak_bt_unref_adapter(ctx, adapter);
            }
        } finally {
            bt.pak_bt_unref_context(ctx);
        }
    }

    private buildSavedConnection(
        devPtr: number,
        saved?: { uniqueId: string; name?: string; aux?: Uint8Array | null }
    ): number {
        // No saved record = fresh connection: the module must see a NULL
        // `saved` pointer (a non-NULL struct would claim the device has a
        // stored record; aux_data alone distinguishes keyless saves).
        if (!saved) return 0;
        const dev = PakBtDevice.read(this.mem, devPtr);
        const uniqueId = this.allocString(saved.uniqueId || dev.mac_address || "unknown");
        const name = this.allocString(saved.name || dev.name || "device");
        const aux = saved.aux;
        const auxPtr = aux?.length ? this.alloc(aux.length, 1) : 0;
        if (aux?.length) this.mem.setBytes(auxPtr, aux);
        const p = this.alloc(PakSavedConnection.size, PakSavedConnection.align);
        PakSavedConnection.write(this.mem, p, {
            unique_id: uniqueId,
            name,
            aux_data: auxPtr,
            aux_data_length: aux?.length ?? 0,
        });
        return p;
    }

    init(): number {
        return this.callFn("init", this.modPtr);
    }

    free_module(): number {
        return this.callFn("free", this.modPtr);
    }

    /** Whether the module filled in a named PakModule callback (callFn
     * returns 0 for NULL handlers, so this is the only way to tell
     * "unimplemented" from "returned 0"). */
    hasCallback(name: string): boolean {
        return !!this.fns[name];
    }

    runTest(job = 0): number {
        return this.callFn("on_run_test", this.modPtr, job);
    }

    /** USB transport: the main thread granted a device (UsbHost), the
     * worker mirrors it as a libusb_device*. Same NO_CONNECTION contract
     * as tryConnectBluetooth so findConnection stays the fallback. */
    tryConnectUsb(
        job = 1,
        saved?: { uniqueId: string; name?: string; aux?: Uint8Array | null }
    ): number {
        if (!this.hasCallback("on_try_connect_usb")) return PAK_ERR.NO_CONNECTION;
        if (!this.usb) return PAK_ERR.UNSUPPORTED;
        const dev = this.usb.grantedDev();
        if (!dev) return PAK_ERR.NO_CONNECTION;
        const savedPtr = saved ? this.buildSavedPtr(saved) : 0;
        try {
            return this.callFn("on_try_connect_usb", this.modPtr, dev, savedPtr, job);
        } finally {
            if (savedPtr) this.free(savedPtr);
        }
    }

    /** PakSavedConnection from plain strings (USB has no device struct to
     * read identities from; the grant snapshot already carried them). */
    private buildSavedPtr(saved: {
        uniqueId: string;
        name?: string;
        aux?: Uint8Array | null;
    }): number {
        const uniqueId = this.allocString(saved.uniqueId || "unknown");
        const name = this.allocString(saved.name || "device");
        const aux = saved.aux;
        const auxPtr = aux?.length ? this.alloc(aux.length, 1) : 0;
        if (aux?.length) this.mem.setBytes(auxPtr, aux);
        const p = this.alloc(PakSavedConnection.size, PakSavedConnection.align);
        PakSavedConnection.write(this.mem, p, {
            unique_id: uniqueId,
            name,
            aux_data: auxPtr,
            aux_data_length: aux?.length ?? 0,
        });
        return p;
    }

    findConnection(job = 0): number {
        if (!this.fns["on_find_connection"]) return PAK_ERR.UNIMPLEMENTED;
        return this.callFn("on_find_connection", this.modPtr, job);
    }

    idleTick(usSinceLastTick: number): number {
        return this.callFn("on_idle_tick", this.modPtr, usSinceLastTick >>> 0);
    }

    disconnect(): number {
        return this.callFn("on_disconnect", this.modPtr);
    }

    /** Ask the module to transition screens (enum PakScreen). */
    switchScreen(oldScreen = 0, newScreen = 0, job = 0): number {
        return this.callFn("on_switch_screen", this.modPtr, oldScreen, newScreen, job);
    }

    /**
     * Invoke on_custom_command with an argument vector (NULL-terminated char*
     * array in scratch memory, freed after the callback returns). Output
     * arrives via the usual log events.
     */
    customCommand(argv: string[], job = 0): number {
        const strs: number[] = [];
        const allocStr = (s: string): number => {
            const p = this.allocString(s);
            strs.push(p);
            return p;
        };
        const vec = this.alloc((argv.length + 1) * 4, 4);
        argv.forEach((arg, i) => this.mem.setU32(vec + i * 4, allocStr(arg)));
        this.mem.setU32(vec + argv.length * 4, 0); // NULL terminator
        try {
            return this.callFn("on_custom_command", this.modPtr, job, argv.length, vec);
        } finally {
            this.free(vec);
            for (const s of strs) this.free(s);
        }
    }

    /**
     * Materializes a PakWidget for a user edit in scratch memory and invokes
     * on_widget_updated. Scratch (including string payloads) is freed after
     * the callback returns.
     */
    setWidgetValue(
        v: {
            name: string;
            type: number;
            value: number | string;
            bands?: { name: string; value: number; min: number; max: number }[];
        },
        job = 0
    ): number {
        const strs: number[] = [];
        const allocStr = (s: string): number => {
            const p = this.allocString(s);
            strs.push(p);
            return p;
        };
        const blocks: number[] = [];
        const alloc = (bytes: number): number => {
            const p = this.alloc(bytes, 4);
            blocks.push(p);
            return p;
        };
        const p = this.alloc(36, 4); // sizeof(PakWidget)
        writeSettingWidget(this.mem, p, v, allocStr, alloc);
        const namePtr = allocStr(v.name);
        try {
            // on_widget_updated(mod, job, name, setting)
            return this.callFn("on_widget_updated", this.modPtr, job, namePtr, p);
        } finally {
            this.free(p);
            for (const b of blocks) this.free(b);
            for (const s of strs) this.free(s);
        }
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
// Events
// ---------------------------------------------------------------------------

/** enum PakScreen (libpak/include/runtime.h) — re-exported for convenience. */
export { PakScreen } from "./libpak.js";

export interface ModuleEvents {
    /** pak_debug_log / pak_global_log output */
    log: { source: "debug" | "global"; text: string };
    /** pak_rt_set_session_property / _int; value null = property unset */
    property: { key: string; value: string | null };
    /** pak_rt_set_screen_supported */
    screen: { screen: number; supported: boolean };
    /** pak_rt_set_widget; deleted=true means the widget was removed */
    widget: ReturnType<typeof decodeWidget> | { name: string; deleted: true };
    storage: { name: string } & Record<string, unknown>;
    /** pak_rt_add_folder_info: folder declared with its item count */
    folder: { index: number; storage: string; path: string; n_items: number; sorted_by: number };
    tickInterval: { us: number };
    progress: { job: number; percent: number };
    fileMetadata: { index: number; storage: string; path: string } & Record<string, unknown>;
    fileChunk: { index: number; offset: number; total: number; bytes: Uint8Array; done: boolean };
    fileThumbnail: { index: number; bytes: Uint8Array | null };
    /** pak_rt_save_session_signature: persist this device for quick reconnect. */
    saveDevice: { uniqueId: string; name: string; aux: Uint8Array | null };
    stdout: { fd: number; text: string };
}

type EventName = keyof ModuleEvents;
