import type {
    MainToWorker,
    WorkerCommandMessage,
    WorkerInitMessage,
    WorkerToMain,
} from "./moduleWorker.js";
import { SAB_SIZE } from "./moduleBridge.js";
import { BtHost } from "./btHost.js";

export type PakEventHandler = (name: string, payload: unknown) => void;

const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";

function norm(u: string): string {
    const s = u.trim().toLowerCase();
    if (/^[0-9a-f]{4}$/.test(s)) return `0000${s}-0000-1000-8000-00805f9b34fb`;
    return s;
}

/** Main-thread handle for a wasm module worker plus its host-call bridge. */
export class Frontend {
    private worker: Worker;
    private handlers = new Set<PakEventHandler>();
    private statusListeners = new Set<(status: string, detail?: string) => void>();
    private nextJob = 2; // job 1 is used by the connect flow during load
    private host: BtHost | null = null;
    private bridgePort: MessagePort | null = null;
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
            client.bridgePort = channel.port1;
            client.bridgeSab = new SharedArrayBuffer(SAB_SIZE);
            client.host = new BtHost(channel.port1, client.bridgeSab, (ev) =>
                worker.postMessage({ kind: "bt-event", ev })
            );
            client.bridgePort.start?.();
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
            bridgePort: this.bridgePort ?? undefined,
            bridgeSab: this.bridgeSab ?? undefined,
        };
        this.worker.postMessage(msg, this.bridgePort ? [this.bridgePort] : []);
    }

    /**
     * Open a device picker for the given discovery UUIDs. Classic-only targets
     * (SPP/RFCOMM) route to the Web Serial picker; everything else to Web
     * Bluetooth. Returns the granted device id.
     */
    async connectBluetooth(serviceUuids: string[]): Promise<string> {
        if (!this.host) throw new Error("bridge unavailable (no cross-origin isolation)");
        const ids = serviceUuids.map(norm);
        const hasBle = !!(navigator as any).bluetooth;
        const hasSerial = !!(navigator as any).serial;
        const looksClassic =
            ids.includes(SPP_UUID) ||
            (ids.length > 0 && !hasBle);
        if ((looksClassic || !hasBle) && hasSerial) return await this.host.grantClassic(ids);
        if (hasBle) return await this.host.grantBle(ids, ids);
        throw new Error("neither Web Bluetooth nor Web Serial is available");
    }

    onEvent(handler: PakEventHandler): () => void {
        this.handlers.add(handler);
        return () => this.handlers.delete(handler);
    }

    runTest(): void {
        const msg: WorkerCommandMessage = { type: "command", cmd: "runTest", job: this.nextJob++ };
        this.worker.postMessage(msg);
    }

    cancelJob(job: number): void {
        const msg: WorkerCommandMessage = { type: "command", cmd: "cancelJob", job };
        this.worker.postMessage(msg);
    }

    terminate(): void {
        try {
            this.host?.releaseSession();
        } finally {
            this.worker.terminate();
        }
    }
}
