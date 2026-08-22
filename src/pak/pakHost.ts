import type {
  MainToWorker,
  WorkerCommandMessage,
  WorkerInitMessage,
  WorkerToMain,
} from "./pakWorker.js";

export type PakEventHandler = (name: string, payload: unknown) => void;

/** Main-thread handle for the wasm module worker. */
export class PakClient {
  private worker: Worker;
  private handlers = new Set<PakEventHandler>();
  private statusListeners = new Set<(status: string, detail?: string) => void>();
  private nextJob = 2; // job 1 is used by findConnection during load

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

  static spawn(): { client: PakClient; ready: Promise<void> } {
    const worker = new Worker(new URL("./pakWorker.ts", import.meta.url), {
      type: "module",
    });
    const client = new PakClient(worker);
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
    const msg: WorkerInitMessage = { type: "init", ...opts };
    this.worker.postMessage(msg as MainToWorker);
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
}
