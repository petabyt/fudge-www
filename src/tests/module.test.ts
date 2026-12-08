import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Module, PakScreen } from "../backend/runtime.js";
import { localBridge, PAK_ERR } from "../backend/moduleBridge.js";
import { simBackend } from "../backend/sim.js";
import { WidgetType } from "../backend/libpak.js";
import { decodeWidget, MemIO, PakBtDevice, PakFileMetadata, PakModule, PakStorageInfo, writeSettingWidget } from "../backend/structs.js";
import { wasmBlobName, type PakModuleManifest } from "../backend/manifest.js";

const WASM_URL = new URL("../../modules/dummy.wasm", import.meta.url);

describe("current wasm ABI layouts", () => {
    it("reads callback pointers after the storage callback", () => {
        const mem = new MemIO(new WebAssembly.Memory({ initial: 1 }));
        for (let i = 0; i < PakModule.size / 4; i++) mem.setU32(32 + i * 4, i + 1);
        const mod = PakModule.read(mem, 32);
        assert.equal(mod.on_switch_storage_device, 14);
        assert.equal(mod.on_request_object_info, 17);
        assert.equal(mod.on_widget_updated, 20);
        assert.equal(mod.on_custom_command, 22);
    });

    it("packs Bluetooth boolean fields and aligns btclass", () => {
        const mem = new MemIO(new WebAssembly.Memory({ initial: 1 }));
        const device = { is_classic: 1, is_connected: 0, is_bonded: 1, name: "camera", mac_address: "aa:bb", btclass: 0x123456 };
        PakBtDevice.write(mem, 32, device);
        assert.equal(mem.u8(32 + 7), "c".charCodeAt(0));
        assert.equal(mem.u32(32 + 136), device.btclass);
        assert.deepEqual({ ...PakBtDevice.read(mem, 32) }, device);
    });

    it("decodes graph refresh and storage type at their new offsets", () => {
        const mem = new MemIO(new WebAssembly.Memory({ initial: 1 }));
        mem.setU32(32 + 12, WidgetType.Graph);
        mem.setU8(32 + 16, 1);
        mem.setU32(32 + 20, 160);
        mem.setU32(32 + 24, 168);
        mem.setU32(32 + 28, 2);
        mem.setU32(32 + 32, 176);
        mem.setBytes(160, new TextEncoder().encode("time\0"));
        mem.setBytes(168, new TextEncoder().encode("level\0"));
        mem.setU32(176, 12);
        mem.setU32(180, 34);
        assert.deepEqual(decodeWidget(mem, 32, "graph").graph, {
            add_refresh_button: true, x_axis_name: "time", y_axis_name: "level", values: [12, 34],
        });
        mem.setU32(256, 7);
        mem.setU32(260, 2);
        mem.setU32(264, 1);
        mem.setI64(272, 1000);
        mem.setI64(280, 400);
        assert.deepEqual({ ...PakStorageInfo.read(mem, 256) }, {
            n_files_root: 7, sorted_by: 2, type: 1, size_bytes: 1000n, used_bytes: 400n,
        });
    });
});

async function loadModule(setupOption?: string) {
    const bytes = readFileSync(WASM_URL);
    return Module.load(bytes, {
        setupOption,
        bridge: localBridge(simBackend()),
    });
}

