this is a typescript implementation of libpak, a bluetooth/wifi/usb sandbox/framework for
connecting to and controlling various types of gadgets, plus the FantasyFudge marketing site.

Stack: Astro 7 site with a Preact island hosting the libpak web demo. Single project at repo root.
Site config lives in astro.config.ts (must be .ts, not .mjs — Astro 7's rolldown loader can't parse
TS syntax in .mjs). site = https://fudge.fm, base = /. Deployed on Cloudflare Pages (public/_headers).

Structure:
- src/pages/: index.astro (home), help.md (markdown via Page.astro), app.astro (libpak module loader
  island, client:only="preact" — App touches window during render so it cannot be SSR'd), supported.astro
- src/layouts/: Base.astro (m.css nav/footer shell; nav is hardcoded here), Page.astro (article wrapper)
- src/components/App.tsx: demo UI (Preact). Module manifests come in compile-time (see below), no
  runtime JSON fetch. URL params: ?module=<manifest id> (default dummy), ?target=<index>, ?option=<name>.
  Derives wasm URL from manifest id as modules/<id>.wasm. Worker spawned per load via pakHost.spawn().
- src/pak/: shared core. pakHost.ts (main-thread PakClient) spawns pakWorker.ts (Web Worker, bundled by
  Vite via new URL("./pakWorker", import.meta.url)) which loads wasm via runtime.ts (env-agnostic wasm
  host, hand-built env + wasi_snapshot_preview1 imports). abi.ts = wasm32 C ABI toolkit.
  manifest.ts = PakModuleManifest types. bluetooth.ts/usb.ts = Web Bluetooth/WebUSB wrappers.
  cli.ts = Node entry (not part of web bundle).
- src/manifests.ts: typed re-export of virtual:pak-manifests (types declared in src/env.d.ts).
- public/: static assets only (css/site.css — small custom stylesheet, no framework, no JS; images,
  favicon, _headers for Cloudflare Pages). Design rules: rectangular everything (no border-radius
  anywhere), 4px borders on blocks/controls, dark theme #22272e, nav is pure flexbox (wraps, no JS).
- modules/: device module blobs (json manifests + js/wasm), NOT in public/. Served by the pakModules()
  plugin in astro.config.ts (dev middleware with application/wasm MIME + build copy into dist/modules/).
  Manifests with "isDraft": true are experimental (flagged in UI). Convention: wasm blob for a manifest
  is named <id>.wasm next to <id>.json.
- libpak/: native C source of truth (CMake + Makefile + toolchain/) that produces the .wasm modules and
  the Android app. Own repo layout, not part of the site build.

Compile-time manifests: all modules/*.json are embedded at build time by the pakManifests() plugin in
astro.config.ts as the virtual module "virtual:pak-manifests" (array of manifests, each tagged with an
`id` from its filename; dev server watches modules/*.json and invalidates). Consumed by the demo island
and /supported page. Adding a manifest file automatically extends both.

Headers: dev server sets Cross-Origin-Opener-Policy/Cross-Origin-Embedder-Policy via the
crossOriginIsolation() middleware plugin — do NOT use vite.server.headers, Astro 7's dev layer ignores
it. Prod uses public/_headers. SharedArrayBuffer use is soft (busy-wait fallback exists).

Commands:
- npm run dev / build / preview: astro dev server (:4321), static build to dist/, serve dist/
- npm run cli: tsc -p tsconfig.node.json -> dist-cli/ then node dist-cli/cli.js [path/to.wasm] [--setup=x];
  auto-discovers first sorted *.wasm in modules/, runs init() + runTest(1); exit 0 only if both return 0
- npm run typecheck (web, tsconfig.json) / typecheck:node (tsconfig.node.json)

Dual tsconfigs mirror browser/node split (tsconfig.json covers everything except src/pak/cli.ts;
tsconfig.node.json compiles only src/pak non-worker files to dist-cli/ with rootDir pinned there).
Node side is ESM ("type": "module"): relative imports compiled by tsconfig.node.json must use explicit
.js extensions (Vite resolves those fine too, so just always use them in src/pak/). cli.ts resolves
../modules relative to its own file, not CWD.

Known gap: no .wasm is checked in under modules/; build one from libpak/ before the demo or CLI can
load anything (demo shows manifest info but fails on Load until then).
