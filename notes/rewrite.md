# libpak web-host rewrite — design notes

Status: exploratory design (2026-10). Not scheduled. Recorded so the
analysis survives beyond the conversation that produced it.

> **PoC:** a minimal working proof of this architecture lives in
> `rewrite/` — a wasm32-wasi C core (`pakmini.c`, real libc, cli.c-style
> `main()`) + printf2 log port (`printf.c`) + JS facade
> (`pakwasm.mjs`) + runner/UI-tap (`cli.mjs`), running the frozen
> `dummy.wasm` blob end-to-end with UI interop in both directions
> (structured events out, staged widget updates in). Rebased on the
> 2026-10 libpak WIP headers (`on_widget_updated` ABI). See
> `rewrite/README.md` for what it proved and what it defers.

## Goal

Unify the runtime so one core serves Android, Linux, and the web demo,
without breaking the C ABI that device modules compile against.

Current state: the runtime exists three times —

| Implementation | Location | Size | Role |
|---|---|---|---|
| C core (authoritative) | libpak upstream (fantasyfudge checkout; `old/libpak/` here is a stale snapshot) | ~5.4k LOC C + 1.6k Java | module lifecycle, screens/widgets/jobs, WAMR + QuickJS hosting, JNI/BlueZ radios |
| TS web host | `src/backend/` | ~6.1k LOC | wasm loader, struct codecs (`structs.ts`), SAB bridge, worker, browser radios |
| Java app layer | libpak/android | 1.6k LOC | companion app over JNI |

Constraints fixed during the discussion:

- **C module ABI stays frozen.** Module blobs are byte-identical — no
  rebuild, no re-signing, no PWA hash churn. This rules out any design
  that links the core into module blobs.
- Module blobs are plain-memory wasm32-wasip1 (per `toolchain.cmake`,
  unshared); they import `pak_bt_*`/`pak_rt_*`/`libusb_*` (~90 symbols,
  `toolchain/symbols.txt`), wasi_snapshot_preview1, and shim_sockets
  stubs; they export `get_module`/`init`/`on_*`/`try_*`.
- Web Bluetooth/Serial/USB are main-thread-only browser APIs: the radios
  (`btHost.ts`/`usbHost.ts`) stay JS no matter what; every design keeps
  the SAB bridge to the main thread.

## Chosen architecture: WAMR-API facade ("browser bindings")

A browser-JS implementation of the WAMR embedding-API subset
(`wasm_export.h`) that the libpak core actually uses. The C core is
compiled to a wasm blob that *imports* those functions; the JS facade
implements them over the browser's native WebAssembly API.

- Native platforms: core links real WAMR (unchanged, as today).
- Web: core blob + JS facade hosting module blobs via the browser
  engine + existing SAB radios.

```
UI (Preact/TS) ──postMessage──► JS shim ──exports──► C core blob (wasm)
     ▲                                              │  imports wasm_export.h subset
     │                                              ▼
     └──────── events (postMessage) ────── JS facade (wasm_export.h impl)
                                                      │ instantiates module blobs
                                                      ▼  via browser WebAssembly
                                        module blobs (byte-identical, frozen)
core↔radios: SAB mailbox (64 KB) + wait32; radios = btHost/usbHost (TS, unchanged)
```

Key properties:

- **The core is never rewritten and never forks** — same C object on all
  platforms; only the hosting-API implementation varies per platform.
  This is the cleanest form of "one core for all platforms".
- Module blobs run on the **browser JIT** (no interpreter-in-interpreter
  cliff; see Performance).
- No module rebuilds or re-signing; core blob gets smaller (no embedded
  wasm3/WAMR), helping the PWA precache.
- Much of the facade already exists as TS in `runtime.ts`:
  - `wasm_runtime_module_malloc/free` (core→module staging) = the
    free-list allocator in `runtime.ts`.
  - `wasm_runtime_call_wasm` argv marshaling = `callFn`.
  - wasi/shim_sockets import stubs for module blobs = existing stub set.
  The facade is mostly a reorganization of `runtime.ts` around the
  `wasm_export.h` contract (~600 LOC est., measured subset below).

