import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "./runtime.js";
import { localBridge, PAK_ERR } from "./moduleBridge.js";
import { simBackend } from "./sim.js";
import {
    wasmBlobName,
    type PakModuleManifest,
} from "./manifest.js";

// Resolve relative to this file so the CLI works from any CWD.
const MODULES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "modules");

interface CliArgs {
    wasmPath?: string;
    setupOption?: string;
    all?: boolean;
}

/** First *.wasm found in MODULES_DIR, if any. */
function discoverWasm(): string | null {
    try {
        const files = readdirSync(MODULES_DIR)
            .filter((f) => f.endsWith(".wasm"))
            .sort();
        return files.length ? join(MODULES_DIR, files[0]) : null;
    } catch {
        return null;
    }
}

function parseArgs(argv: string[]): CliArgs {
    const args: CliArgs = {};
    for (const a of argv) {
        if (a.startsWith("--setup=")) {
            args.setupOption = a.slice("--setup=".length);
        } else if (a === "--all") {
            args.all = true;
        } else if (!a.startsWith("--")) {
            args.wasmPath = a;
        }
    }
    if (!args.all) {
        const found = discoverWasm();
        args.wasmPath ??= found ?? undefined;
    }
    return args;
}

function wireModuleEvents(mod: Module, id: string): void {
    const tag = id ? `[${id}] ` : "";
    mod.on("log", ({ source, text }) => console.log(`${tag}[${source}] ${text}`));
    mod.on("property", ({ key, value }) =>
        console.log(`${tag}[property] ${key} = ${value}`)
    );
    mod.on("screen", ({ screen, supported }) =>
        console.log(`${tag}[screen] ${screen} ${supported ? "enabled" : "disabled"}`)
    );
    mod.on("widget", (w) => console.log(`${tag}[widget]`, JSON.stringify(w)));
    mod.on("storage", (s) => console.log(`${tag}[storage]`, JSON.stringify(s)));
    mod.on("tickInterval", ({ us }) => console.log(`${tag}[tick-interval] ${us}us`));
    mod.on("progress", ({ job, percent }) =>
        console.log(`${tag}[progress] job=${job} ${percent}%`)
    );
    mod.on("fileMetadata", (m) => console.log(`${tag}[file-meta]`, JSON.stringify(m)));
    mod.on("fileChunk", (c) =>
        console.log(
            `${tag}[file-chunk] index=${c.index} offset=${c.offset} len=${c.bytes.length}` +
                (c.done ? " DONE" : "")
        )
    );
}

/** Tolerant lifecycle step: unimplemented (NULL handler or rc -6) is fine. */
function runLifecycle(mod: Module, label: string, id: string): number | null {
    if (!mod.hasCallback(label)) {
        console.log(`[${id}] ${label}() unimplemented (NULL handler)`);
        return null;
    }
    const rc = label === "init" ? mod.init() : mod.free_module();
    if (rc === PAK_ERR.UNIMPLEMENTED) {
        console.log(`[${id}] ${label}() -> ${rc} (unimplemented)`);
        return null;
    }
    console.log(`[${id}] ${label}() -> ${rc}`);
    return rc;
}

/** Load + init + free every wasm module in modules/ and report the table.
 * JS manifests are skipped; missing blobs and failing lifecycles count as
 * failures. Exit 0 only when nothing failed. */
async function runAll(): Promise<number> {
    const manifests = readdirSync(MODULES_DIR)
        .filter((f) => f.endsWith(".json"))
        .sort();
    let failures = 0;

    for (const file of manifests) {
        const id = file.replace(/\.json$/, "");
        let m: PakModuleManifest;
        try {
            m = JSON.parse(readFileSync(join(MODULES_DIR, file), "utf8"));
            m.id = id;
        } catch (e) {
            console.log(`[fail] ${id}: bad manifest JSON (${String(e)})`);
            failures++;
            continue;
        }

        if (m.moduleType === "js") {
            console.log(`[skip] ${id} (${m.name}): JS module (Android app)`);
            continue;
        }

        const blob = wasmBlobName(m);
        const path = join(MODULES_DIR, blob);
        let bytes: Uint8Array;
        try {
            bytes = readFileSync(path);
        } catch {
            console.log(`[missing] ${id}: ${blob} not found`);
            failures++;
            continue;
        }

        try {
            const mod = await Module.load(bytes, {
                bridge: localBridge(simBackend()),
                clientName: "pak-cli",
            });
            wireModuleEvents(mod, id);
            const rcInit = runLifecycle(mod, "init", id);
            runLifecycle(mod, "free", id);
            if (rcInit !== null && rcInit !== 0) {
                console.log(`[fail] ${id}: init rc ${rcInit}`);
                failures++;
            } else {
                console.log(`[ok] ${id} (${blob}, ${bytes.length} bytes)`);
            }
        } catch (e) {
            console.log(`[fail] ${id}: ${String((e as Error)?.message ?? e)}`);
            failures++;
        }
    }

    console.log(
        failures
            ? `[pak] ${failures} module(s) failed`
            : "[pak] all modules OK"
    );
    return failures ? 1 : 0;
}

async function runSingle(args: CliArgs): Promise<number> {
    if (!args.wasmPath) {
        console.error(`error: no .wasm found in ${MODULES_DIR} (pass a path as argument)`);
        return 1;
    }

    let bytes: Uint8Array;
    try {
        bytes = readFileSync(args.wasmPath);
    } catch {
        console.error(`error: cannot read ${args.wasmPath}`);
        return 1;
    }

    console.log(`[pak] loading ${args.wasmPath} (${bytes.length} bytes)`);

    const mod = await Module.load(bytes, {
        setupOption: args.setupOption,
        clientName: "pak-cli",
        bridge: localBridge(simBackend()),
    });
    wireModuleEvents(mod, "");

    const rcInit = mod.init();
    console.log(`[pak] init() -> ${rcInit}`);

    let rcConn = mod.tryConnectBluetooth(1);
    console.log(`[pak] tryConnectBluetooth(job=1) -> ${rcConn}`);
    if (rcConn !== 0) {
        rcConn = mod.findConnection(1);
        console.log(`[pak] on_find_connection(job=1) -> ${rcConn}`);
    }
    if (rcConn === 0) {
        mod.idleTick(1_000_000);
    }

    const rcTest = mod.runTest(1);
    console.log(`[pak] on_run_test(job=1) -> ${rcTest}`);

    return rcInit === 0 && rcTest === 0 ? 0 : 1;
}

async function main(): Promise<number> {
    const args = parseArgs(process.argv.slice(2));
    return args.all ? runAll() : runSingle(args);
}

main()
    .then((code) => process.exit(code))
    .catch((err) => {
        console.error("[pak] fatal:", err);
        process.exit(1);
    });
