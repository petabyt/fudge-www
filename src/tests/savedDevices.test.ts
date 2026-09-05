import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    SavedDeviceStore,
    base64Encode,
    base64Decode,
    type StorageLike,
} from "../backend/savedDevices.js";

function fakeStorage(): StorageLike & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
        data,
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
        removeItem: (k) => void data.delete(k),
    };
}

describe("SavedDeviceStore", () => {
    it("base64 round-trips arbitrary bytes", () => {
        const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
        assert.deepEqual([...base64Decode(base64Encode(bytes))], [...bytes]);
    });

    it("upsert adds, replaces by deviceId, and persists to storage", () => {
        const s = fakeStorage();
        const store = new SavedDeviceStore(s);
        store.upsert("m", { uniqueId: "u1", name: "X-T30", aux: null, deviceId: "dev:a", manifestId: "m", targetIndex: 0, transport: 1 });
        store.upsert("m", { uniqueId: "u2", name: "X-T5", aux: "AAEC", deviceId: "dev:b", manifestId: "m", targetIndex: 0, transport: 1 });
        store.upsert("m", { uniqueId: "u1b", name: "X-T30 v2", aux: null, deviceId: "dev:a", manifestId: "m", targetIndex: 0, transport: 1 });
        const list = store.list("m");
        assert.equal(list.length, 2);
        assert.equal(list[0].deviceId, "dev:a");
        assert.equal(list[0].uniqueId, "u1b");
        // persisted form decodes back
        const raw = JSON.parse(s.data.get("pak-saved:m")!) as {
            aux: string | null;
            transport: number;
        }[];
        assert.equal(raw[1].aux, "AAEC");
        assert.equal(raw[1].transport, 1);
    });

    it("remove drops the entry and clears storage when empty", () => {
        const s = fakeStorage();
        const store = new SavedDeviceStore(s);
        store.upsert("m", { uniqueId: "u1", name: "X", aux: null, deviceId: "dev:a", manifestId: "m", targetIndex: 0, transport: 1 });
        store.remove("m", "dev:a");
        assert.deepEqual(store.list("m"), []);
        assert.equal(s.data.has("pak-saved:m"), false);
    });

    it("records are scoped per manifest", () => {
        const store = new SavedDeviceStore(fakeStorage());
        store.upsert("fuji", { uniqueId: "u1", name: "X-T5", aux: null, deviceId: "dev:a", manifestId: "fuji", targetIndex: 0, transport: 1 });
        assert.deepEqual(store.list("sony"), []);
        assert.equal(store.list("fuji").length, 1);
    });

    it("saveManual makes a random unique id with null aux", () => {
        const store = new SavedDeviceStore(fakeStorage());
        store.saveManual("m", "X-E4", "dev:a", 0, 1);
        const [d] = store.list("m");
        assert.equal(d.name, "X-E4");
        assert.equal(d.aux, null);
        assert.equal(d.transport, 1);
        assert.match(d.uniqueId, /^[0-9a-f-]{36}$/);
    });

    it("missing/null storage degrades to session-local caching", () => {
        const store = new SavedDeviceStore(null);
        store.upsert("m", { uniqueId: "u1", name: "X", aux: null, deviceId: "dev:a", manifestId: "m", targetIndex: 0, transport: 1 });
        assert.equal(store.list("m").length, 1);
        const fresh = new SavedDeviceStore(null);
        assert.deepEqual(fresh.list("m"), []);
    });
});
