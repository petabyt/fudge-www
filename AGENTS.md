this is a typescript implementation of libpak, a bluetooth/wifi/usb sandbox/framework for
connecting to and controlling various types of gadgets, plus the Fudge marketing site.

Content: ALL marketing and user-facing text (page copy, summaries, feature lists, help text) is
written by Daniel — don't author or polish it. Add a clearly-marked placeholder instead, and when
editing anything with existing wording, preserve Daniel's text wherever possible (restructure code
around it, don't rewrite it).

Stack: Astro 7 site with a Preact island hosting the libpak web demo. Single project at repo root.
Site config lives in astro.config.ts (must be .ts, not .mjs — Astro 7's rolldown loader can't parse
TS syntax in .mjs). site = https://fudge.fm, base = /. Deployed on Cloudflare Pages (public/_headers).

Structure:
- src/pages/: index.astro (home), help.md + transparency.md (markdown via Page.astro), app.astro (libpak module loader
  island, client:only="preact" — App touches window during render so it cannot be SSR'd), supported.astro,
  404.astro (flat dist/404.html — Cloudflare Pages picks it up), targets/fujifilm.astro (target page),
  targets/fujifilm2.astro (PROTOTYPE redesign of the fujifilm
  page — not in sitemap.xml, delete when the redesign is promoted)
- src/layouts/: Base.astro (m.css nav/footer shell; nav is hardcoded here; `app` prop renders
  without nav/footer and is the only page carrying the PWA manifest link; `noindex` emits a robots
  meta), Page.astro (article wrapper)
- src/components/App.tsx: demo UI (Preact) — viewport-locked app frame
  (body.app-body: 100dvh, overflow hidden, safe-area insets; .app-shell =
  Sidebar + scrolling .app-content) with an app sidebar (src/screens/
  Sidebar.tsx) that swaps content by state: app mode (Connect/Modules/About,
  icons + labels, pushRoute navigation — modules/about are context-free
  Route.screens normalizeRoute passes through) vs session mode (the
  connected module's screens incl. Disconnect; module screens are session
  state, not history). Then the connection wizard
  (target grid grouped by company+deviceType, then transport picker with a
  module combobox when several modules share a transport, then optional setup
  options, connecting, dashboard). Connect failures that trace back to missing
  browser APIs render a detection-driven support panel (src/backend/apiCheck.ts:
  runtime capability check + failure-message keywords; a failure message naming
  an API always wins over the quick check, which can't see a switched-off API) —
  on the connecting screen and proactively on the target grid; chrome://flag
  names render as plain code (privileged schemes can't be linked from the web).
  Dashboard = responsive widget grid
  (EQ/graph cards span the full row, buttons stay intrinsic; dropdowns span 2
  columns and render as vertical segmented lists; booleans are pill switches;
  equalizer = band-count-aware vertical sliders; earbud dashboards stack
  mirrored bud glyphs + a case glyph over the L/R/case battery pills).
  Modules/About are read-only app screens (manifest catalogue, credits).
  Screens live in src/screens/. Module manifests come in
  compile-time (see below), no runtime JSON fetch. URL params: ?module=<manifest id> (default dummy),
  optional ?target=<index>, ?option=<setup option>, plus ?screen=<option|connecting|dashboard> so every
  step is a real history entry — forward transitions pushState, Back/Cancel/Disconnect use history.back()
  (popstate reconciles: leaving a session cancels job 1 + tears down, re-entering "connecting" shows an
  idle Connect button instead of auto-retrying, dead dashboard entries bounce to the grid). Every route
  passes through normalizeRoute/resolveSel: target + setup option are always known and consistent before
  connecting/dashboard — the option defines the module session, so a target not offering it relocates
  to one that does (stale saved-record targetIndex / deep links self-heal), a dead option is dropped and
  the screen downgrades. Fresh deep
  links without screen= keep auto-connecting. JS-module targets (webDemoRunnable() = false) render an
  Android-app advert dialog instead of connecting. Connect flow: picker opens in-gesture first (grant
  lands host-side), then worker runs on_try_connect via the "connect" command; success triggers
  switchScreen(NONE, DASHBOARD). Dashboard: header props (name/batteries/firmware), masonry widget grid,
  interactive widgets ride setSetting -> on_setting_changed; graph points decoded worker-side.
- src/backend/: shared core.
  - libpak.ts: dependency-free enums/constants mirrored from libpak/include/*.h
    (WidgetType, WidgetGroup, PakScreen, PakTransport) — the single definition shared by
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
    Connect semantics: a module without on_try_connect_bluetooth gets NO_CONNECTION from
    tryConnectBluetooth (callFn maps NULL handlers to 0 — hasCallback() guards the connect family,
    so the findConnection fallback runs), and on_try_connect_bluetooth receives a NULL `saved`
    pointer on fresh connections (buildSavedConnection only materializes a struct for real saved
    records; aux_data = 0 for keyless saves).
    NOTE: clang >= 17 lowers wasm32 variadic calls to (fmt, pointer-to-args-in-linear-memory); log
    handlers read varargs from memory accordingly (countConversions bounds the read).
  - structs.ts: ALL wasm32 struct layouts + codecs in one place (PakModule, widgets, file metadata,    PakSavedConnection, PakBt*/PakGatt*), each a plain TS class mirroring libpak/include/*.h with
    explicit sequential read()/write() driven by private Reader/Writer cursors (cursor.align()
    marks where clang pads; PakBt*/PakGatt* `priv` is skipped — handles are mirrored host-side;
    dropdown index_value -1 = nothing selected — UI renders no active item;
    PakEqualizer is a NULL-terminated PakBand list (no n_bands since the ABI change);
    libpak's `_pad_pointer` is a zero-length array on wasm32, so removing it changes nothing
    there). PakWidget (32B: title, group enum, disabled, type, union) carries NO name — the name
    rides as a separate argument on pak_rt_set_widget (NULL widget = delete) and
    on_setting_changed; decodeWidget()/writeSettingWidget() take/expect it accordingly.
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
  - usb.ts: worker side — libusb_* env imports over the bridge ("usb" svc) for modules with a
    libusb USB transport (ptp2). Real-libusb rc semantics (0 + *transferred / negative
    LIBUSB_ERROR_*); transfers return rc = transferred bytes on the wire; device/config
    descriptors struct-packed into wasm memory from a JSON snapshot (layout pinned against
    libusb.h, pointers 4 B, endpoint 20 B; degraded snapshots degrade to libusb-legal
    empties). No-bridge = error degradation (no init-time SAB dependency beyond the usual).
  - usbHost.ts: main side — WebUSB radio mirroring BtHost: connectUsb(usbFilter) in-gesture,
    reconnectUsb via getDevices() (origin grants persist), serves "usb" ops, disconnect events
    end the session. Descriptor quirk: Chromium builds parsed objects from raw Get
    Descriptor(CONFIGURATION) reads and per spec leaves alternateSettings/endpoints EMPTY
    when those reads fail — observed on Brave 152 (interfaces present, all alts empty) — so
    the host does the raw reads itself after open+selectConfiguration (standard GET_DESCRIPTOR
    is spec-whitelisted but requires opened+configured) and parses the chain (parseConfigDescriptor);
    parsed Chrome objects only bootstrap identity/config values. Transfers map USBTransferStatus
    (stall -> LIBUSB.PIPE, babble -> OVERFLOW). No transfer timeout/cancel in WebUSB (raced
    promises return LIBUSB_ERROR_TIMEOUT; OS transfer may linger); no kernel-driver detach;
    protected interface classes (audio/HID/mass-storage/hub/smart-card/video/AV/wireless) block
    claimInterface — still image (PTP) is not protected. Failed ops carry the DOMException name
    back as result data; claim/open failures surface a hint through the runtime debug log
    ("device busy, claimed by the OS or another program (unmount it?)" for NetworkError/AbortError
    — the Linux GVFS/MTP mount on phones is the classic cause). Chrome/Chromium only. Frontend routes
    the shared bridge port by svc ("usb" -> UsbHost, rest -> BtHost).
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
  anywhere), 4px borders on blocks/controls, nav is pure flexbox (wraps, no JS). Theme: neutral
  gray palette as CSS vars in site.css :root (--bg/--surface/--surface-hover/...), automatic
  light mode via prefers-color-scheme (no manual toggle, no JS); dark = plain grays (#242424 bg,
  #2e2e2e surface) with hover LIGHTER and :active lighter still; light mode flips the hover/active
  direction (darker); the nav bar steps down from the page (--nav-bg #1a1a1a dark / #e2e2e2 light);
  consoles (.app-console/.app-cmd/.app-dump-input) stay dark in both themes;
  accents (blue links, gold warn, red error, green) keep their hues, light mode re-tints the
  tinted-bg variants pastel. app.css duplicates no palette — it consumes the same vars.
- modules/: device module blobs (json manifests + js/wasm), NOT in public/. Served by the pakModules()
  plugin in astro.config.ts (dev middleware with application/wasm MIME + build copy into dist/modules/).
  Manifests with "isDraft": true are experimental (flagged in UI). Convention: wasm blob for a manifest
  is named <id>.wasm next to <id>.json — temporary shim: wasmBlobName() derives it from modulePath
  instead ("libfoo.so" -> "foo.wasm") until blobs are renamed. Manifests may use singular "target" or
  "targets" array; normalize via manifestTargets(). Targets declare
  "bluetoothFilters" (plural, Android schema; rfcommUuids = classic service
  class UUIDs pooled with serviceUuids via filterServiceUuids for the Web
  Serial path). Targets with no bluetoothFilters skip the radio
  pairing dialog entirely (dummy fakes its connection via on_find_connection); with filters the
  wizard pairs - classic:true (or SPP 0x1101) -> Web Serial requestPort with serviceUuids as
  allowedBluetoothServiceClassIds; otherwise serviceUuids -> BLE services, plain "Xxx.*"
  namePattern -> namePrefix, accept-all if a filter object has no mappable fields. Idle ticks
  start only after connect (tryConnectBluetooth / findConnection) returns 0.
- Native module sources live as upstream copies synced from the fantasyfudge
  checkout (`make copy`; the `make env` container mounts them at /libpak,
  /dummy, /libfurble, /ptp2 — the Makefile is maintained here; `make copy`-style module syncs come
  from Daniel's fantasyfudge checkout and may clobber modules/). They are not
  part of the site build:
  - libpak/: native C source of truth (CMake + Makefile + toolchain/) that
    produces the .wasm modules and the Android app.
  - dummy/: dummymod source — fakes its whole connection, and ships JPEG
    thumbnail assets (dummythumb.h / my_thumbnail.jpg) exercised via
    on_request_file_thumbnail. The earbuds setup option prototypes the audio
    dashboard (EQ with Custom-preset gating, persisted band values, anc
    dropdown at -1) — rebuild with `make dummy`; this prototype is NOT
    upstream, so `make copy`-style syncs drop it (restore via make dummy +
    re-adding the earbuds target to modules/dummy.json).
  - libfurble/: furble module (lib/ + glue/) plus the ESP32 PlatformIO
    firmware and web-installer; only glue/ is edited here (see libfurble.md).
  - ptp2/: gphoto2-based PTP module; not copied into this workspace —
    modules/ptp2.* ships prebuilt.

Compile-time manifests: all modules/*.json are embedded at build time by the pakManifests() plugin in
astro.config.ts as the virtual module "virtual:pak-manifests" (array of manifests, each tagged with an
`id` from its filename; dev server watches modules/*.json and invalidates). Consumed by the demo island
and /supported page. Adding a manifest file automatically extends both.

Headers: dev server sets Cross-Origin-Opener-Policy/Cross-Origin-Embedder-Policy via the
crossOriginIsolation() middleware plugin — do NOT use vite.server.headers, Astro 7's dev layer ignores
it. Prod uses public/_headers (astro preview applies its cache rules, but the COOP/COEP pair does not
come through — so SAB-dependent paths degrade there; the app service worker fixes that once
registered). Without a SAB all bridge calls
return PAK_ERR_UNSUPPORTED (single console hint).

Offline/PWA: the pak-pwa integration (pwaBuild in astro.config.ts) emits dist/app-sw.js at build time —
a dependency-free service worker registered on /app only (scope "/app") that precaches the app-critical
files (shell, chunks, jsapi.js, css, favicon, manifest/icon, modules/*.wasm+json — marketing pages and
images are deliberately outside scope) and serves them offline. It injects COOP/COEP into every response
it serves (crossOriginIsolated stays true offline; also fixes astro preview once registered). Versions
are content hashes — silent auto-update (skipWaiting + clients.claim), old caches purged on activate.
public/manifest.webmanifest + pwa-icon.svg make /app installable. Registration is PROD-only (app.astro);
`/app-sw.js` must stay Cache-Control: no-cache in _headers so updates byte-check each visit.

Module signatures: manifests may carry `signature` — `{ alg: "RS256", key: <b64 SPKI pubkey>,
value: <b64 sig over the raw .wasm/.js bytes> }` (RSASSA-PKCS1-v1_5 + SHA-256). Daniel signs all
module blobs with his own tooling (a former tools/sign.sh was removed) after any blob rebuild —
blobs and signatures are his workflow. The master key lives on the maintainer's
machine, never in the repo (.gitignore *.pem). Verification is advisory: moduleWorker checks the
fetched blob against the manifest key before Module.load and reports
`module signature: ok|missing|invalid` to the debug terminal + console.warn, but never blocks
loading (src/backend/signature.ts, node-tested via crypto.webcrypto). The app pins the maintainer's
public key (PINNED_KEY in signature.ts, extracted from a signed manifest) — manifests embedding a
different key report invalid even though nothing blocks; rotation = replace the constant + release.
Unsigned modules (e.g. the dummy prototype before a re-sign) report missing.

Commands:
- npm run dev / build / preview: astro dev server (:4321), static build to dist/, serve dist/
- npm run lint:knip: knip dead-code scan (knip.json). Entry config covers the things imports can't
  see: the client:only island (App.tsx), the importmap-loaded jsapi chunk, the URL-spawned module
  worker, the CLI, tests, and Page.astro (referenced only from markdown frontmatter). vite is
  ignore-listed (direct type import in astro.config.ts); virtual:pak-manifests needs
  rules.unresolved=off.
- make dummy: rebuild the earbuds prototype module (cmake) and install it to modules/. Only works
  where dummy/ + the container toolchain mount exist.
- make check: typecheck (web + node) + tests + knip — the pre-finish gauntlet.
- make smoke: build + serve dist/ via astro preview + headless lightpanda assertions
  (tools/smoke.mjs): app frame/sidebar, detection-driven support panel (lightpanda has no device
  radios AND isn't a secure context — no loopback rule — so the HTTPS-advice variant is what
  renders there), 404 page, marketing frame, app-sw.js. astro preview runs as a background daemon
  (`astro preview stop` stops it); the smoke script manages that lifecycle itself. LIGHTPANDA env
  var overrides the binary path (default: PATH, then /root/.local/bin/lightpanda).
- npm run cli: tsc -p tsconfig.node.json -> dist-cli/ then node dist-cli/cli.js [path/to.wasm]
  [--setup=x] [--all]; single-module mode auto-discovers first sorted *.wasm in modules/, runs
  init() + tryConnectBluetooth(1) (findConnection fallback) + runTest(1); exit 0 only if they
  return 0. --all instead loads + init() + free_module() EVERY modules/*.json wasm module
  (JS manifests skipped, missing blobs counted as failures; NULL/unimplemented (-6) init/free
  handlers tolerated, other non-zero rc fails) and exits 1 if anything failed. CLI always wires
  localBridge(simBackend()) and passes clientName "pak-cli".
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
- Manifest filters: requestDevice gets one OR filter per service UUID, plus namePrefix for plain
  "Xxx.*"/"Xxx*" namePatterns and manufacturerData filters for mfgData/mfgDataMask (cid = first two
  bytes LE, dataPrefix/mask apply after it). optionalServices = filter UUIDs ∪ target
  usedGattServiceUuids; optionalManufacturerData = cids from mfgData filters (Chromium gates
  advertisementreceived mfr data on it). classic:true (or SPP 00001101-...) routes to Web Serial with
  allowedBluetoothServiceClassIds. radioForFilter routes serial ONLY for
  genuinely classic (SPP) targets — a BLE-only target with Web Bluetooth
  unavailable returns "none" (support panel explains it), never a serial
  fallback. On Linux the BLE picker always uses acceptAllDevices
  (bluetoothd crashes on multi-UUID discovery filters); other platforms use the manifest filters.
- Advertisements: capture via watchAdvertisements right after requestDevice (8 s timeout, best-effort).
  Linux Chromium/BlueZ: the API resolves but advertisementreceived never fires, and bluetoothd
  crashes on multi-UUID filters — capture is skipped entirely there (isLinuxPlatform(), shared
  with the accept-all picker rule) and the picker log fires immediately. Targets with
  requiresFullMfgData: true (module identity/pairing needs the mfr blob, e.g. Fuji token, Sony mode22)
  then open a dialog to paste a BlueZ `busctl ... GetManagedObjects` dump (parsed by src/backend/
  advdump.ts) which is ingested as if received over the air.
- pak_bt_device_create_bond is a no-op success (web pairs implicitly); CCCD writes map to notification
  state (pak_bt_set_cccd routes to start/stopNotifications); manufacturer data blobs are cid-LE +
  payload; characteristic mtu reported as fixed upper bound; classic sockets require Chrome desktop +
  OS pairing.
- Socket reads block up to 10 s (POSIX-ish semantics; rc >0 bytes, 0 none, <0 error).

runtime.ts stubs every env/wasi import modules built with toolchain/shim_sockets.h expect:
env socket/setsockopt/bind/listen/connect/getsockname/recvfrom/sendto -> -1, wasi sock_* +
fd_read -> errno 58 (NOSYS), fd_prestat_get/dir_name -> 8 (BADF), fd_fdstat_set_flags -> 0.
pak_verbose_log/pak_error log via the normal events; pak_rt_set_download_stats is a no-op;
pak_wifi_* / pak_rt_add_wifi_connection degrade to UNSUPPORTED. With this, `npm run cli -- --all`
passes for every wasm module (dummy, furble, goveelife, libfuji, nothing, ptp2).

Setup-option transport gating: wizard choices call webDemoChoice() (manifest.ts) — webDemoRunnable
&& (id "dummy" bypass || webDemoTransport). dummymod fakes its whole connection via
on_find_connection, so its WIFI_AP/USB option labels never block the web demo. toolchain.cmake
defaults to plain wasm32-wasip1 (unshared memory; threads-built blobs can't instantiate in the web
runtime), so dummy.wasm and furble.wasm need no per-target overrides — configure with
-DCMAKE_PROJECT_INCLUDE=toolchain/pakrt.cmake (dummy also -DMAKE_EXECUTABLE=1); output copied to
modules/. The shipped dummy source also serves a JPEG thumbnail via dummythumb.h/my_thumbnail.jpg.

Environment rule: never access /dev/bus/usb (or any raw USB device node) — it is
off-limits in this environment even if permissions would allow it. USB testing
goes through vcam's libusb-1.0 wrapper (native, in-process) or WebUSB in the
browser only.
