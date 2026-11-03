import { PakTransport } from "./libpak.js";

export interface PakSetupOption {
    name: string;
    title: string;
    transport: number;
}

export const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";

export interface PakBluetoothFilter {
    serviceUuids?: string[];
    /** Android-style regex; the wizard maps plain "Xxx.*" patterns to a Web
     * Bluetooth namePrefix filter (no regex support in browsers). */
    namePattern?: string;
    /** Raw advertisement bytes + mask - not mapped to Web Bluetooth yet
     * (requires companyIdentifier semantics / watchAdvertisements). */
    mfgData?: string;
    mfgDataMask?: string;
    /** RFCOMM/SPP classic target — wizard uses Web Serial, not Web Bluetooth.
     * rfcommUuids are Bluetooth service class UUIDs for requestPort
     * (same semantics as serviceUuids for classic filters). */
    rfcommUuids?: string[];
    classic?: boolean;
    /** The device must be bonded to the host before the in-browser session:
     * on platforms where mid-session pairing is unsafe (Linux/Chromium
     * aborts), the wizard pauses and has the user pair via the OS first.
     * The wizard cross-references the device's advertised UUIDs against
     * these filters' serviceUuids to decide. */
    requiresBond?: boolean;
}

export function normUuid(u: string): string {
    const s = u.trim().toLowerCase();
    if (/^[0-9a-f]{4}$/.test(s)) return `0000${s}-0000-1000-8000-00805f9b34fb`;
    return s;
}

/** Which radio the in-gesture picker should open for a target's filters. */
export function radioForFilter(opts: {
    serviceUuids: string[];
    classic?: boolean;
    hasBle: boolean;
    hasSerial: boolean;
}): "classic" | "ble" | "none" {
    const ids = opts.serviceUuids.map(normUuid);
    // Serial is only useful for genuinely classic (SPP) targets — a BLE-only
    // target can't work over serial, so a missing Web Bluetooth must surface
    // as an error (the support panel explains how to enable it).
    const looksClassic = !!opts.classic || ids.includes(SPP_UUID);
    if (looksClassic && opts.hasSerial) return "classic";
    if (opts.hasBle) return "ble";
    return "none";
}

// -- Web Bluetooth picker mapping -------------------------------------------

export interface BleMfrFilter {
    companyIdentifier: number;
    dataPrefix: Uint8Array;
    mask: Uint8Array;
}

/** One Web Bluetooth OR filter; a device matching any entry is pickable. */
export interface BlePickerFilter {
    services?: string[];
    namePrefix?: string;
    manufacturerData?: BleMfrFilter[];
}

/** "0x2d,0x01,0x03" -> [0x2d, 0x01, 0x03]. */
export function parseHexBytes(s: string): Uint8Array {
    const out: number[] = [];
    for (const part of s.split(",")) {
        const t = part.trim();
        if (!t) continue;
        const n = Number.parseInt(t, 16);
        if (Number.isNaN(n)) throw new Error(`bad hex byte: ${t}`);
        out.push(n & 0xff);
    }
    return new Uint8Array(out);
}

/**
 * Build requestDevice() filters from a target's bluetoothFilters list: one
 * filter per service UUID (Web Bluetooth ORs entries but ANDs members, and
 * Fuji Basic advertises only one of its service UUIDs at a time), a
 * namePrefix entry for plain "Xxx.*" patterns, and manufacturerData entries
 * whose prefix/mask apply to the bytes after the company identifier.
 */
export function blePickerFilters(filters: PakBluetoothFilter[]): BlePickerFilter[] {
    const out: BlePickerFilter[] = [];
    for (const f of filters) {
        if (f.classic) continue;
        for (const u of f.serviceUuids ?? []) {
            out.push({ services: [normUuid(u)] });
        }
        if (f.namePattern) {
            // Android regex "GR*" / "CMF.*" -> Web Bluetooth namePrefix.
            const prefix = f.namePattern.replace(/\.\*$/, "").replace(/\*$/, "");
            if (prefix) out.push({ namePrefix: prefix });
        }
        if (f.mfgData) {
            const bytes = parseHexBytes(f.mfgData);
            if (bytes.length >= 3) {
                const dataPrefix = bytes.slice(2);
                const mask = new Uint8Array(dataPrefix.length).fill(0xff);
                if (f.mfgDataMask) {
                    const m = parseHexBytes(f.mfgDataMask).slice(2);
                    mask.set(m.subarray(0, dataPrefix.length));
                }
                out.push({
                    manufacturerData: [
                        {
                            companyIdentifier: bytes[0] | (bytes[1] << 8),
                            dataPrefix,
                            mask,
                        },
                    ],
                });
            }
        }
    }
    return out;
}

