import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { radioForFilter, SPP_UUID } from "../backend/manifest.js";

describe("radioForFilter", () => {
    it("routes classic:true to Web Serial when available", () => {
        assert.equal(
            radioForFilter({
                serviceUuids: ["aeac4a03-dff5-498f-843a-34487cf133eb"],
                classic: true,
                hasBle: true,
                hasSerial: true,
            }),
            "classic"
        );
    });

    it("routes SPP UUID to Web Serial even without classic flag", () => {
        assert.equal(
            radioForFilter({
                serviceUuids: [SPP_UUID],
                hasBle: true,
                hasSerial: true,
            }),
            "classic"
        );
    });

    it("routes BLE name/service filters to Web Bluetooth", () => {
        assert.equal(
            radioForFilter({
                serviceUuids: ["180f"],
                hasBle: true,
                hasSerial: true,
            }),
            "ble"
        );
    });

    it("does not fall back to serial for a BLE-only target when BLE is missing", () => {
        assert.equal(
            radioForFilter({
                serviceUuids: ["180f"],
                hasBle: false,
                hasSerial: true,
            }),
            "none"
        );
    });

    it("returns none when neither radio exists", () => {
        assert.equal(
            radioForFilter({
                serviceUuids: [SPP_UUID],
                classic: true,
                hasBle: false,
                hasSerial: false,
            }),
            "none"
        );
    });
});
