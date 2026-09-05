// Saved-device store: per-manifest records for quick reconnect, persisted in
// localStorage. unique_id is the module-chosen identity, aux is an opaque
// base64 blob (pairing token/serial) the module handed to
// pak_rt_save_session_signature. deviceId is the Web Bluetooth handle of the
// granted device — the key browsers use for navigator.bluetooth.getDevices().

export interface SavedDevice {
    uniqueId: string;
    name: string;
    /** Base64 aux blob, or null when the device has no key data. */
    aux: string | null;
    deviceId: string;
    /** Wizard routing metadata from the session that saved it. */
    manifestId: string;
    targetIndex: number;
    setupOption?: string;
    /** PakTransport used by the first connection that created this record. */
    transport: number;
    ts: number;
}

const KEY = (manifestId: string): string => `pak-saved:${manifestId}`;

/** Storage interface so tests can swap in a Map-backed fake. */
export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

const defaultStorage = (): StorageLike | null => {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
};

export function base64Encode(bytes: Uint8Array): string {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

export function base64Decode(b64: string): Uint8Array {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

export class SavedDeviceStore {
    private storage: StorageLike | null;
    private cache = new Map<string, SavedDevice[]>();

    constructor(storage: StorageLike | null = defaultStorage()) {
        this.storage = storage;
    }

    list(manifestId: string): SavedDevice[] {
        const key = KEY(manifestId);
        const cached = this.cache.get(manifestId);
        if (cached) return [...cached];
        if (!this.storage) return [];
        try {
            const raw = this.storage.getItem(key);
            const parsed = raw ? (JSON.parse(raw) as SavedDevice[]) : [];
            this.cache.set(manifestId, parsed);
            return [...parsed];
        } catch {
            return [];
        }
    }

    upsert(manifestId: string, dev: Omit<SavedDevice, "ts">): void {
        const rest = this.list(manifestId).filter(
            (d) => d.deviceId !== dev.deviceId
        );
        rest.unshift({ ...dev, ts: Date.now() });
        this.write(manifestId, rest);
    }

    remove(manifestId: string, deviceId: string): void {
        this.write(
            manifestId,
            this.list(manifestId).filter((d) => d.deviceId !== deviceId)
        );
    }

    /** Future manual-save flow: no aux data, made-up unique id. */
    saveManual(
        manifestId: string,
        name: string,
        deviceId: string,
        targetIndex: number,
        transport: number
    ): void {
        this.upsert(manifestId, {
            uniqueId: crypto.randomUUID(),
            name,
            aux: null,
            deviceId,
            manifestId,
            targetIndex,
            transport,
        });
    }

    private write(manifestId: string, devices: SavedDevice[]): void {
        this.cache.set(manifestId, devices);
        try {
            if (devices.length) {
                this.storage?.setItem(KEY(manifestId), JSON.stringify(devices));
            } else {
                this.storage?.removeItem(KEY(manifestId));
            }
        } catch {
            /* quota/privacy errors: keep session-local copy only */
        }
    }
}
