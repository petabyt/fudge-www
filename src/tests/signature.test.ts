import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifyModuleSignature } from "../backend/signature.js";

/** Node 20+ ships WebCrypto globally — the same implementation the worker
 * uses, so the verdicts exercise the real code path. */
const crypto = globalThis.crypto.subtle;

async function makeKey(): Promise<CryptoKeyPair> {
    return (await crypto.generateKey(
        { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
        true,
        ["sign", "verify"]
    )) as CryptoKeyPair;
}

function b64(bytes: ArrayBuffer | Uint8Array): string {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bin = "";
    for (const b of view) bin += String.fromCharCode(b);
    return btoa(bin);
}

const BLOB = new TextEncoder().encode("fake module bytes");

describe("verifyModuleSignature", () => {
    it("accepts a correct signature", async () => {
        const { privateKey, publicKey } = await makeKey();
        const sig = await crypto.sign(
            { name: "RSASSA-PKCS1-v1_5" },
            privateKey,
            BLOB
        );
        const spki = b64(await crypto.exportKey("spki", publicKey));
        const verdict = await verifyModuleSignature(
            BLOB,
            { alg: "RS256", key: spki, value: b64(sig) },
            spki
        );
        assert.equal(verdict, "ok");
    });

    it("rejects a valid signature whose key isn't pinned", async () => {
        const { privateKey, publicKey } = await makeKey();
        const sig = await crypto.sign(
            { name: "RSASSA-PKCS1-v1_5" },
            privateKey,
            BLOB
        );
        const spki = b64(await crypto.exportKey("spki", publicKey));
        const verdict = await verifyModuleSignature(BLOB, {
            alg: "RS256",
            key: spki,
            value: b64(sig),
        });
        assert.equal(verdict, "invalid");
    });

    it("rejects tampered bytes", async () => {
        const { privateKey, publicKey } = await makeKey();
        const sig = await crypto.sign(
            { name: "RSASSA-PKCS1-v1_5" },
            privateKey,
            BLOB
        );
        const spki = b64(await crypto.exportKey("spki", publicKey));
        const tampered = BLOB.slice();
        tampered[0] ^= 0xff;
        const verdict = await verifyModuleSignature(
            tampered,
            { alg: "RS256", key: spki, value: b64(sig) },
            spki
        );
        assert.equal(verdict, "invalid");
    });

    it("reports missing and malformed fields", async () => {
        assert.equal(await verifyModuleSignature(BLOB, undefined), "missing");
        assert.equal(
            await verifyModuleSignature(BLOB, { alg: "RS256", key: "", value: "" }),
            "missing"
        );
        assert.equal(
            await verifyModuleSignature(BLOB, {
                alg: "PS256",
                key: b64(new Uint8Array([4, 0])),
                value: b64(new Uint8Array([1, 2, 3])),
            }),
            "invalid"
        );
    });
});
