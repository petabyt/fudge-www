/// <reference lib="webworker" />
import { Module } from "./runtime.js";

export interface WorkerInitMessage {
  type: "init";
  wasmUrl: string;
  targetIndex: number;
  setupOption?: string;
}

export interface WorkerCommandMessage {
  type: "command";
  cmd: "runTest" | "cancelJob";
  job: number;
}

export type MainToWorker = WorkerInitMessage | WorkerCommandMessage;

export type WorkerToMain =
  | { type: "event"; name: string; payload: unknown }
  | { type: "status"; status: "loading" | "ready" | "error"; detail?: string };

let mod: Module | null = null;
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let lastTickAt = 0;
let tickIntervalMs = 1000;

function post(msg: WorkerToMain): void {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
}

function stopTicks(): void {
  if (tickTimer !== null) {
    clearTimeout(tickTimer);
    tickTimer = null;
  }
}

function scheduleTick(): void {
  stopTicks();
  const fire = (): void => {
    const now = Date.now();
    const usSinceLast = lastTickAt ? (now - lastTickAt) * 1000 : 0;
    lastTickAt = now;
    mod?.idleTick(usSinceLast);
    tickTimer = setTimeout(fire, tickIntervalMs);
  };
  tickTimer = setTimeout(fire, tickIntervalMs);
}

async function init(msg: WorkerInitMessage): Promise<void> {
  try {
    post({ type: "status", status: "loading" });
    const bytes = new Uint8Array(await (await fetch(msg.wasmUrl)).arrayBuffer());
    mod = await Module.load(bytes, { setupOption: msg.setupOption });

    mod.on("tickInterval", ({ us }) => {
      tickIntervalMs = Math.max(1, Math.round(us / 1000));
      scheduleTick();
    });
    for (const name of [
      "log",
      "property",
      "screen",
      "widget",
      "storage",
      "progress",
      "fileMetadata",
      "fileThumbnail",
    ] as const) {
      mod.on(name, (payload) => post({ type: "event", name, payload }));
    }

    if (mod.init() !== 0) throw new Error("module init() failed");
    // No transport backends yet: the find-connection fallback simulates connect.
    mod.findConnection(1);

    scheduleTick();
    post({ type: "status", status: "ready" });
  } catch (err) {
    post({ type: "status", status: "error", detail: String(err) });
  }
}

(self as unknown as DedicatedWorkerGlobalScope).onmessage = (
  ev: MessageEvent<MainToWorker>
): void => {
  const msg = ev.data;
  if (msg.type === "init") {
    void init(msg);
  } else if (msg.type === "command" && mod) {
    if (msg.cmd === "runTest") {
      mod.runTest(msg.job);
    } else if (msg.cmd === "cancelJob") {
      mod.cancelJob(msg.job);
    }
  }
};
