/**
 * Per-target marketing copy, keyed by target slug (lowercased company name,
 * e.g. "fujifilm" -> /targets/fujifilm/). Every field is optional - anything
 * omitted falls back to sensible defaults generated from the module manifest.
 * To advertise a new target, just add an entry here; the page picks it up on
 * build. These pages are landing pages for search-engine traffic, not linked
 * from elsewhere on the site.
 */
export interface TargetCopy {
    /** Browser-tab / search-result title. */
    title?: string;
    /** Short punchy line under the H1. */
    tagline?: string;
    /** SEO keywords, emitted only as page metadata (never rendered on page). */
    tags?: string[];
    /** Lead paragraph. Defaults to a generated blurb. */
    intro?: string;
    /** Bullet list of capabilities. Defaults generated from manifest data. */
    features?: string[];
    /** Q&A pairs; also emitted as FAQPage structured data for search engines. */
    faq?: { q: string; a: string }[];
    /** Hide the page from search engines (also implied for draft modules). */
    noindex?: boolean;
}

export const targetCopy: Record<string, TargetCopy> = {
    fujifilm: {
        title: "Alternative to fujifilm's camera app",
        tagline: "Wireless tethering and remote control for Fujifilm cameras",
        tags: [
            "alternative",
            "fujifilm",
            "xapp",
            "camera remote",
            "wifi tethering",
            "open source",
        ],
        intro:
            "Fudge connects to your Fujifilm X-series or GFX camera over WiFi and " +
            "Bluetooth - no Fujifilm XApp, no account, no cloud. Browse, download " +
            "and control straight from your device.",
        features: [
            "Browse and download photos wirelessly",
            "Remote shutter and live view",
            "Change camera settings from your phone",
            "Works on cameras dropped by newer Fujifilm apps",
        ],
        faq: [
            {
                q: "Is this an official Fujifilm app?",
                a: "No. Fudge is an independent open-source alternative to Fujifilm XApp, built on the libfuji protocol library.",
            },
            {
                q: "Does it work with my camera?",
                a: "All WiFi-equipped Fujifilm X-series and GFX models are supported, including older bodies no longer supported by recent Fujifilm apps.",
            },
            {
                q: "Do I need an account?",
                a: "No accounts, subscriptions or vendor cloud services are involved.",
            },
        ],
    },
};
