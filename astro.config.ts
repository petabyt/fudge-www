import { defineConfig } from "astro/config";
import preact from "@astrojs/preact";
import type { Plugin } from "vite";
import {
    createHash,
} from "node:crypto";
import {
    cpSync,
    createReadStream,
    existsSync,
    readdirSync,
    readFileSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { proxyGithubRelease } from "./src/backend/githubReleaseProxy.js";

// Module blobs live at the repo root; served in dev and copied on build.
const MODULES_DIR = fileURLToPath(new URL("./modules", import.meta.url));
const MIME: Record<string, string> = {
    ".wasm": "application/wasm",
    ".json": "application/json",
};

// Read every modules/*.json manifest; each gets an `id` derived from its filename.
function readManifests(): unknown[] {
    return readdirSync(MODULES_DIR)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => ({
            id: f.replace(/\.json$/, ""),
            ...JSON.parse(readFileSync(join(MODULES_DIR, f), "utf8")),
        }));
}

// Exposes the manifests to site + island code at compile time:
//   import manifests from "virtual:pak-manifests";
const PAK_MANIFESTS_ID = "virtual:pak-manifests";

function pakManifests(): Plugin {
    const virtualId = "\0" + PAK_MANIFESTS_ID;
    return {
        name: "pak-manifests",
        resolveId(id) {
            if (id === PAK_MANIFESTS_ID) return virtualId;
        },
        load(id) {
            if (id === virtualId) {
                return `export default ${JSON.stringify(readManifests())};`;
            }
        },
        configureServer(server) {
            // Re-read manifests when modules/*.json changes in dev.
            server.watcher.add(MODULES_DIR);
            server.watcher.on("all", (_event, path) => {
                if (path.startsWith(MODULES_DIR) && path.endsWith(".json")) {
                    for (const mod of server.moduleGraph.getModulesByFile(PAK_MANIFESTS_ID) ?? []) {
                        server.moduleGraph.invalidateModule(mod);
                    }
                }
            });
        },
    };
}

function pakModules(): Plugin {
    let outDir = "";
    return {
        name: "pak-modules",
        configResolved(config) {
            outDir = config.build.outDir;
        },
        configureServer(server) {
            server.middlewares.use("/modules/", (req, res, next) => {
                const rel = decodeURIComponent((req.url ?? "").split("?")[0]);
                const file = normalize(join(MODULES_DIR, rel));
                if (!file.startsWith(MODULES_DIR) || !existsSync(file) || !statSync(file).isFile()) {
                    res.statusCode = 404;
                    return res.end("not found");
                }
                res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
                createReadStream(file).pipe(res);
            });
        },
        closeBundle() {
            cpSync(MODULES_DIR, join(outDir, "modules"), { recursive: true });
        },
    };
}

const JSAPI_FILE = fileURLToPath(new URL("./src/backend/jsapi.ts", import.meta.url));

/** Serves src/backend/jsapi.ts at /jsapi.js and resolves pak:runtime / pak:bt to it. */
function pakJsapi(): Plugin {
    return {
        name: "pak-jsapi",
        resolveId(id) {
            if (id === "pak:runtime" || id === "pak:bt") return JSAPI_FILE;
        },
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                if (req.url?.split("?")[0] !== "/jsapi.js") return next();
                const result = await server.transformRequest("/src/backend/jsapi.ts");
                if (!result) {
                    res.statusCode = 500;
                    return res.end("jsapi transform failed");
                }
                res.setHeader("Content-Type", "text/javascript");
                res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
                res.end(result.code);
            });
        },
        buildStart() {
            this.emitFile({
                type: "chunk",
                id: JSAPI_FILE,
                fileName: "jsapi.js",
            });
        },
    };
}

function crossOriginIsolation(): Plugin {
    return {
        name: "pak-coop-coep",
        configureServer(server) {
            server.middlewares.use((_req, res, next) => {
                res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
                res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
                next();
            });
        },
    };
}

/** Mirror the Pages Function in Astro dev; astro preview is static-only. */
function githubReleaseDev(): Plugin {
    return {
        name: "github-release-proxy-dev",
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                if (req.url?.split("?")[0] !== "/api/github-release") return next();
                const request = new Request(`http://localhost${req.url}`, { method: req.method });
                const response = await proxyGithubRelease(request);
                res.statusCode = response.status;
                response.headers.forEach((value, name) => res.setHeader(name, value));
                res.end(Buffer.from(await response.arrayBuffer()));
            });
        },
    };
}