/** optionalServices = filter UUIDs ∪ the target's GATT-only services. */
export function bleOptionalServices(
    filters: PakBluetoothFilter[],
    extra: string[] = []
): string[] {
    const out: string[] = [];
    const push = (u: string): void => {
        const n = normUuid(u);
        if (!out.includes(n)) out.push(n);
    };
    for (const f of filters) for (const u of f.serviceUuids ?? []) push(u);
    for (const u of extra) push(u);
    return out;
}

/** Company ids from mfgData filters. Chromium only includes manufacturer
 * data in advertisementreceived events for codes listed in
 * requestDevice.optionalManufacturerData (or filtered on). */
export function bleOptionalManufacturerData(
    filters: PakBluetoothFilter[]
): number[] {
    const out: number[] = [];
    for (const f of filters) {
        if (!f.mfgData) continue;
        const bytes = parseHexBytes(f.mfgData);
        if (bytes.length < 2) continue;
        const cid = bytes[0] | (bytes[1] << 8);
        if (!out.includes(cid)) out.push(cid);
    }
    return out;
}

/** Service UUIDs of filters flagged requiresBond. The wizard intersects
 * these with the granted device's advertised UUIDs (from watchAdvertisements
 * or the BlueZ dump) to decide whether to pause for OS pairing. */
export function bondRequiredUuids(filters: PakBluetoothFilter[]): string[] {
    const out: string[] = [];
    for (const f of filters) {
        if (!f.requiresBond) continue;
        for (const u of f.serviceUuids ?? []) {
            const n = normUuid(u);
            if (!out.includes(n)) out.push(n);
        }
    }
    return out;
}

// -- Advertisement manufacturer data ----------------------------------------

export interface MfrEntry {
    companyId: number;
    bytes: Uint8Array;
}

/** Blob as pak/NimBLE expect it: company-id LE uint16 followed by the payload. */
export function mfrBlob(e: MfrEntry): Uint8Array {
    const out = new Uint8Array(e.bytes.length + 2);
    out[0] = e.companyId & 0xff;
    out[1] = (e.companyId >> 8) & 0xff;
    out.set(e.bytes, 2);
    return out;
}

/** advertisementreceived manufacturerData map (cid -> payload); Chromium has
 * shipped both DataView and ArrayBuffer values. Empty payloads are skipped so
 * !haveManufacturerData() stays true for first-pair flows like Nikon's. */
export function mfrEntriesFromAdvertisement(
    manufacturerData: Map<number, DataView | ArrayBuffer>
): MfrEntry[] {
    const out: MfrEntry[] = [];
    manufacturerData.forEach((value, cid) => {
        const view =
            value instanceof DataView
                ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                : new Uint8Array(value);
        const bytes = view.slice();
        if (!bytes.length) return;
        out.push({ companyId: cid, bytes });
    });
    return out;
}

export interface PakTarget {
    deviceType: string;
    company?: string;
    companies?: string[];
    summary?: string;
    products?: string[];
    setupOptions?: PakSetupOption[];
    bluetoothFilters?: PakBluetoothFilter[];
    /** GATT services the module uses beyond its discovery filters; unioned
     * into requestDevice.optionalServices (Chromium SecurityErrors access
     * to anything outside that allow-list). */
    usedGattServiceUuids?: string[];
    /** The module's identity/pairing needs the full advertisement
     * manufacturer-data blob (e.g. the Fuji pairing token). Platforms
     * without watchAdvertisements (Linux/BlueZ) open the manual BlueZ
     * dump dialog once a device is picked. */
    requiresFullMfgData?: boolean;
    wifiFilter?: { ssidPattern: string };
    usbFilter?: { vid?: string; pid?: string };
}

/** One modules/<id>.json file, plus the `id` derived from its filename. */
export interface PakModuleManifest {
    id: string;
    name: string;
    description?: string;
    author?: string;
    website?: string;
    version?: number | string;
    isDraft?: boolean;
    moduleType?: string;
    modulePath?: string;
    targets?: PakTarget[];
    /** Singular form used by some manifests; treated as targets[0]. */
    target?: PakTarget;
    /** Advisory blob signature (RS256 over the .wasm/.js bytes, pubkey
     * embedded). Verified log-only at module load — see tools/sign.sh. */
    signature?: {
        alg: string;
        key: string;
        value: string;
    };
}

/** Targets normalized so callers can index without caring about the form. */
export function manifestTargets(m: PakModuleManifest): PakTarget[] {
    if (m.targets?.length) return m.targets;
    return m.target ? [m.target] : [];
}

export function targetCompany(t: PakTarget, m: PakModuleManifest): string {
    return t.company ?? t.companies?.[0] ?? m.name;
}

