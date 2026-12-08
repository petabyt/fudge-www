# Portable TypeScript core — exploration notes

## Direction

Explore a portable TypeScript runtime core in the repository-root `backend/`,
initially as a layer on top of libpak. The goal is to reuse it on the web,
Android, desktop, and CLI once stable; some runtime functionality may
eventually move into libpak. This is a direction to validate, not a committed
implementation or a decision to replace libpak's existing C runtime.

The alternative explored in `rewrite/` and `rewrite.md` is a C core compiled
to WASM, with a JavaScript facade implementing the WAMR embedding API over the
browser's WebAssembly engine. The PoC proves a dummy-module flow, not production
radio support, memory management, or compatibility with all shipped modules.
Keep the existing module ABI and shipped blobs intact.

## Architecture under consideration

- Compile the TS core to JavaScript. On the web, run it in a worker and use the
  browser WebAssembly API. On native platforms, run it in QuickJS and use a thin
  adapter over WAMR bindings. It does not need a browser-compatible WebAssembly
  API implementation in QuickJS; the core can use a smaller module-host API.
- Keep platform services (radios, storage, scheduling, and module hosting)
  behind explicit adapters. QuickJS does not automatically provide browser
  workers, `postMessage`, or the current SAB mailbox semantics.
- The core should own manifest parsing and normalization so platforms share the
  same interpretation. `/supported` also needs manifest data at build time;
  initially its existing TS reader could remain, with shared fixtures and parity
  tests. Investigate sharing the parser directly instead. Inventory the actual
  schema and behavior before designing the portable interface.
- Expose UI commands and structured events through a versioned protocol. A
  native bridge could use a small number of entry points (command dispatch and
  event callback, plus lifecycle and possibly binary delivery), rather than a
  binding per widget or event. Native frontends still need to implement the
  event types and UI; radio and other platform bindings are separate work.
- Preserve existing marketing and user-facing wording; content is Daniel's.

## Current web protocol baseline

`src/backend/moduleWorker.ts` has an `init` message and six commands:
`connect`, `switchScreen`, `setSetting`, `customCommand`, `cancelJob`, and
`disconnect`. It sends `status` (`loading`, `ready`, `error`) and forwards
these events: `connect`, `disconnected`, `log`, `property`, `screen`, `widget`,
`storage`, `folder`, `progress`, `fileMetadata`, `fileThumbnail`, and
`saveDevice`.

The underlying `runtime.ts` also emits `tickInterval`, `fileChunk`, and
`stdout`; the worker consumes `tickInterval` internally and does not currently
forward the other two. Bluetooth/USB host events are platform-adapter traffic,
not UI events. This is only the current web subset, not a complete proposed
cross-platform protocol: audit native libpak for gallery/download operations,
command completion, error handling, cancellation, and other missing features.

## Performance and binary data

The C-core web facade adds JS/WASM crossings and separate-memory staging
relative to a JS host that can directly access module memory. Whether the
overhead matters depends on workload; the PoC does not establish a quantitative
performance result. Measure thumbnails, live view, and downloads rather than
assuming a regression.

QuickJS can expose externally supplied native memory through an `ArrayBuffer`,
so transferring a frame into QuickJS need not itself copy the bytes. A native
UI binding may also consume the same memory if ownership permits. Zero-copy
end-to-end is not guaranteed: module buffer reuse, WAMR memory growth,
teardown, asynchronous UI consumption, and threading all require a safe
lifetime and handoff design. At 40 fps the frame interval is 25 ms; benchmark
latency, dropped frames, allocation/GC, copies, and synchronization on target
hardware. A specialized native bulk-data path or buffer pool is an option if
needed.

## `/libpak/src/wasm` observations

- `runtime.c` (143 lines) is a small WAMR setup/load/call/cleanup example;
  its size is not a measure of the entire runtime's implementation effort.
- `printf.c` (150 lines) handles guest variadic argument access and formatting.
  Compare it with the existing TS formatter and the current ABI.
- `pointer_table.c` and `.h` (429 lines total) implement typed handles and
  lifetimes. JS maps can simplify storage, but not ownership, cleanup, or
  concurrency semantics.
- `libusb.c` (1,039 lines) is the largest part: guest handles, wasm32
  descriptor layouts, transfers, errors, and teardown. It deliberately stages
  transfers to avoid guest memory growth invalidating native pointers.
- Consider retaining this native libusb wrapper and registering its WAMR
  imports alongside JS-provided imports instead of rewriting it in JS. This
  coexistence has not yet been verified. The web can retain its WebUSB host.

The current TS backend (`runtime.ts`, `structs.ts`, `usb.ts`, `bluetooth.ts`)
is useful prior art, not proof of drop-in equivalence with the libpak headers
or native behavior.

## Open validation

Inventory the actual QuickJS/WAMR bindings before concluding that the TS
approach needs less glue overall. Verify synchronous JS host imports and nested
calls, module loading and exports, guest allocation and memory views, memory
growth and teardown, WASI, traps, coexistence with native imports, and binary
buffer ownership. Inventory the existing Android/QuickJS bridge as well.

Build a narrow end-to-end spike: parse a real manifest, load a shipped module,
connect through a simulated host, update a widget, and transfer file data.
Compare the browser and QuickJS paths and measure representative frame and
download workloads before committing to a full rewrite. Never access raw USB
device nodes in this environment; use the permitted simulator or browser path.
