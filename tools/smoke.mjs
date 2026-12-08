/** Headless smoke test: builds are served via `astro preview`, then
 * lightpanda (headless browser) fetches pages and we assert the rendered
 * output. Lightpanda has no Web Bluetooth/Serial/USB and no COOP/COEP
 * isolation, so the /app support panel must render (the quick check finds
 * every radio missing) — that is an assertion, not a limitation to hide.
 *
 * Usage: node tools/smoke.mjs [--base URL] [--port N]
 * The preview server is spawned, used, and killed here. */

import { spawn, execSync } from "node:child_process";
import { readFileSync, existsSync, openSync } from "node:fs";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

const PORT = Number(arg("--port", 4322));
const BASE = arg("--base", `http://127.0.0.1:${PORT}`);
const LIGHTPANDA =
    process.env.LIGHTPANDA ||
    (existsSync("/root/.local/bin/lightpanda")
        ? "/root/.local/bin/lightpanda"
        : "lightpanda");

const results = [];
function assert(name, ok, detail = "") {
    results.push({ name, ok });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function lightpandaFetch(url, extra = []) {
    const out = execSync(
        [LIGHTPANDA, "fetch", url, "--dump", "html", "--json", ...extra].join(" "),
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    // lightpanda logs config notes on stdout before the JSON — take the last line
    const line = out.trim().split("\n").pop();
    return JSON.parse(line);
}

async function waitForServer(url, tries = 120) {
    for (let i = 0; i < tries; i++) {
        try {
            const res = await fetch(url);
            if (res.ok || res.status === 404) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(
        `preview server never came up at ${url} — log:\n` +
            readFileSync(PREVIEW_LOG, "utf8").slice(-2000)
    );
}

const ASTRO = ["node_modules/astro/bin/astro.mjs"];

function astroPreviewStop() {
    // astro 7 preview runs as a background daemon — its own stop command is
    // the graceful path; the SIGKILL below is only a fallback.
    try {
        execSync(
            [process.execPath, ...ASTRO, "preview", "stop"].join(" "),
            { stdio: "ignore" }
        );
    } catch {}
}

const PREVIEW_LOG = "/tmp/fudge-smoke-preview.log";
astroPreviewStop();
const preview = spawn(
    process.execPath,
    [...ASTRO, "preview", "--host", "127.0.0.1", "--port", String(PORT)],
    {
        cwd: new URL("..", import.meta.url).pathname,
        stdio: ["ignore", openSync(PREVIEW_LOG, "w"), openSync(PREVIEW_LOG, "a")],
        detached: true,
    }
);

try {
    await waitForServer(BASE);

    // 1. /app: app frame + sidebar render
    const app = lightpandaFetch(`${BASE}/app`);
    assert(
        "/app renders the app frame and sidebar",
        app.http_status === 200 &&
            app.content.includes("app-shell") &&
            app.content.includes("app-side-brand")
    );

    // 2. /app: the detection-driven support panel renders and reflects the
    // browser — lightpanda isn't a secure context (no loopback rule) and has
    // no device radios, so either the HTTPS advice or missing-API rows show
    const panelOk =
        app.content.includes("app-support") &&
        (app.content.includes("device APIs are unavailable") ||
            app.content.includes("is not available in this browser"));
    assert(
        "/app shows the browser-support panel (no radios in lightpanda)",
        panelOk
    );

    // 3. 404 page on a bogus path
    const missing = lightpandaFetch(`${BASE}/definitely-not-a-page`);
    assert(
        "bogus path serves the 404 page",
        missing.http_status === 404 && missing.content.includes("This page doesn")
    );

    // 4. blog index + post page + RSS feed
    const blog = lightpandaFetch(`${BASE}/blog/`);
    assert(
        "/blog renders the post list",
        blog.http_status === 200 &&
            blog.content.includes("post-list") &&
            blog.content.includes("1 Year Writeup")
    );
    // drafts are hidden from the list (draft: true frontmatter)
    assert(
        "/blog hides draft posts",
        !blog.content.includes("Reintroducing Fudge")
    );
    assert(
        "/blog external entry links out with the ↗ marker",
        blog.content.includes("https://danielc.dev/blog/fudge1/") &&
            blog.content.includes("post-list-ext")
    );
    const post = lightpandaFetch(`${BASE}/blog/fantasyfudge/`);
    assert(
        "/blog/fantasyfudge renders the post",
        post.http_status === 200 && post.content.includes("post-date")
    );
    const noLocal = lightpandaFetch(`${BASE}/blog/fudge1/`);
    assert(
        "external entry has no local page (404)",
        noLocal.http_status === 404
    );
    const rssRes = await fetch(`${BASE}/rss.xml`);
const rssText = await rssRes.text();
assert(
        "rss.xml is served with the published posts",
        rssRes.ok && rssText.includes("<rss") && rssText.includes("1 Year Writeup")
    );
    assert(
        "rss.xml omits draft posts",
        !rssText.includes("Reintroducing Fudge")
    );
    assert(
        "rss.xml links the external entry out",
        rssText.includes("<link>https://danielc.dev/blog/fudge1/</link>")
    );

    // 5. marketing home keeps the site frame (nav) — no PWA manifest there
    const home = lightpandaFetch(`${BASE}/`);
    assert(
        "home keeps nav/footer and no manifest link",
        home.http_status === 200 &&
            home.content.includes("<nav>") &&
            home.content.includes("<footer>") &&
            !home.content.includes("rel=\"manifest\"")
    );

    // 6. service worker emitted and served
    const sw = lightpandaFetch(`${BASE}/app-sw.js`, ["--fail-on-http-error"]);
    assert("app-sw.js is served", sw.http_status === 200);

    const failed = results.filter((r) => !r.ok);
    console.log(
        `\nsmoke: ${results.length - failed.length}/${results.length} passed`
    );
    if (failed.length) process.exitCode = 1;
} finally {
    astroPreviewStop();
    try {
        if (preview.pid) process.kill(-preview.pid, "SIGKILL");
    } catch {}
}
