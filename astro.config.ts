import { defineConfig } from "astro/config";
import preact from "@astrojs/preact";
import type { Plugin } from "vite";
import {
    cpSync,
    createReadStream,
    existsSync,
    readdirSync,
    readFileSync,
    statSync,
} from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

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

export default defineConfig({
    site: "https://fudge.fm",
    integrations: [preact()],
    vite: {
        plugins: [crossOriginIsolation(), pakManifests(), pakModules(), pakJsapi()],
    },
});
