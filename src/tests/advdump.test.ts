import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { jqQuote, parseBluezDump } from "../backend/advdump.js";
import { mfrEntriesFromAdvertisement } from "../backend/manifest.js";

const TREE = {
    type: 8,
    data: [
        {
            "/org/bluez/hci0": {
                "org.bluez.Adapter1": { Address: { type: "s", data: "00:11:22:33:44:55" } },
            },
            "/org/bluez/hci0/dev_A1": {
                "org.bluez.Device1": {
                    Name: { type: "s", data: "757EX-T30-757E" },
                    UUIDs: {
                        type: "as",
                        data: [
                            "af854c2e-b214-458e-97e2-912c4ecf2cb8",
                            "00001800-0000-1000-8000-00805f9b34fb",
                        ],
                    },
                    ManufacturerData: {
                        type: "a{qv}",
                        data: { 1240: { type: "ay", data: [2, 10, 20, 30, 40] } },
                    },
                    ServiceData: {
                        type: "a{sv}",
                        data: {
                            "117c4142-edd4-4c77-8696-dd18eebb770a": {
                                type: "ay",
                                data: [1],
                            },
                        },
                    },
                },
            },
            "/org/bluez/hci0/dev_B2": {
                "org.bluez.Device1": {
                    Name: { type: "s", data: "GR III" },
                    ManufacturerData: {
                        type: "a{qv}",
                        data: { 9999: { type: "ay", data: [7] } },
                    },
                },
            },
        },
    ],
};

describe("parseBluezDump", () => {
    it("extracts a named device from a full busctl dump", () => {
        const d = parseBluezDump(JSON.stringify(TREE), "757EX-T30-757E");
        assert.equal(d.name, "757EX-T30-757E");
        assert.deepEqual(d.mfr, [
            { companyId: 1240, bytes: new Uint8Array([2, 10, 20, 30, 40]) },
        ]);
        assert.deepEqual(d.uuids, [
            "af854c2e-b214-458e-97e2-912c4ecf2cb8",
            "00001800-0000-1000-8000-00805f9b34fb",
            "117c4142-edd4-4c77-8696-dd18eebb770a",
        ]);
    });

    it("accepts a jq-filtered single-device paste", () => {
        const filtered = TREE.data[0]["/org/bluez/hci0/dev_A1"];
        const d = parseBluezDump(JSON.stringify(filtered));
        assert.equal(d.name, "757EX-T30-757E");
        assert.equal(d.mfr.length, 1);
    });

    it("reads plain (non-variant-wrapped) values too", () => {
        const d = parseBluezDump(
            JSON.stringify({
                "/dev_X": {
                    "org.bluez.Device1": {
                        Name: "Plain",
                        ManufacturerData: { 1240: [9, 8] },
                    },
                },
            })
        );
        assert.deepEqual(d.mfr, [{ companyId: 1240, bytes: new Uint8Array([9, 8]) }]);
        assert.equal(d.bonded, false);
        assert.equal(d.connected, false);
    });

    it("parses Bonded / Connected flags", () => {
        const d = parseBluezDump(
            JSON.stringify({
                "/dev_X": {
                    "org.bluez.Device1": {
                        Name: "X-T5",
                        Bonded: { type: "b", data: true },
                        Connected: { type: "b", data: true },
                        ManufacturerData: {
                            type: "a{qv}",
                            data: { 1240: { type: "ay", data: [1, 49, 50] } },
                        },
                    },
                },
            })
        );
        assert.equal(d.bonded, true);
        assert.equal(d.connected, true);
        assert.deepEqual(d.mfr, [{ companyId: 1240, bytes: new Uint8Array([1, 49, 50]) }]);
    });

    it("skips empty mfr payloads and errors on ambiguous pastes", () => {
        const d = parseBluezDump(
            JSON.stringify({
                "/dev_X": {
                    "org.bluez.Device1": {
                        Name: "X",
                        ManufacturerData: { 1240: [] },
                    },
                },
            })
        );
        assert.deepEqual(d.mfr, []);
        assert.throws(
            () => parseBluezDump(JSON.stringify(TREE)),
            /757EX-T30-757E, GR III/
        );
    });

    it("rejects non-JSON and device-less pastes", () => {
        assert.throws(() => parseBluezDump("busctl: hmm"), /not valid JSON/);
        assert.throws(
            () => parseBluezDump(JSON.stringify({ "/": { "org.bluez.Adapter1": {} } })),
            /no org.bluez.Device1/
        );
    });

    it("quotes names as jq double-quoted strings", () => {
        assert.equal(jqQuote("GR III"), `"GR III"`);
        assert.equal(jqQuote('it"s'), `"it\\"s"`);
        assert.equal(jqQuote("a\\b"), `"a\\\\b"`);
    });

    it("mfrEntriesFromAdvertisement accepts ArrayBuffer values", () => {
        const map = new Map<number, DataView | ArrayBuffer>([
            [0x04d8, new Uint8Array([0x02, 1, 2, 3, 4]).buffer],
        ]);
        assert.deepEqual(mfrEntriesFromAdvertisement(map), [
            { companyId: 0x04d8, bytes: new Uint8Array([0x02, 1, 2, 3, 4]) },
        ]);
    });
});
