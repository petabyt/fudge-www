import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadExternalManifest, moduleWasmUrl, moduleWasmFallbackUrl } from "../backend/externalManifest.js";
import { fetchWasm } from "../backend/wasmFetch.js";
import { findGroup, groupTargets, targetTransports, type PakModuleManifest } from "../backend/manifest.js";
import { PakTransport } from "../backend/libpak.js";

const url = "https://example.test/releases/libfuji.json";
const fixture = {
    name: "libfuji", moduleType: "so", modulePath: "libfuji.so",
    targets: [{ company: "Fujifilm", deviceType: "professional-camera", usbFilters: [{ vid: "0x04CB" }] }],
};

describe("external manifests", () => {
    it("loads a separate source, resolves its blob relative to the requested URL, and preserves duplicates", async () => {
        const original = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify(fixture));
        try {
            const external = await loadExternalManifest(url);
            const builtin = { ...fixture, id: "libfuji" } as PakModuleManifest;
            assert.equal(moduleWasmUrl(external, "/"), "https://example.test/releases/fuji.wasm");
            assert.equal(moduleWasmFallbackUrl(external), "https://example.test/releases/libfuji.wasm");
            assert.equal(moduleWasmUrl(builtin, "/"), "/modules/fuji.wasm");
            assert.equal(moduleWasmFallbackUrl(builtin), undefined);
            assert.equal(external.id, (await loadExternalManifest(url)).id);
            const groups = groupTargets([external, builtin]);
            assert.equal(groups.length, 2);
            assert.equal(groups[0].source, external.id);
            assert.equal(findGroup([external, builtin], "Fujifilm", "professional-camera")?.members[0].manifest.id, "libfuji");
            assert.equal(findGroup([external, builtin], "Fujifilm", "professional-camera", external.id)?.members[0].manifest.id, external.id);
            assert.deepEqual(targetTransports(external.targets![0]), [PakTransport.USB]);
        } finally {
            globalThis.fetch = original;
        }
    });

    it("tries the alternate wasm only on 404", async () => {
        const original = globalThis.fetch;
        const calls: string[] = [];
        try {
            globalThis.fetch = async (input) => {
                calls.push(String(input));
                return calls.length === 1 ? new Response(null, { status: 404 }) : new Response(new Uint8Array([1, 2]));
            };
            const result = await fetchWasm("fuji.wasm", "libfuji.wasm");
            assert.deepEqual(calls, ["fuji.wasm", "libfuji.wasm"]);
            assert.equal(result.url, "libfuji.wasm");
            assert.deepEqual([...result.bytes], [1, 2]);
            calls.length = 0;
            globalThis.fetch = async (input) => { calls.push(String(input)); return new Response(null, { status: 500 }); };
            await assert.rejects(fetchWasm("fuji.wasm", "libfuji.wasm"), /500/);
            assert.deepEqual(calls, ["fuji.wasm"]);
        } finally {
            globalThis.fetch = original;
        }
    });

    it("rejects insecure URLs, HTTP errors, and malformed manifests", async () => {
        await assert.rejects(loadExternalManifest("http://example.test/module.json"));
        const original = globalThis.fetch;
        try {
            globalThis.fetch = async () => new Response("missing", { status: 404 });
            await assert.rejects(loadExternalManifest(url), /404/);
            globalThis.fetch = async () => new Response(JSON.stringify({ name: "invalid" }));
            await assert.rejects(loadExternalManifest(url), /targets/);
        } finally {
            globalThis.fetch = original;
        }
    });
});
