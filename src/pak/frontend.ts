import type {
    WorkerCommandMessage,
    WorkerInitMessage,
    WorkerSetSetting,
    WorkerToMain,
} from "./moduleWorker.js";
import { SAB_SIZE } from "./moduleBridge.js";
import { BtHost } from "./btHost.js";
import { radioForFilter, normUuid } from "./manifest.js";

export type PakEventHandler = (name: string, payload: unknown) => void;

/** Main-thread handle for a wasm module worker plus its host-call bridge. */
export class Frontend {
    private worker: Worker;
    private handlers = new Set<PakEventHandler>();
    private statusListeners = new Set<(status: string, detail?: string) => void>();
    private nextJob = 2; // job 1 is used by the connect flow during load
    private host: BtHost | null = null;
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
     * Open a device picker for the given filter info. Classic-only targets
     * (SPP/RFCOMM, or filter.classic) route to the Web Serial picker;
     * everything else to Web Bluetooth. Returns the granted device id.
     */
    async connectBluetooth(
        serviceUuids: string[],
        namePrefixes: string[] = [],
        opts: { classic?: boolean } = {}
    ): Promise<string> {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        const ids = serviceUuids.map(normUuid);
        const hasBle = !!(navigator as any).bluetooth;
        const hasSerial = !!(navigator as any).serial;
        const radio = radioForFilter({
            serviceUuids: ids,
            classic: opts.classic,
            hasBle,
            hasSerial,
        });
        if (radio === "classic") return await this.host.grantClassic(ids);
        if (radio === "ble") return await this.host.grantBle(ids, namePrefixes);
        throw new Error("neither Web Bluetooth nor Web Serial is available");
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
     * sees the granted device. Resolves with the final rc.
     */
    connect(job: number): Promise<number> {
        return new Promise((resolve) => {
            const off = this.onEvent((name, payload) => {
                if (name === "connect") {
                    off();
                    resolve((payload as { job: number; rc: number }).rc);
                }
            });
            const msg: WorkerCommandMessage = { type: "command", cmd: "connect", job };
            this.worker.postMessage(msg);
        });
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
