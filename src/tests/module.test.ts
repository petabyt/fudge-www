import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Module, PakScreen } from "../backend/runtime.js";
import { localBridge, PAK_ERR } from "../backend/moduleBridge.js";
import { simBackend } from "../backend/sim.js";
import { WidgetType } from "../backend/libpak.js";

const WASM_URL = new URL("../../modules/dummy.wasm", import.meta.url);

async function loadModule(setupOption?: string) {
    const bytes = readFileSync(WASM_URL);
    return Module.load(bytes, {
        setupOption,
        bridge: localBridge(simBackend()),
    });
}

describe("headless module flow (dummy.wasm + sim backend)", () => {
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
        assert.deepEqual(names.sort(), ["bool", "button", "dropdown"]);
    });

    it("routes setWidgetValue into on_setting_changed", async () => {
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
        const mod = await loadModule("earbuds");
        type EqWidget = {
            name: string;
            equalizer?: {
                bands: { name: string; value: number; min: number; max: number }[];
            };
        };
        let eq: EqWidget | null = null;
        mod.on("widget", (w) => {
            if ((w as EqWidget).name === "eq") eq = w as EqWidget;
        });
        mod.init();
        assert.ok(eq, "eq widget registered");
        const eqW: EqWidget = eq;
        const bands = eqW.equalizer?.bands ?? [];
        assert.equal(bands.length, 5);
        assert.deepEqual(
            bands.map((b) => b.name),
            ["60", "250", "1k", "4k", "12k"]
        );
        // band drag: full array rides into on_setting_changed
        const logs: string[] = [];
        mod.on("log", ({ text }) => logs.push(text));
        const bandsOut = bands.map((b, i) => ({ ...b, value: i * 2 }));
        assert.equal(
            mod.setWidgetValue(
                { name: "eq", type: WidgetType.Equalizer, value: 0, bands: bandsOut },
                7
            ),
            0
        );
        for (let i = 0; i < bandsOut.length; i++) {
            assert.ok(
                logs.some((l) => l.includes(`eq band ${bandsOut[i].name} = ${i * 2}`)),
                `band ${bandsOut[i].name} not logged`
            );
        }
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
