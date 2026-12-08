import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { githubReleaseFetchUrl, githubReleaseUrl, proxyGithubRelease } from "../backend/githubReleaseProxy.js";
import { moduleWasmUrl, moduleWasmFallbackUrl } from "../backend/externalManifest.js";

const asset = "https://github.com/petabyt/libfuji/releases/download/latest/libfuji.json";
const request = (url: string, method = "GET") => new Request(`https://fudge.fm/api/github-release?${new URLSearchParams({ url })}`, { method });

describe("GitHub release proxy", () => {
    it("only routes valid public release asset URLs through the proxy", () => {
        assert.ok(githubReleaseUrl(asset));
        assert.match(githubReleaseFetchUrl(asset), /^\/api\/github-release\?url=/);
        const blobUrl = moduleWasmUrl({ id: "external", name: "libfuji", modulePath: "libfuji.so", externalUrl: asset }, "/");
        assert.equal(new URL(blobUrl, "https://fudge.fm").searchParams.get("url"), "https://github.com/petabyt/libfuji/releases/download/latest/fuji.wasm");
        const fallback = moduleWasmFallbackUrl({ id: "external", name: "libfuji", modulePath: "libfuji.so", externalUrl: asset });
        assert.equal(new URL(fallback!, "https://fudge.fm").searchParams.get("url"), "https://github.com/petabyt/libfuji/releases/download/latest/libfuji.wasm");
        for (const bad of [
            "http://github.com/petabyt/libfuji/releases/download/latest/a.json",
            "https://github.com.evil.test/petabyt/libfuji/releases/download/latest/a.json",
            "https://github.com/petabyt/libfuji/releases/download/latest/a.json?token=x",
            "https://github.com/petabyt/libfuji/releases/download/latest/a.zip",
            "https://github.com/petabyt/libfuji/raw/main/a.json",
        ]) assert.equal(githubReleaseUrl(bad), null, bad);
        assert.equal(githubReleaseFetchUrl("https://s1.danielc.dev/filedump/fuji.wasm"), "https://s1.danielc.dev/filedump/fuji.wasm");
    });

    it("follows only approved redirects without forwarding caller headers", async () => {
        const calls: string[] = [];
        const fake: typeof fetch = async (input, init) => {
            calls.push(String(input));
            assert.equal(init?.redirect, "manual");
            assert.equal(init?.credentials, "omit");
            assert.equal(init?.headers, undefined);
            return calls.length === 1
                ? new Response(null, { status: 302, headers: { location: "https://release-assets.githubusercontent.com/asset?sig=abc" } })
                : new Response('{"ok":true}');
        };
        const response = await proxyGithubRelease(request(asset), fake);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), '{"ok":true}');
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("content-type"), "application/json");
        assert.equal(calls.length, 2);
    });

    it("rejects bad URLs, methods, redirects, and oversized streams", async () => {
        assert.equal((await proxyGithubRelease(request("https://127.0.0.1/a.json"))).status, 400);
        assert.equal((await proxyGithubRelease(request(asset, "POST"))).status, 405);
        const redirect: typeof fetch = async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
        assert.equal((await proxyGithubRelease(request(asset), redirect)).status, 502);
        const oversized: typeof fetch = async () => new Response(new Uint8Array(1024 * 1024 + 1));
        assert.equal((await proxyGithubRelease(request(asset), oversized)).status, 413);
    });
});
