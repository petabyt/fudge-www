import { type MfrEntry } from "./manifest.js";

export interface AdvDump {
    uuids: string[];
    mfr: MfrEntry[];
    name: string;
    /** org.bluez.Device1.Bonded / .Connected — the wizard gates on these
     * (unbonded dumps would trigger the Chromium pairing crash, and dumps
     * taken while connected lack manufacturer data). */
    bonded: boolean;
    connected: boolean;
}

type Json = any;

/**
 * Parse a pasted `busctl call org.bluez / org.freedesktop.DBus.ObjectManager
 * GetManagedObjects --json=pretty` output (Linux has no watchAdvertisements,
 * so BlueZ's cached advertisement data is injected by hand).
 *
 * Accepts the full busctl response, the bare object tree, or a jq-filtered
 * subset (any shape that maps object paths to org.bluez.Device1 interfaces).
 * `matchName` disambiguates when the paste holds several devices; a
 * single-device paste is accepted regardless.
 */
export function parseBluezDump(text: string, matchName?: string): AdvDump {
    let parsed: Json;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error("paste is not valid JSON (use busctl --json=pretty)");
    }
    let tree = parsed;
    if (tree && typeof tree === "object" && Array.isArray(tree.data)) {
        tree = tree.data[0];
    }
    if (!tree || typeof tree !== "object" || Array.isArray(tree)) {
        throw new Error("unexpected paste: expected GetManagedObjects JSON");
    }
    if (tree["org.bluez.Device1"]) {
        // The paste is the interfaces map of a single device (no path keys).
        tree = { pasted: tree };
    }

    const devices: { name: string; uuids: string[]; mfr: MfrEntry[]; bonded: boolean; connected: boolean }[] = [];
    for (const ifaces of Object.values<Json>(tree)) {
        const dev = ifaces?.["org.bluez.Device1"];
        if (!dev || typeof dev !== "object") continue;
        const name = String(unwrap(dev.Name) ?? "");
        const bonded = unwrap(dev.Bonded) === true;
        const connected = unwrap(dev.Connected) === true;
        const uuids = strArray(unwrap(dev.UUIDs));
        const serviceData = unwrap(dev.ServiceData);
        if (serviceData && typeof serviceData === "object") {
            for (const uuid of Object.keys(serviceData)) {
                if (!uuids.includes(uuid)) uuids.push(uuid);
            }
        }
        const mfr: MfrEntry[] = [];
        const md = unwrap(dev.ManufacturerData);
        if (md && typeof md === "object" && !Array.isArray(md)) {
            for (const [k, v] of Object.entries<Json>(md)) {
                const cid = Number.parseInt(k, 10);
                const bytes = bytesOf(v);
                if (Number.isFinite(cid) && bytes && bytes.length) {
                    mfr.push({ companyId: cid, bytes });
                }
            }
        }
        devices.push({ name, uuids, mfr, bonded, connected });
    }
    if (!devices.length) {
        throw new Error("no org.bluez.Device1 entries in paste");
    }

    let pick = devices;
    if (matchName) {
        const byName = devices.filter((d) => d.name === matchName);
        if (byName.length) pick = byName;
    }
    if (pick.length > 1) {
        const names = pick.map((d) => d.name || "<unnamed>").join(", ");
        throw new Error(`paste holds several devices (${names}); filter by Name with jq`);
    }
    const d = pick[0];
    return { uuids: d.uuids, mfr: d.mfr, name: d.name, bonded: d.bonded, connected: d.connected };
}

/** D-Bus busctl JSON wraps variants as {"type": "...", "data": ...}. */
function unwrap(v: Json): Json {
    return v &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        "type" in v &&
        "data" in v &&
        Object.keys(v).length === 2
        ? v.data
        : v;
}

function strArray(v: Json): string[] {
    const raw = unwrap(v);
    return Array.isArray(raw)
        ? raw.filter((x): x is string => typeof x === "string")
        : [];
}

/** 'ay' byte arrays, plain or variant-wrapped. */
function bytesOf(v: Json): Uint8Array | null {
    const raw = unwrap(v);
    if (!Array.isArray(raw)) return null;
    const flat = raw.length === 1 && Array.isArray(raw[0]) ? raw[0] : raw;
    if (!flat.every((x) => typeof x === "number")) return null;
    return new Uint8Array(flat);
}

/** Quote a device name as a jq string literal (double quotes; jq escapes
 * backslash and quote inside them). */
export function jqQuote(s: string): string {
    return `"${s.replace(/\\/g, `\\\\`).replace(/"/g, `\\"`)}"`;
}
