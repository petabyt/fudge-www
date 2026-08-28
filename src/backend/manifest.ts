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
    if (t.bluetoothFilter?.length) s.add(PakTransport.BLUETOOTH);
    if (t.usbFilter) s.add(PakTransport.USB);
    if (t.wifiFilter) s.add(PakTransport.WIFI_AP);
    for (const o of t.setupOptions ?? []) s.add(o.transport);
    return [...s];
}

const TRANSPORT_ORDER: number[] = [
    PakTransport.BLUETOOTH,
    PakTransport.USB,
    PakTransport.WIFI_AP,
    PakTransport.USB_DEVICE_MODE,
    PakTransport.HOST_WIFI_AP,
    PakTransport.LOCAL_NETWORK_UDP,
    PakTransport.INTERNET,
];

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

export function groupTransports(g: TargetGroup): number[] {
    const s = new Set<number>();
    for (const mem of g.members)
        for (const tr of targetTransports(mem.target)) s.add(tr);
    const rest = [...s].filter((t) => !TRANSPORT_ORDER.includes(t));
    return TRANSPORT_ORDER.filter((t) => s.has(t)).concat(rest);
}

export function membersForTransport(
    g: TargetGroup,
    transport: number
): TargetMember[] {
    return g.members.filter((m) => targetTransports(m.target).includes(transport));
}

export function preferredMember(mems: TargetMember[]): TargetMember {
    return (
        mems.find((m) => webDemoRunnable(m.manifest) && !m.manifest.isDraft) ??
        mems.find((m) => webDemoRunnable(m.manifest)) ??
        mems[0]
    );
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
