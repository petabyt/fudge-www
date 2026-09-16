/** Module blob signature verification (RSASSA-PKCS1-v1_5 + SHA-256, "RS256").
 * Signatures are advisory (log-only) — this returns a verdict instead of
 * throwing so the caller can decide what to surface. The public key is
 * embedded in the manifest next to the signature; the master key lives with
 * the maintainer (see tools/sign.sh). */

export interface ModuleSignature {
    alg: string;
    /** base64 (SPKI DER) public key */
    key: string;
    /** base64 signature over the raw blob bytes */
    value: string;
}

export type SignatureVerdict = "ok" | "missing" | "invalid";

const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** The maintainer's pinned public key (SPKI DER, base64 — same encoding the
 * manifests embed). Manifests embedding a different key are rejected even
 * though verification is log-only, so a swapped blob+manifest+key still
 * reports invalid. Rotation = replace this constant and ship a release. */
export const PINNED_KEY =
    "MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAv9fY9LNHm55VY0tdttPAYeQu3PuhKN/lYIYCAwGSGJ2ewUyDaFdFg7eM5aKd0qsDuXitW4J7FUdK0C84/NLtnGV1YUCa9R/ycjynCl07EsMsvHwH1wF2/zjBCCLUeY1i+6DcnZr2ljDUDwkLRoGUwK9P4PfawIqvdW+0Dr7fbAmoPKNA6aoUJ3+84jeBHy+B8jhBNmXhcd9TGPfTjiauRvl4rObShK+LwID9a1C1WaiyWMxAkru8bm0W6VJqOQISj8eMY8jGu7IlXzd5EhwPoFnSpAVq23eLAElXSnSThvDD1fT7n32DC4K2GGvaObLwg7HAvhztsFxrIFf6bDoR7nkg0rT+gJ9WCDwsdsA91tnQ0G8EX29+C7ZeBJrbDSuW2nLjRhHtU+dKUKTBqBCTjB7WpN/fyPEWqW4tMRKwNwab6JFs/5jBEg2/LubTIuSrQr5KoLU4ejyqA6OSpB6iKcF2lgHrngmTsFmW5lnjYn9iG8KW6eHm5JbEN1m37aA1AgMBAAE=";

function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export async function verifyModuleSignature(
    bytes: Uint8Array<ArrayBuffer>,
    sig: ModuleSignature | undefined,
    /** Defaults to the maintainer's pin; tests inject their own. */
    pinnedKey: string = PINNED_KEY
): Promise<SignatureVerdict> {
    if (!sig || !sig.key || !sig.value) return "missing";
    try {
        if (sig.alg !== "RS256") return "invalid";
        // trust anchor: the manifest must embed the maintainer's key
        if (sig.key !== pinnedKey) return "invalid";
        const key = await crypto.subtle.importKey(
            "spki",
            base64Bytes(sig.key),
            ALG,
            false,
            ["verify"]
        );
        const ok = await crypto.subtle.verify(
            ALG.name,
            key,
            base64Bytes(sig.value),
            bytes
        );
        return ok ? "ok" : "invalid";
    } catch {
        return "invalid";
    }
}
