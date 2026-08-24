export interface PakSetupOption {
    name: string;
    title: string;
    transport: number;
}

export interface PakBluetoothDiscovery {
    serviceUuids: string[];
}

export interface PakTarget {
    deviceType: string;
    company?: string;
    companies?: string[];
    summary?: string;
    products?: string[];
    setupOptions?: PakSetupOption[];
    bluetoothDiscovery?: PakBluetoothDiscovery[];
    wifiDiscovery?: { ssidPattern: string };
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
