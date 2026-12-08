# Portable C core — exploration notes

## Direction and scope

- Explore a portable C runtime layer in repository-root `backend/`, initially
  built on top of libpak rather than requiring changes to libpak. Once stable,
  it could serve web, Android, desktop and CLI; runtime functionality may later
  be merged into libpak. This is a direction to validate, not a completed design.
- Preserve the C module ABI and existing signed module blobs. Keep the current
  TypeScript web backend as a reference and fallback until compatibility and
  performance are demonstrated.
- C is the leading choice because it fits the existing libpak APIs and makes
  eventual integration easier. C++ and Rust were considered, but their added
  integration cost was not justified for this first layer.
- The portable core should eventually own manifest parsing and normalization
  so platforms interpret targets, transports and options consistently. The
  build-time `/supported` page still needs manifest data without a browser
  worker: retain the TS reader initially, with shared fixtures and parity tests,
  or investigate calling the portable parser from the build. Audit shipped
  manifests and existing normalization before finalizing the parser API.
- Keep platform services behind adapters. On the web, the UI and browser radio
  hosts remain TypeScript; worker/UI commands and events should be structured
  and versioned, rather than parsed from the PoC's diagnostic text lines. The
  existing synchronous SAB mailbox remains relevant for radio calls.

## Web module hosting

The preferred direction is the browser's native WASM engine for device modules,
with a JS facade between those modules and the C core compiled to WASM. Native
platforms can continue to use WAMR. The facade may expose a smaller custom
module-host interface rather than reproduce the entire WAMR API; compare both
before choosing. The aim is shared runtime behavior, not necessarily identical
engine adapters on every platform.

The path for a button press can be UI JS → worker JS → core WASM → JS facade →
module WASM, with re-entrant calls back through the facade. Separate core and
module memories require staging when the C core must access module data; scalar
calls do not require data copies. Investigate an explicit bulk-data bypass for
frames or files only after tracing ownership, validation and what the core must
inspect. Transferable buffers can avoid a worker-to-UI copy, but not necessarily
earlier copies or the need to retain data safely.

Two WASM instances can use the same memory if built to import it and their
layouts, stacks and allocators are coordinated. That does not automatically
work for independently built existing blobs; check their memory imports before
relying on it. Rebuilding modules to change their ABI or memory layout conflicts
with the frozen-blob goal. Sharing a memory object is distinct from using a
thread-shared `SharedArrayBuffer` memory.

`rewrite/` contains an exploratory C-core / WAMR-API-facade PoC. It exercises
dummy module lifecycle and UI-like callbacks, but not production radios,
complete ABI compatibility or production memory management. Its bump-only
arenas and typed-zero fallbacks are not production-ready. In particular, the
PoC uses newer headers than parts of the existing web host; inventory the actual
shipped blobs and headers before deciding compatibility.

## Performance experiment

`backend/bench/` contains a synthetic Node/V8 benchmark using the same WASM
module bytes for a JS host, a C/WASM facade, and WAMR's fast interpreter compiled
to WASM. One short run with 1 MiB frames measured the following uncapped rates:

| Workload | JS host | C/WASM facade | Embedded WAMR |
|---|---:|---:|---:|
| Copy and deliver | 7,447 fps | 6,829 fps | 7,481 fps |
| Per-byte FNV loop in module, then deliver | 1,107 fps | 1,080 fps | 155 fps |

All paths met 60 fps in that run. The user decided to drop embedded WAMR as
the preferred web approach: the synthetic compute result makes it unattractive
compared with browser-native module execution. Native WAMR remains an option.
These are not universal performance figures: runs were short, fixed-order and
synthetic, with no actual browser worker/UI, JPEG decode, radio or real camera.
The WAMR-in-WASM build is an experimental Emscripten/Linux-platform port, not a
validated production engine integration. See `backend/bench/README.md` for
reproduction and limitations. Measure real thumbnails, live view and downloads
before switching the web backend.

## `/libpak/src/wasm` observations

These observations refer to the `/libpak` checkout inspected in this session;
recheck the actual upstream version before implementation.

- `runtime.c` is a small, exploratory load / `get_module` / teardown path,
  not a complete session host. It registers two log wrappers. Its
  `wasm_runtime_module_malloc` usage around the local `native_mod` and the
  immediate teardown warrant investigation before reuse.
- `libusb.c` implements 21 native import wrappers, handle management,
  wasm32 descriptor serialization and blocking transfers. Its registration is
  separate; no call connecting it to `setup_wasm_module()` was found.
- `pointer_table.c` and `.h` implement typed guest handles, reference counts
  and cleanup independently of WAMR, though they use pthread synchronization.
- `printf.c` contains reusable formatting logic plus WAMR-specific guest-memory
  access for variadic arguments. There are no Bluetooth WASM wrappers in this
  directory.
- `/libpak/src/runtime.c` is empty in the inspected checkout, and several
  functions in `src/cli_runtime.c` are placeholders. Do not assume a complete
  native shared runtime already exists there.

The principal reuse obstacle is **guest pointers**: libusb wrappers use WAMR's
`addr_app_to_native` and `module_malloc` to obtain directly dereferenceable
module-memory pointers. A core in a separate browser WASM memory cannot use
those pointers transparently. A JS facade implementing WAMR names alone is not
enough to reuse the wrappers unchanged.

Investigate adapting the wrappers to an explicit portable guest-memory API
(validate/read/write/allocate/free), backed by direct WAMR access on native and
copying in the browser. This could preserve much of the C handle and descriptor
logic, but would change the bindings. Alternatively keep browser-specific
wrappers using the existing TS USB implementation, accepting duplication.
Instance context/destructors, nested pointers, memory growth, callback lifetime,
teardown and safe transfer buffers all need explicit semantics.

## Suggested next validation

Build a complete libusb vertical slice against simulated devices—init,
enumerate, descriptors, transfer, free and teardown—through native WAMR and
the browser facade. Compare behavior with the existing TS backend before
committing to a binding strategy. Preserve the environment rule: never access
raw USB device nodes; native USB testing uses the approved vcam wrapper and web
testing uses WebUSB.
