import type {
    WorkerCommandMessage,
    WorkerInitMessage,
    WorkerSetSetting,
    WorkerToMain,
} from "./moduleWorker.js";
import { SAB_SIZE } from "./moduleBridge.js";
import { BtHost, type BtGrant } from "./btHost.js";
import { UsbHost, type UsbGrant } from "./usbHost.js";
import { parseBluezDump } from "./advdump.js";
import {
    radioForFilter,
    filterServiceUuids,
    normUuid,
    type PakBluetoothFilter,
} from "./manifest.js";

export type PakEventHandler = (name: string, payload: unknown) => void;

/** Main-thread handle for a wasm module worker plus its host-call bridge. */
export class Frontend {
    private worker: Worker;
    private handlers = new Set<PakEventHandler>();
    private statusListeners = new Set<(status: string, detail?: string) => void>();
    private nextJob = 2; // job 1 is used by the connect flow during load
    private host: BtHost | null = null;
    private usbHost: UsbHost | null = null;
    /** Worker-side end of the bridge channel; transferred in init(). */
    private workerBridgePort: MessagePort | null = null;
    private bridgeSab: SharedArrayBuffer | null = null;

    private constructor(worker: Worker) {
        this.worker = worker;
        worker.onmessage = (ev: MessageEvent<WorkerToMain>) => {
            const msg = ev.data;
            if (msg.type === "event") {
                for (const h of this.handlers) h(msg.name, msg.payload);
            } else if (msg.type === "status") {
                for (const l of this.statusListeners) l(msg.status, msg.detail);
            }
        };
    }

    static spawn(): { client: Frontend; ready: Promise<void> } {
        const worker = new Worker(new URL("./moduleWorker.js", import.meta.url), {
            type: "module",
        });
        const client = new Frontend(worker);

        if (typeof SharedArrayBuffer !== "undefined" && (globalThis as any).crossOriginIsolated) {
            const channel = new MessageChannel();
            // Worker gets port1 (transferred in init); BtHost keeps the
            // paired port2. Handing the same port to both ends detaches the
            // main-side copy and every RPC times out at the 10s deadline.
            client.workerBridgePort = channel.port1;
            client.bridgeSab = new SharedArrayBuffer(SAB_SIZE);
            client.host = new BtHost(channel.port2, client.bridgeSab, (ev) =>
                worker.postMessage({ kind: "bt-event", ev })
            );
            client.usbHost = new UsbHost(channel.port2, client.bridgeSab, (ev) =>
                worker.postMessage({ kind: "usb-event", ev })
            );
            // Route the shared bridge port: "usb" svc to UsbHost, the rest
            // to BtHost (its constructor set a plain onmessage first).
            channel.port2.onmessage = (ev: MessageEvent) => {
                const msg = ev.data;
                if (msg?.svc === "usb") client.usbHost?.handleRequest(msg);
                else client.host?.handleMessage(msg);
            };
        }

        const ready = new Promise<void>((resolve, reject) => {
            const onStatus = (status: string, detail?: string): void => {
                if (status === "ready") resolve();
                else if (status === "error") reject(new Error(detail));
            };
            client.statusListeners.add(onStatus);
        });
        return { client, ready };
    }

    async init(opts: Omit<WorkerInitMessage, "type">): Promise<void> {
        const msg: WorkerInitMessage = {
            type: "init",
            ...opts,
            bridgePort: this.workerBridgePort ?? undefined,
            bridgeSab: this.bridgeSab ?? undefined,
        };
        this.worker.postMessage(
            msg,
            this.workerBridgePort ? [this.workerBridgePort] : []
        );
    }

    /**
     * Open a device picker for the target's bluetooth filter list (shape is
     * preserved so OR filters / mfgData mapping happen host-side). Classic
     * targets (SPP/RFCOMM, or filter.classic) route to Web Serial; everything
     * else to Web Bluetooth. opts.acceptAllDevices only affects the BLE
     * picker - Chrome hides RFCOMM ports without serial filters, so the
     * classic path keeps its own. Returns the granted device id.
     */
    async connectBluetooth(
        filters: PakBluetoothFilter[],
        usedGattServiceUuids: string[] = [],
        opts: {
            acceptAllDevices?: boolean;
            /** Fired as soon as the browser picker resolves, before any
             * advertisement capture. */
            onPicked?: (name: string) => void;
        } = {}
    ): Promise<BtGrant> {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        const uuids = filterServiceUuids(filters).map(normUuid);
        const hasBle = !!(navigator as any).bluetooth;
        const hasSerial = !!(navigator as any).serial;
        const radio = radioForFilter({
            serviceUuids: uuids,
            classic: filters.some((f) => f.classic),
            hasBle,
            hasSerial,
        });
        if (radio === "classic")
            return await this.host.grantClassic([...new Set(uuids)], opts);
        if (radio === "ble")
            return await this.host.grantBle(filters, usedGattServiceUuids, opts);
        throw new Error("neither Web Bluetooth nor Web Serial is available");
    }