describe("headless module flow (dummy.wasm + sim backend)", () => {
    it("instantiates every manifest-backed wasm module", async () => {
        const dir = new URL("../../modules/", import.meta.url);
        for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
            const manifest = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as PakModuleManifest;
            if (manifest.moduleType === "js") continue;
            manifest.id = file.slice(0, -5);
            const blob = wasmBlobName(manifest);
            const mod = await Module.load(readFileSync(new URL(blob, dir)), {
                bridge: localBridge(simBackend()),
            });
            assert.ok(mod, `${file}: ${blob}`);
        }
    });
    it("inits and connects via try_connect -> find_connection", async () => {
        const mod = await loadModule();
        assert.equal(mod.init(), 0);
        // dummy has no on_try_connect_bluetooth; the sim grants a device so
        // the missing callback reads as success - either way the CLI
        // semantics are: fall back when nonzero.
        let rc = mod.tryConnectBluetooth(1);
        if (rc !== 0) rc = mod.findConnection(1);
        assert.equal(rc, 0);
    });

    it("switches screens via on_switch_screen", async () => {
        const mod = await loadModule();
        mod.init();
        assert.equal(mod.switchScreen(PakScreen.NONE, PakScreen.DASHBOARD), 0);
    });

    it("advertises camera screens from init", async () => {
        const mod = await loadModule("camera");
        const screens: number[] = [];
        mod.on("screen", ({ screen, supported }) => {
            if (supported) screens.push(screen);
        });
        mod.init();
        assert.deepEqual(
            screens.slice().sort((a, b) => a - b),
            [
                PakScreen.DASHBOARD,
                PakScreen.FILE_GALLERY,
                PakScreen.FILE_VIEWER,
                PakScreen.LIVEVIEW,
                PakScreen.INTERVALOMETER,
            ].sort((a, b) => a - b)
        );
    });

    it("delivers widget events with decoded payloads", async () => {
        const mod = await loadModule("camera");
        const names: string[] = [];
        mod.on("widget", (w) => names.push(w.name));
        mod.init();
        assert.deepEqual(names.sort(), ["aperture", "bool", "button", "dropdown", "iso", "shutter-speed"]);
    });

    it("routes setWidgetValue into on_widget_updated", async () => {
        const mod = await loadModule("camera");
        mod.init();
        let propChanged = "";
        mod.on("log", ({ text }) => {
            if (text.startsWith("on_prop_changed")) propChanged = text;
        });
        assert.equal(
            mod.setWidgetValue({ name: "bool", type: WidgetType.Boolean, value: 1 }, 7),
            0
        );
        assert.match(propChanged, /bool/);
    });

    it("decodes the earbuds equalizer and passes bands back", async () => {
        const bytes = readFileSync(new URL("../../modules/cmfnothingaudio.wasm", import.meta.url));
        const mod = await Module.load(bytes, { bridge: localBridge(simBackend()) });
        type EqWidget = {
            name: string;
            equalizer?: {
                bands: { name: string; value: number; min: number; max: number }[];
            };
        };
        let eq: EqWidget | null = null;
        mod.on("widget", (w) => {
            if ((w as EqWidget).name === "equalizer") eq = w as EqWidget;
        });
        mod.init();
        assert.ok(eq, "eq widget registered");
        const eqW: EqWidget = eq;
        const bands = eqW.equalizer?.bands ?? [];
        assert.equal(bands.length, 4);
        assert.deepEqual(
            bands.map((b) => b.name),
            ["Midtones", "Treble", "Bass", "Mystery"]
        );
        // Exercise the outgoing representation without connecting a real device.
        const bandsOut = bands.map((b, i) => ({ ...b, value: i * 2 }));
        const mem = new MemIO(new WebAssembly.Memory({ initial: 1 }));
        let next = 128;
        const alloc = (size: number) => { const p = next; next += size; return p; };
        const allocStr = (s: string) => {
            const data = new TextEncoder().encode(s + "\0");
            const p = alloc(data.length);
            mem.setBytes(p, data);
            return p;
        };
        writeSettingWidget(mem, 32, { type: WidgetType.Equalizer, value: 0, bands: bandsOut }, allocStr, alloc);
        assert.deepEqual(decodeWidget(mem, 32, "equalizer").equalizer?.bands, bandsOut);
    });

    it("reads the current metadata created_date field", () => {
        const mem = new MemIO(new WebAssembly.Memory({ initial: 1 }));
        mem.setU32(32 + 28, 128);
        mem.setBytes(128, new TextEncoder().encode("2026-11-07\0"));
        const metadata = PakFileMetadata.read(mem, 32);
        assert.equal(mem.cstring(metadata.created_date), "2026-11-07");
    });

    it("runs custom commands through on_custom_command", async () => {
        const mod = await loadModule();
        mod.init();
        const logs: string[] = [];
        mod.on("log", ({ text }) => logs.push(text));
        assert.equal(mod.customCommand(["help"]), 0);
        assert.ok(logs.some((l) => l.includes("Foo fighters")));
    });

    it("honours job cancellation (setup=slow)", async () => {
        const mod = await loadModule("slow");
        mod.init();
        mod.cancelJob(3);
        const t0 = Date.now();
        assert.equal(mod.findConnection(3), PAK_ERR.CANCELLED);
        assert.ok(Date.now() - t0 < 1000);
    });
});
