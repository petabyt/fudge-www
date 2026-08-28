this is a typescript implementation of libpak, a bluetooth/wifi/usb sandbox/framework for
connecting to and controlling various types of gadgets, plus the Fudge marketing site.

Stack: Astro 7 site with a Preact island hosting the libpak web demo. Single project at repo root.
Site config lives in astro.config.ts (must be .ts, not .mjs — Astro 7's rolldown loader can't parse
TS syntax in .mjs). site = https://fudge.fm, base = /. Deployed on Cloudflare Pages (public/_headers).

Structure:
- src/pages/: index.astro (home), help.md (markdown via Page.astro), app.astro (libpak module loader
  island, client:only="preact" — App touches window during render so it cannot be SSR'd), supported.astro
- src/layouts/: Base.astro (m.css nav/footer shell; nav is hardcoded here), Page.astro (article wrapper)
- src/components/App.tsx: demo UI (Preact) — connection wizard
  (target grid grouped by company+deviceType, then transport picker with a
  module combobox when several modules share a transport, then optional setup
  options, connecting, dashboard). Screens live in src/screens/. Module manifests come in
  compile-time (see below), no runtime JSON fetch. URL params: ?module=<manifest id> (default dummy),
  optional ?target=<index>, ?option=<setup option>, plus ?screen=<option|connecting|dashboard> so every
  step is a real history entry — forward transitions pushState, Back/Cancel/Disconnect use history.back()
  (popstate reconciles: leaving a session cancels job 1 + tears down, re-entering "connecting" shows an
  idle Connect button instead of auto-retrying, dead dashboard entries bounce to the grid). Fresh deep
  links without screen= keep auto-connecting. JS-module targets (webDemoRunnable() = false) render an
  Android-app advert dialog instead of connecting. Connect flow: picker opens in-gesture first (grant
  lands host-side), then worker runs on_try_connect via the "connect" command; success triggers
  switchScreen(NONE, DASHBOARD). Dashboard: header props (name/batteries/firmware), masonry widget grid,
  interactive widgets ride setSetting -> on_setting_changed; graph points decoded worker-side.
- src/backend/: shared core.
  - libpak.ts: dependency-free enums/constants mirrored from libpak/include/*.h
    (WidgetType, PakScreen, PakTransport) — the single definition shared by
    src/backend internals and the UI bundle.
  - frontend.ts: Frontend class (main thread). Spawns moduleWorker, creates one MessageChannel +
    SharedArrayBuffer per session (both transferred in the init message), hosts the BtHost, forwards
    grants/events, terminate() releases radios. Replaces the old PakClient/pakHost.ts.
  - moduleWorker.ts: worker entry (renamed from pakWorker.ts). Loads wasm via runtime.ts with a
    mailboxBridge, runs init() only (connection is explicit), drives idleTick on a timer after
    connect succeeds, queues bt-event messages and drains them at safe points. Commands: connect
    (tryConnectBluetooth -> findConnection fallback), switchScreen, setSetting (on_setting_changed),
    customCommand (argv -> on_custom_command), disconnect, runTest, cancelJob; connect/disconnect
    resolve to the UI via "connect"/"disconnected" events.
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
    sim.ts, btHost.ts all import from here).
  - bluetooth.ts: worker side only — all 30 pak_bt_* env imports over the bridge: ptr<->objId mirrors
    for ctx/adapter/device/service/characteristic/socket, struct fill from JSON snapshots, queued
    device-callback invocation via drain(). Degrades to PAK_ERR_* when no bridge.
  - btHost.ts: main side only — sessions/grants/rings-lite/dispatch answering "bt" ops. Real radios
    inline: Web Bluetooth GATT (sockets = first write char + first notify char) and Web Serial
    (RFCOMM/SPP byte streams; desktop Chromium only, prior OS pairing required). Events
    (DISCONNECTED / CHAR_READ / CHAR_WRITTEN / CHAR_CHANGED / SERVICES_DISCOVERED) are posted to the
    worker as {kind:"bt-event"} messages; callbacks fire only at worker drain points.
  - sim.ts: generic dummy SyncOpBackend (plain-literal adapter/device/service/characteristics,
    echoing sockets, no protocol personality) backing the headless CLI.
    - src/tests/: node:test suite built by tsconfig.test.json -> dist-test/ (run: npm test). Covers
    moduleBridge wire semantics (local dispatch/error mapping, mailbox round-trip + stale-seq
    rejection + deadline timeout via worker threads, SAB-less degradation), radioForFilter classic/BLE
    routing, and the headless module flow against sim.ts (init/connect fallback/switchScreen/
    setWidgetValue/customCommand/cancel).
- src/manifests.ts: typed re-export of virtual:pak-manifests (types declared in src/env.d.ts).
- public/: static assets only (css/site.css — small custom stylesheet, no framework, no JS; images,
  favicon, _headers for Cloudflare Pages). Design rules: rectangular everything (no border-radius
  anywhere), 4px borders on blocks/controls, dark theme #22272e, nav is pure flexbox (wraps, no JS).
- modules/: device module blobs (json manifests + js/wasm), NOT in public/. Served by the pakModules()
  plugin in astro.config.ts (dev middleware with application/wasm MIME + build copy into dist/modules/).
  Manifests with "isDraft": true are experimental (flagged in UI). Convention: wasm blob for a manifest
  is named <id>.wasm next to <id>.json — temporary shim: wasmBlobName() derives it from modulePath
  instead ("libfoo.so" -> "foo.wasm") until blobs are renamed. Manifests may use singular "target" or
  "targets" array; normalize via manifestTargets(). Targets with no bluetoothFilter skip the radio
  pairing dialog entirely (dummy fakes its connection via on_find_connection); with filters the
  wizard pairs - classic:true (or SPP 0x1101) -> Web Serial requestPort with serviceUuids as
  allowedBluetoothServiceClassIds; otherwise serviceUuids -> BLE services, plain "Xxx.*"
  namePattern -> namePrefix, accept-all if a filter object has no mappable fields. Idle ticks
  start only after connect (tryConnectBluetooth / findConnection) returns 0.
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
- npm run cli: tsc -p tsconfig.node.json -> dist-cli/ then node dist-cli/cli.js [path/to.wasm]
  [--setup=x]; auto-discovers first sorted *.wasm in modules/, runs init() + tryConnectBluetooth(1)
  (findConnection fallback) + runTest(1); exit 0 only if they return 0. CLI always wires
  localBridge(simBackend()).
- npm run test: tsc -p tsconfig.test.json -> dist-test/ then node --test; covers moduleBridge wire
  semantics and the headless module flow against sim.ts.
- npm run typecheck (web, tsconfig.json) / typecheck:node (tsconfig.node.json)

Dual tsconfigs mirror browser/node split (tsconfig.json covers everything except src/backend/cli.ts and
src/tests; tsconfig.node.json compiles src/backend to dist-cli/ excluding frontend.ts/moduleWorker.ts which need DOM
worker globals; rootDir pinned to src/backend — tsconfig.test.json widens it to src so tests build into
dist-test/{backend,tests}/). Node side is ESM ("type": "module"): relative imports
compiled by tsconfig.node.json must use explicit .js extensions (Vite resolves those fine too, so just
always use them in src/backend/). cli.ts resolves ../modules relative to its own file, not CWD.

Bluetooth limitations (web platform):
- No scan/enumeration without user gesture: devices exist only after "Connect device"; BONDED filter =
  granted set, CONNECTED = live gatt/port connection.
- Manifest filters: classic:true (or SPP UUID 00001101-...) open the Web Serial picker with
  serviceUuids as allowedBluetoothServiceClassIds (required or Bluetooth RFCOMM ports are hidden).
  Otherwise serviceUuids -> requestDevice services, plain "Xxx.*" namePattern -> namePrefix.
  mfgData/mfgDataMask are not applied yet.
- pak_bt_device_create_bond is a no-op success (web pairs implicitly); CCCD writes map to notification
  state; manufacturer data returns empty (watchAdvertisements integration pending); characteristic
  mtu reported as fixed upper bound; classic sockets require Chrome desktop + OS pairing.
- Socket reads block up to 10 s (POSIX-ish semantics; rc >0 bytes, 0 none, <0 error).

Known gap: ptp2.wasm is threads-built (pinned shared memory) and crashes instantiation until rebuilt
non-threads by the user. Out of scope here.