Verified surface used by the core: ~18 `wasm_runtime_*` functions
(`load`, `instantiate`, `create_exec_env`, `lookup_function`,
`call_wasm`, `module_malloc/free`, `validate_native_addr`,
`register/unregister_natives`, `get_exception`, `unload`, `destroy`,
`full_init`, `set_log_level`, …) concentrated in `bindings/wasm.c`
(148 LOC). The facade must reject anything outside this subset loudly.

### Shadow arena (the crux)

On native, core code receives module pointers and dereferences them
raw. In the browser, core memory and module memory are separate, so the
facade stages arguments: copy struct bytes module→core arena, pass the
shadow pointer, copy back after the call. State ops (`pak_rt_*`) are
small structs — copies are ~20–200 ns and the JS side never parses
structs (it shuffles bytes by pointer/length only, so the ABI knowledge
stays in the C headers where it belongs).

**Invariant to enforce:** core code must never retain a native/module
address beyond the call it received it in. Phase 0 grep-audit; in debug
builds, poison freed shadow slots to catch violations.

### QuickJS

Rejected for the web. Implementing the QuickJS C API over the browser's
own JS engine is a large facade (~60 call sites) with zero benefit.
JS modules (veement, viofo) keep running in the worker's JS realm via
`jsapi.ts`; QuickJS stays native-only. If native/web parity for JS
modules is ever wanted, unify at the JS-level `pak:` API surface, not
the engine-embedding level.

## Communication model (unchanged in shape)

Three channels; the rewrite replaces the worker's TS half, not the
design:

| Channel | Mechanism | Invariant |
|---|---|---|
| UI → core commands (`connect`, `switchScreen`, `setSetting`, `customCommand`, `cancelJob`, `disconnect`) | postMessage | async; executed only at drain points; parked core can't receive |
| Core → UI events (connect/disconnected, logs, screens/widgets) | postMessage | async; Preact renders from state |
| Module ↔ host (`pak_*` calls) | SAB mailbox + atomic park | synchronous, POSIX-ish; `fail()`+notify is the preemption path for cancel/disconnect |

Drain points today (init, before each command, before each bridge call
via `onSend`, idle tick) must be reproduced exactly by the core/facade —
the dual-run phase exists to prove that.

## Why C (decision record)