    /**
     * Saved-device reconnect: pick up the previously granted device without
     * any picker (navigator.bluetooth.getDevices). Throws "not granted" when
     * the saved device is no longer in the origin's grant set — callers fall
     * back to connectBluetooth's normal flow.
     */
    async reconnectBluetooth(deviceId: string): Promise<BtGrant> {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        return this.host.reconnectBle(deviceId);
    }

    /**
     * Parse a pasted BlueZ GetManagedObjects dump and feed it to the granted
     * device as if it were an advertisement. Throws readable errors for bad
     * or ambiguous pastes (shown to the user by the dump dialog). Returns the
     * normalized advertised UUIDs plus the device's Bonded / Connected state
     * and whether manufacturer data was present.
     */
    provideAdvertisementDump(deviceId: string, text: string): {
        advUuids: string[];
        bonded: boolean;
        connected: boolean;
        hasMfr: boolean;
    } {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        const dump = parseBluezDump(text, this.host.deviceName(deviceId));
        return this.host.ingestAdvDump(deviceId, dump);
    }

    /**
     * Connect (if needed) and list the granted device's discovered service
     * UUIDs (allowed set only). Unencrypted - safe before OS bonding.
     */
    async listServices(deviceId: string): Promise<string[]> {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        return this.host.listServices(deviceId);
    }

    /** Drop the GATT link and cached state for the device. */
    disconnectGatt(deviceId: string): void {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        this.host.disconnectGatt(deviceId);
    }

    onEvent(handler: PakEventHandler): () => void {
        this.handlers.add(handler);
        return () => this.handlers.delete(handler);
    }

    cancelJob(job: number): void {
        const msg: WorkerCommandMessage = { type: "command", cmd: "cancelJob", job };
        this.worker.postMessage(msg);
    }

    /**
     * Runs tryConnectBluetooth -> findConnection inside the worker. Call only
     * after the radio grant has been made (picker resolved), so the module
     * sees the granted device. `saved` carries a previously persisted record;
     * its aux blob (pairing token) rides into the module's PakSavedConnection.
     * Resolves with the final rc.
     */
    connect(
        job: number,
        saved?: { uniqueId: string; name?: string; aux?: Uint8Array | null },
        transport: "bt" | "usb" = "bt"
    ): Promise<number> {
        return new Promise((resolve) => {
            const off = this.onEvent((name, payload) => {
                if (name === "connect") {
                    off();
                    resolve((payload as { job: number; rc: number }).rc);
                }
            });
            const msg: WorkerCommandMessage = {
                type: "command",
                cmd: "connect",
                job,
                transport,
                saved: saved
                    ? {
                          uniqueId: saved.uniqueId,
                          name: saved.name,
                          aux: saved.aux ? [...saved.aux] : undefined,
                      }
                    : undefined,
            };
            this.worker.postMessage(msg);
        });
    }

    /** User-gesture driven WebUSB grant (picker filtered by usbFilter). */
    async connectUsb(usbFilter: { vid?: string; pid?: string }): Promise<UsbGrant> {
        if (!this.usbHost)
            throw new Error("bridge unavailable (no cross-origin isolation)");
        return this.usbHost.connectUsb(usbFilter);
    }

    /** Reconnect a previously granted USB device without a picker. */
    async reconnectUsb(deviceId: string): Promise<UsbGrant> {
        if (!this.usbHost)
            throw new Error("bridge unavailable (no cross-origin isolation)");
        return this.usbHost.reconnectUsb(deviceId);
    }

    switchScreen(oldScreen: number, newScreen: number, job = 0): void {
        const msg: WorkerCommandMessage = {
            type: "command",
            cmd: "switchScreen",
            job,
            oldScreen,
            newScreen,
        };
        this.worker.postMessage(msg);
    }

    setSetting(setting: WorkerSetSetting, job = 0): void {
        const msg: WorkerCommandMessage = { type: "command", cmd: "setSetting", job, setting };
        this.worker.postMessage(msg);
    }

    /** Send an argument vector to on_custom_command. Any pak_global_log /
     * pak_debug_log output arrives via the normal log events. */
    customCommand(args: string[]): void {
        const msg: WorkerCommandMessage = {
            type: "command",
            cmd: "customCommand",
            job: this.nextJob++,
            args,
        };
        this.worker.postMessage(msg);
    }

    /** Invokes on_disconnect and stops idle ticks. Resolves when acknowledged. */
    disconnect(): Promise<void> {
        return new Promise((resolve) => {
            const off = this.onEvent((name) => {
                if (name === "disconnected") {
                    off();
                    resolve();
                }
            });
            const msg: WorkerCommandMessage = { type: "command", cmd: "disconnect", job: this.nextJob++ };
            this.worker.postMessage(msg);
        });
    }

    terminate(): void {
        try {
            this.host?.releaseSession();
        } finally {
            this.worker.terminate();
        }
    }
}