// App-scoped offline support: emits dist/app-sw.js — a dependency-free
// service worker registered with scope /app that precaches the app shell
// (html, chunks, css, wasm modules, icons) and serves it offline. Marketing
// pages live outside the SW scope and are never cached. Because COOP/COEP
// headers only exist in HTTP responses, the worker injects them into every
// response it serves — without that, crossOriginIsolated (and with it the
// SAB-backed bluetooth bridge) would be dead offline.
const SW_RUNTIME = [
    "const VERSION = __VERSION__;",
    "const PRECACHE = __PRECACHE__;",
    'const CACHE = "fudge-app-" + VERSION;',
    "",
    'self.addEventListener("install", (e) => {',
    "    e.waitUntil((async () => {",
    "        const cache = await caches.open(CACHE);",
    "        await cache.addAll(PRECACHE);",
    "        await self.skipWaiting();",
    "    })());",
    "});",
    "",
    'self.addEventListener("activate", (e) => {',
    "    e.waitUntil((async () => {",
    "        for (const name of await caches.keys()) {",
    '            if (name !== CACHE && name.indexOf("fudge-app-") === 0) {',
    "                await caches.delete(name);",
    "            }",
    "        }",
    "        await self.clients.claim();",
    "    })());",
    "});",
    "",
    "// crossOriginIsolated requires these on the document response; _headers",
    "// only covers the network, so the worker carries them offline too",
    'const ISOLATION = {',
    '    "Cross-Origin-Opener-Policy": "same-origin",',
    '    "Cross-Origin-Embedder-Policy": "require-corp",',
    "};",
    "",
    "async function withHeaders(response) {",
    "    const headers = new Headers(response.headers);",
    "    for (const k in ISOLATION) headers.set(k, ISOLATION[k]);",
    "    return new Response(response.body, {",
    "        status: response.status,",
    "        statusText: response.statusText,",
    "        headers,",
    "    });",
    "}",
    "",
    "// navigations: network-first (updates land online), shell fallback",
    "// offline; the app is query-param routed, so /app?anything works",
    "async function navigate(request) {",
    "    const cache = await caches.open(CACHE);",
    "    try {",
    "        const res = await fetch(request);",
    '        if (res && res.ok) await cache.put("/app/index.html", res.clone());',
    "        return withHeaders(res);",
    "    } catch (err) {",
    '        const hit = await cache.match("/app/index.html");',
    "        if (hit) return withHeaders(hit);",
    '        return new Response("offline", { status: 503 });',
    "    }",
    "}",
    "",
    "// static: cache-first, filling at runtime for anything not precached",
    "async function asset(request) {",
    "    const cache = await caches.open(CACHE);",
    "    const hit = await cache.match(request);",
    "    if (hit) return withHeaders(hit);",
    "    const res = await fetch(request);",
    "    if (res && res.ok) cache.put(request, res.clone());",
    "    return withHeaders(res);",
    "}",
    "",
    'self.addEventListener("fetch", (e) => {',
    '    if (e.request.method !== "GET") return;',
    "    const url = new URL(e.request.url);",
    "    if (url.origin !== self.location.origin) return;",
    '    if (url.pathname === "/api/github-release") return;',
    '    if (e.request.mode === "navigate") {',
    "        e.respondWith(navigate(e.request));",
    "        return;",
    "    }",
    "    e.respondWith(asset(e.request));",
    "});",
].join("\n");

function pwaBuild(dir: URL, logger: { info: (msg: string) => void }): void {
    const root = dir.pathname.replace(/\/$/, "");
                const files: string[] = [];
                const want = (rel: string): boolean =>
                    rel === "app/index.html" ||
                    rel === "jsapi.js" ||
                    rel === "favicon.ico" ||
                    rel === "manifest.webmanifest" ||
                    rel === "pwa-icon.svg" ||
                    rel.startsWith("_astro/") ||
                    rel.startsWith("css/") ||
                    (rel.startsWith("modules/") &&
                        (rel.endsWith(".wasm") || rel.endsWith(".json")));
                const walk = (rel: string): void => {
                    const abs = rel ? join(root, rel) : root;
                    for (const f of readdirSync(abs)) {
                        const child = rel ? rel + "/" + f : f;
                        if (statSync(join(root, child)).isDirectory()) {
                            walk(child);
                        } else if (want(child)) {
                            files.push("/" + child);
                        }
                    }
                };
                walk("");

                // version = content fingerprint: the SW re-downloads only
                // when the app actually changed
                const hash = createHash("sha256");
                for (const f of files) {
                    hash.update(f);
                    hash.update(readFileSync(join(root, f.slice(1))));
                }
                const version = hash.digest("hex").slice(0, 16);

                writeFileSync(
                    join(root, "app-sw.js"),
                    SW_RUNTIME.replace("__VERSION__", JSON.stringify(version)).replace(
                        "__PRECACHE__",
                        JSON.stringify(files)
                    )
                );
                logger.info(`pwa: precached ${files.length} files (app-sw.js v${version})`);
}

export default defineConfig({
    site: "https://fudge.fm",
    integrations: [
        preact(),
        {
            name: "pak-pwa",
            hooks: {
                "astro:build:done": ({ dir, logger }) => pwaBuild(dir, logger),
            },
        },
    ],
    vite: {
        plugins: [crossOriginIsolation(), githubReleaseDev(), pakManifests(), pakModules(), pakJsapi()],
    },
});