Rust rejected: unfamiliarity; C↔Rust glue at every boundary (module
ABI, WAMR/QuickJS C APIs, JNI shims, TS shim); build-system integration
(cargo's top-level worldview collides with CMake/gradle/Vite; WAMR
would be built twice — CMake for native, `build.rs` for the blob — a
version-skew hazard in exactly the component that needs byte fidelity);
nightly `-Z wasm-import-memory` vs C's stable `wasm-ld
--shared-memory --import-memory`; ecosystem/supply-chain objections
(partially avoidable via zero-dep Rust, but at that point the remaining
premium is language-only). Kotlin impossible for the core (GC wasm
target: no wasip1, no C-ABI object linking, no SAB/Atomics story); it
remains a fine option for the Android app layer only.

Zig: watch at 1.0 (`@cImport`, comptime layouts, great cross-compiling);
pre-1.0 churn and a second build system rule it out now. Nim/Odin/D and
everything GC'd: cleared the technical bar at best, failed the
ecosystem/familiarity bar.

C wins on reuse: the core already exists; the deliverable is the web
platform layer (SAB radio bridge, ~150–300 LOC C) and the JS facade —
not a rewrite. `_Static_assert` + `offsetof` guards pin the ABI
layouts at compile time (C11, no C++ needed). C++ subset (RAII, no
exceptions/RTTI — toolchain already configures `-fno-exceptions -lc++`)
is allowed opportunistically, never mandated.

Safety plan for C: ASan/UBSan + libFuzzer over parse paths via the
headless CLI (which runs the core natively); C++26 hardened libc++ and
contracts at untrusted-input boundaries where toolchains support them.
Note Apple's bounds-safety tooling (`-fbounds-safety`, clang-ssaf
driver, LLVM 24 spring 2027) is the tooling to watch; Profiles are a
C++29-timeline story, Safe C++ (borrow checking) is dead upstream.

## Performance

| Layer | Today (TS host) | Facade | Delta |
|---|---|---|---|
| Module execution | browser wasm JIT | browser wasm JIT | none (vs 10–40× cliff under an embedded interpreter — avoided by design) |
| Core logic | TS (JIT'd) | compiled wasm | ~wash |
| Struct codecs | JS cursor codecs, copies, GC | C derefs, staging copies only | improvement |
| `pak_*` state op, per call | ~0.1–0.5 µs (1 wasm↔JS crossing) | ~0.15–0.6 µs (2 crossings + staging) | sub-µs, unmeasurable |
| `pak_bt_*` radio call | SAB + postMessage + main thread | identical | all designs funnel here; 10–100 ms radio latency dominates |
| Startup/size | module blob only | + core blob (~100–300 KB), − no embedded interpreter | small |

Interaction-scale: hundreds of `pak_*` calls < 1 ms total interop
against 50–500 ms of radio time. The only watch item: compute-heavy
module loops (libfuji liveview, bulk file transfers) — benchmark gate
below.

## Testing

- **Differential oracle:** keep the TS backend as the independent
  implementation. Run both on identical command scripts; diff
  widget/screen/event/log streams. Semantic drift shows as a diff.
- **Dual-run:** facade path behind a flag next to the TS path
  (node:test runs both); `npm run cli -- --all` as cross-canary;
  lightpanda smoke for the shell.
- **Benchmark gate before flipping default:** libfuji liveview + ptp2
  file download end-to-end on both paths.
- Sanitizer/fuzz CI on the native core from Phase 1.

## Phases

| Phase | Content | Gate | Est. |
|---|---|---|---|
| 0 | Reconcile `old/libpak` vs current upstream (`make env`; the snapshot here is stale — `runtime.c` is 0 lines in it). Inventory the exact `wasm_export.h` subset + `RuntimeInitArgs` fields used. Audit core for retained native pointers. Spike: JS facade loads + runs `dummy.wasm` in a worker; SAB import (oversized shared `WebAssembly.Memory`, mailbox in first 64 KB; shared memory can grow). | spikes demo; fixtures recorded | ~1–2 wk |
| 1 | JS facade (`wasm_export.h` subset + shadow arena + wasi stubs + module_malloc), web platform layer in C (SAB radio bridge, wait32), core blob build target in Makefile. | core blob runs dummy/furble headless via facade | 3–4 wk |
| 2 | Dual-run behind flag; differential harness; benchmark gate. | node:test green both paths; CLI --all; smoke; liveview latency OK | 2–3 wk |
| 3 | Flip default; shrink `src/backend/` to radios + shim + hosts (~2.6k → ~1.5k TS). PWA precache += core blob. | `make check` + smoke | ~1 wk |

Web-only total ≈ 7–10 wk. Linux/Android need no phases — those cores
already exist; the facade only adds a web binding.

## Governance / notes

- libpak sources are upstream copies (`make copy` may clobber). The web
  platform C layer belongs upstream (a `src/web/` next to `android/`,
  `linux/`); the JS facade lives in this repo. Daniel's buy-in needed
  for anything core-adjacent.
- Module signatures untouched (frozen blobs); signing workflow only
  changes if a core rebuild is ever needed — blobs aren't.
- Environment rule stands: no `/dev/bus/usb`; native USB testing via
  vcam wrapper or browser WebUSB only.
- Off-SAB degradation (`PAK_ERR.UNSUPPORTED` without COOP/COEP) keeps
  working as today: `astro preview` still lacks the headers pair; the
  app service worker injects them once registered.

## Alternatives considered (summary)

| Alternative | Verdict |
|---|---|
| Rust core (wasmi-in-blob) | rejected — glue, build systems, toolchain, ecosystem (see decision record) |
| C core + embedded interpreter (wasm3/WAMR-in-wasm) | viable fallback; pays 10–40× interpreter cliff on module compute; kept as plan B |
| Plain browser-bindings (A-lite) without the WAMR facade shape | same performance as facade, but ad-hoc glue and a modified/forked core; facade subsumes it |
| Link core into each module blob | rejected — violates frozen ABI (rebuild + re-sign all blobs) |
| Kotlin/KMP core | rejected — GC wasm target, no wasip1/C-ABI/SAB; app-layer only |
| QuickJS API facade in browser JS | rejected — large, zero benefit; keep `jsapi.ts` |
| Zig / Nim / others | watch/reject — see decision record |
| Status quo (TS host) | the oracle; stays as fallback if any phase gate fails |
