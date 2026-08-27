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
     * serviceUuids are Bluetooth service class IDs for requestPort. */
    classic?: boolean;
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
    const looksClassic = !!opts.classic || ids.includes(SPP_UUID);
    if ((looksClassic || !opts.hasBle) && opts.hasSerial) return "classic";
    if (opts.hasBle) return "ble";
    return "none";
}

export interface PakTarget {
    deviceType: string;
    company?: string;
    companies?: string[];
    summary?: string;
    products?: string[];
    setupOptions?: PakSetupOption[];
    bluetoothFilter?: PakBluetoothFilter[];
    wifiFilter?: { ssidPattern: string };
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
}

/** Targets normalized so callers can index without caring about the form. */
export function manifestTargets(m: PakModuleManifest): PakTarget[] {
    if (m.targets?.length) return m.targets;
    return m.target ? [m.target] : [];
}

/** The web demo only runs wasm (.so) modules; JS camlibs need the Android
 * app (their Wi-Fi-only targets couldn't work in a browser anyway). */
export function webDemoRunnable(m: PakModuleManifest): boolean {
    return m.moduleType !== "js";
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
