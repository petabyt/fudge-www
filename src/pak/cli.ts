import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "./runtime.js";
import { localBridge } from "./moduleBridge.js";
import { simBackend } from "./sim.js";

// Resolve relative to this file so the CLI works from any CWD.
const MODULES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "modules");

interface CliArgs {
    wasmPath?: string;
    setupOption?: string;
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
        } else if (!a.startsWith("--")) {
            args.wasmPath = a;
        }
    }
    const found = discoverWasm();
    args.wasmPath ??= found ?? undefined;
    return args;
}

async function main(): Promise<number> {
    const args = parseArgs(process.argv.slice(2));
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
        bridge: localBridge(simBackend()),
    });
    mod.on("log", ({ source, text }) => console.log(`[${source}] ${text}`));
    mod.on("property", ({ key, value }) => console.log(`[property] ${key} = ${value}`));
    mod.on("screen", ({ screen, supported }) =>
        console.log(`[screen] ${screen} ${supported ? "enabled" : "disabled"}`)
    );
    mod.on("widget", (w) => console.log(`[widget]`, JSON.stringify(w)));
    mod.on("storage", (s) => console.log(`[storage]`, JSON.stringify(s)));
    mod.on("tickInterval", ({ us }) => console.log(`[tick-interval] ${us}us`));
    mod.on("progress", ({ job, percent }) =>
        console.log(`[progress] job=${job} ${percent}%`)
    );
    mod.on("fileMetadata", (m) => console.log(`[file-meta]`, JSON.stringify(m)));
    mod.on("fileChunk", (c) =>
        console.log(
            `[file-chunk] index=${c.index} offset=${c.offset} len=${c.bytes.length}` +
                (c.done ? " DONE" : "")
        )
    );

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

main()
    .then((code) => process.exit(code))
    .catch((err) => {
        console.error("[pak] fatal:", err);
        process.exit(1);
    });
