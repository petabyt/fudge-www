this is a typescript implementation of libpak, a bluetooth/wifi/usb sandbox/framework for
connecting to and controlling various types of gadgets, plus the Fudge marketing site.

Stack: Astro 7 site with a Preact island hosting the libpak web demo. Single project at repo root.
Site config lives in astro.config.ts (must be .ts, not .mjs — Astro 7's rolldown loader can't parse
TS syntax in .mjs). site = https://fudge.fm, base = /. Deployed on Cloudflare Pages (public/_headers).

Structure:
- src/pages/: index.astro (home), help.md (markdown via Page.astro), app.astro (libpak module loader
  island, client:only="preact" — App touches window during render so it cannot be SSR'd), supported.astro
- src/layouts/: Base.astro (m.css nav/footer shell; nav is hardcoded here), Page.astro (article wrapper)
- src/components/App.tsx: demo UI (Preact). Module manifests come in compile-time (see below), no
  runtime JSON fetch. URL params: ?module=<manifest id> (default dummy), ?target=<index>, ?option=<name>.
  Derives wasm URL from manifest id as modules/<id>.wasm. Worker spawned per load via Frontend.spawn();
  "Connect device" button opens the Web Bluetooth (or Web Serial for SPP/classic) picker, filters
  derived from the target's bluetoothDiscovery.serviceUuids.
- src/pak/: shared core.
  - frontend.ts: Frontend class (main thread). Spawns moduleWorker, creates one MessageChannel +
    SharedArrayBuffer per session (both transferred in the init message), hosts the BtHost, forwards
    grants/events, terminate() releases radios. Replaces the old PakClient/pakHost.ts.
  - moduleWorker.ts: worker entry (renamed from pakWorker.ts). Loads wasm via runtime.ts with a
    mailboxBridge, runs tryConnectBluetooth() then findConnection(), drives idleTick on a timer,
    queues bt-event messages and drains them at safe points (top of tick, before blocking bridge
    calls, around commands).
  - runtime.ts: env-agnostic wasm host (hand-built env + wasi_snapshot_preview1 imports). ModuleOptions
    accepts `bridge` (ModuleBridge) — absent (plain Node) every pak_bt_* degrades to PAK_ERR_UNSUPPORTED.
    Owns a free-list allocator over host scratch memory (alloc/free) for BT handle structs.
    NOTE: clang >= 17 lowers wasm32 variadic calls to (fmt, pointer-to-args-in-linear-memory); log
    handlers read varargs from memory accordingly (countConversions bounds the read).
  - structs.ts: ALL wasm32 struct layouts + codecs in one place (PakModule, widgets, file metadata,
    PakSavedConnection, PakBt*/PakGatt*), each a plain TS class mirroring libpak/include/*.h with
    explicit sequential read()/write() driven by private Reader/Writer cursors (cursor.align()
    marks where clang pads; PakBt*/PakGatt* `priv` is skipped — handles are mirrored host-side).
    Also owns the exported MemIO linear-memory accessor; views are re-created per call because
    memory.grow() detaches.
  - moduleBridge.ts: wire protocol + transports. One 64 KB SAB per session laid out as
    [readyFlag i32][respSeq u32][status i32][rc i32][payloadLen u32][payload <=16 KB]. Requests ride
    postMessage ({kind:"rpc",seq,svc,op,args}); replies are written into the SAB by BridgeResponder,
    callers park with Atomics.wait and validate respSeq (guards against late replies after timeouts).
    mailboxBridge = worker-side blocking client; localBridge wraps a SyncOpBackend in-thread (CLI/sim).
    Also hosts the shared wire constants: PAK_ERR error codes and BT_EVENT event ids (bluetooth.ts,
    btsim.ts, btHost.ts all import from here).
  - bluetooth.ts: worker side only — all 30 pak_bt_* env imports over the bridge: ptr<->objId mirrors
    for ctx/adapter/device/service/characteristic/socket, struct fill from JSON snapshots, queued
    device-callback invocation via drain(). Degrades to PAK_ERR_* when no bridge.
  - btHost.ts: main side only — sessions/grants/rings-lite/dispatch answering "bt" ops. Real radios
    inline: Web Bluetooth GATT (sockets = first write char + first notify char) and Web Serial
    (RFCOMM/SPP byte streams; desktop Chromium only, prior OS pairing required). Events
    (DISCONNECTED / CHAR_READ / CHAR_WRITTEN / CHAR_CHANGED / SERVICES_DISCOVERED) are posted to the
    worker as {kind:"bt-event"} messages; callbacks fire only at worker drain points.
  - btsim.ts: scripted CMF-buds SyncOpBackend (granted fake device, GATT tree for service
    aeac4a03-…, CRC16-modbus canned responses keyed by command id incl. GET_BATTERY battery stats).
    CLI-only; no UI escape hatch.