/** Transports this target can use, from filters and setup options. */
export function targetTransports(t: PakTarget): number[] {
    const s = new Set<number>();
    if (t.bluetoothFilters?.length) s.add(PakTransport.BLUETOOTH);
    if (t.usbFilter) s.add(PakTransport.USB);
    if (t.wifiFilter) s.add(PakTransport.WIFI_AP);
    for (const o of t.setupOptions ?? []) s.add(o.transport);
    return [...s];
}

/** Union of serviceUuids + rfcommUuids across a target's filters. For
 * classic (RFCOMM/SPP) filters rfcommUuids are the Bluetooth service class
 * UUIDs Web Serial filters on; serviceUuids serve the same role there, so
 * they share one pool. */
export function filterServiceUuids(filters: PakBluetoothFilter[]): string[] {
    const out: string[] = [];
    for (const f of filters) {
        for (const u of [...(f.serviceUuids ?? []), ...(f.rfcommUuids ?? [])]) {
            const n = normUuid(u);
            if (!out.includes(n)) out.push(n);
        }
    }
    return out;
}

export interface TargetMember {
    manifest: PakModuleManifest;
    target: PakTarget;
    index: number;
}

export interface TargetGroup {
    company: string;
    deviceType: string;
    members: TargetMember[];
}

/** Collapse manifest×target rows that share a company and device type. */
export function groupTargets(ms: PakModuleManifest[]): TargetGroup[] {
    const map = new Map<string, TargetGroup>();
    for (const m of ms) {
        for (const [index, target] of manifestTargets(m).entries()) {
            const company = targetCompany(target, m);
            const key = `${company}\0${target.deviceType}`;
            let g = map.get(key);
            if (!g) {
                g = { company, deviceType: target.deviceType, members: [] };
                map.set(key, g);
            }
            g.members.push({ manifest: m, target, index });
        }
    }
    return [...map.values()];
}

export function findGroup(
    ms: PakModuleManifest[],
    company: string,
    deviceType: string
): TargetGroup | undefined {
    return groupTargets(ms).find(
        (g) => g.company === company && g.deviceType === deviceType
    );
}

export interface SetupChoice {
    member: TargetMember;
    transport: number;
    option?: PakSetupOption;
}

/** Runnable (member × transport) cards: each setup option, or the bare
 * transport when that member has no options for it. JS modules omitted. */
export function groupChoices(g: TargetGroup): SetupChoice[] {
    const out: SetupChoice[] = [];
    for (const member of g.members) {
        if (!webDemoRunnable(member.manifest)) continue;
        for (const transport of targetTransports(member.target)) {
            const opts = (member.target.setupOptions ?? []).filter(
                (o) => o.transport === transport
            );
            if (opts.length) {
                for (const option of opts) out.push({ member, transport, option });
            } else {
                out.push({ member, transport });
            }
        }
    }
    return out;
}

/** The web demo only runs wasm (.so) modules; JS camlibs need the Android
 * app (their Wi-Fi-only targets couldn't work in a browser anyway). */
export function webDemoRunnable(m: PakModuleManifest): boolean {
    return m.moduleType !== "js";
}

/** Transports the web demo can't do: Wi-Fi (hotspot) and local-network/UDP
 * need the Android app (a browser can't join an AP or speak the LAN
 * protocol). USB runs over WebUSB. */
export function webDemoTransport(transport: number): boolean {
    return (
        transport !== PakTransport.WIFI_AP &&
        transport !== PakTransport.USB_DEVICE_MODE &&
        transport !== PakTransport.HOST_WIFI_AP &&
        transport !== PakTransport.LOCAL_NETWORK_UDP
    );
}

/** Whether a wizard choice can run in the web demo. dummymod fakes its whole
 * connection via on_find_connection, so its option transports are cosmetic
 * labels and never block it; every other module follows webDemoTransport. */
export function webDemoChoice(m: PakModuleManifest, transport: number): boolean {
    return webDemoRunnable(m) && (m.id === "dummy" || webDemoTransport(transport));
}

/** Filename of the served wasm blob for a manifest.
 *
 * Temporary shim: blobs are currently named after the camlib they were
 * compiled from, so "libcmfnothingaudio.so" -> "cmfnothingaudio.wasm".
 * Eventually blobs will be named <id>.wasm and this reduces to the
 * fallback. */
export function wasmBlobName(m: PakModuleManifest): string {
    if (m.modulePath) {
        const base = m.modulePath.split("/").pop() ?? "";
        const stem = base.replace(/^lib/, "").replace(/\.(so|wasm)$/, "");
        if (stem) return `${stem}.wasm`;
    }
    return `${m.id}.wasm`;
}