- src/manifests.ts: typed re-export of virtual:pak-manifests (types declared in src/env.d.ts).
- public/: static assets only (css/site.css — small custom stylesheet, no framework, no JS; images,
  favicon, _headers for Cloudflare Pages). Design rules: rectangular everything (no border-radius
  anywhere), 4px borders on blocks/controls, dark theme #22272e, nav is pure flexbox (wraps, no JS).
- modules/: device module blobs (json manifests + js/wasm), NOT in public/. Served by the pakModules()
  plugin in astro.config.ts (dev middleware with application/wasm MIME + build copy into dist/modules/).
  Manifests with "isDraft": true are experimental (flagged in UI). Convention: wasm blob for a manifest
  is named <id>.wasm next to <id>.json. Manifests may use singular "target" or "targets" array;
  normalize via manifestTargets().
- nothing-buds/: source + notes for the CMF earbuds module (protocol captures in notes.md; build dir
  produces modules/nothing.wasm via the toolchain below).
- libpak/: native C source of truth (CMake + Makefile + toolchain/) that produces the .wasm modules and
  the Android app. Own repo layout, not part of the site build.

Compile-time manifests: all modules/*.json are embedded at build time by the pakManifests() plugin in
astro.config.ts as the virtual module "virtual:pak-manifests" (array of manifests, each tagged with an
`id` from its filename; dev server watches modules/*.json and invalidates). Consumed by the demo island
and /supported page. Adding a manifest file automatically extends both.

Headers: dev server sets Cross-Origin-Opener-Policy/Cross-Origin-Embedder-Policy via the
crossOriginIsolation() middleware plugin — do NOT use vite.server.headers, Astro 7's dev layer ignores
it. Prod uses public/_headers (note: astro preview does NOT apply _headers, so SAB-dependent paths
degrade there; use `npm run dev` or real Cloudflare Pages for full BT). Without a SAB all bridge calls
return PAK_ERR_UNSUPPORTED (single console hint).

Commands:
- npm run dev / build / preview: astro dev server (:4321), static build to dist/, serve dist/
- npm run cli: tsc -p tsconfig.node.json -> dist-cli/ then node dist-cli/cli.js [path/to.wasm] [--setup=x];
  auto-discovers first sorted *.wasm in modules/, runs init() + tryConnectBluetooth(1) (findConnection
  fallback) + runTest(1); exit 0 only if they return 0. CLI always wires localBridge(simBuds()).
- npm run typecheck (web, tsconfig.json) / typecheck:node (tsconfig.node.json)

Dual tsconfigs mirror browser/node split (tsconfig.json covers everything except src/pak/cli.ts;
tsconfig.node.json compiles src/pak to dist-cli/ excluding frontend.ts/moduleWorker.ts which need DOM
worker globals; rootDir pinned to src/pak). Node side is ESM ("type": "module"): relative imports
compiled by tsconfig.node.json must use explicit .js extensions (Vite resolves those fine too, so just
always use them in src/pak/). cli.ts resolves ../modules relative to its own file, not CWD.

Bluetooth limitations (web platform):
- No scan/enumeration without user gesture: devices exist only after "Connect device"; BONDED filter =
  granted set, CONNECTED = live gatt/port connection.
- pak_bt_device_create_bond is a no-op success (web pairs implicitly); CCCD writes map to notification
  state; manufacturer data returns empty (watchAdvertisements integration pending); characteristic
  mtu reported as fixed upper bound; classic sockets require Chrome desktop + OS pairing.
- Socket reads block up to 10 s (POSIX-ish semantics; rc >0 bytes, 0 none, <0 error).

Known gap: ptp2.wasm is threads-built (pinned shared memory) and crashes instantiation until rebuilt
non-threads by the user. Out of scope here.
