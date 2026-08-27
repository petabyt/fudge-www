/// <reference lib="webworker" />
import { Module } from "./runtime.js";
import { mailboxBridge, type BtEvent } from "./moduleBridge.js";

export interface WorkerInitMessage {
    type: "init";
    wasmUrl: string;
    setupOption?: string;
    bridgePort?: MessagePort;
    bridgeSab?: SharedArrayBuffer;
}

export interface WorkerSetSetting {
    name: string;
    type: number;
    value: number | string;
}

export interface WorkerCommandMessage {
    type: "command";
    cmd:
        | "cancelJob"
        | "connect"
        | "switchScreen"
        | "setSetting"
        | "customCommand"
        | "disconnect";
    job: number;
    /** switchScreen */
    oldScreen?: number;
    newScreen?: number;
    /** setSetting */
    setting?: WorkerSetSetting;
    /** customCommand */
    args?: string[];
}

export type MainToWorker = WorkerInitMessage | WorkerCommandMessage;

export type WorkerToMain =
    | { type: "event"; name: string; payload: unknown }
    | { type: "status"; status: "loading" | "ready" | "error"; detail?: string };

let mod: Module | null = null;
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let lastTickAt = 0;
let tickIntervalMs = 1000;
let connected = false;
let pendingEvents: BtEvent[] = [];

function post(msg: WorkerToMain): void {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
}

function drainEvents(): void {
    if (pendingEvents.length && mod) {
        mod.drainBt(pendingEvents.splice(0));
    }
}

function stopTicks(): void {
    if (tickTimer !== null) {
        clearTimeout(tickTimer);
        tickTimer = null;
    }
}

function scheduleTick(): void {
    stopTicks();
    if (!connected) return;
    const fire = (): void => {
        const now = Date.now();
        const usSinceLast = lastTickAt ? (now - lastTickAt) * 1000 : 0;
        lastTickAt = now;
        drainEvents();
        mod?.idleTick(usSinceLast);
        tickTimer = setTimeout(fire, tickIntervalMs);
    };
    tickTimer = setTimeout(fire, tickIntervalMs);
}

async function init(msg: WorkerInitMessage): Promise<void> {
    try {
        post({ type: "status", status: "loading" });
        const bytes = new Uint8Array(await (await fetch(msg.wasmUrl)).arrayBuffer());
        const bridge =
            msg.bridgePort && msg.bridgeSab
                ? mailboxBridge(msg.bridgePort, msg.bridgeSab, { onSend: drainEvents })
                : undefined;
        mod = await Module.load(bytes, { setupOption: msg.setupOption, bridge });

        mod.on("tickInterval", ({ us }) => {
            tickIntervalMs = Math.max(1, Math.round(us / 1000));
            if (connected) scheduleTick();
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

        post({ type: "status", status: "ready" });
    } catch (err) {
        post({ type: "status", status: "error", detail: String(err) });
    }
}

(self as unknown as DedicatedWorkerGlobalScope).onmessage = (
    ev: MessageEvent<MainToWorker & { kind?: string }>
): void => {
    const msg = ev.data as any;
    if (msg?.type === "init") {
        void init(msg);
    } else if (msg?.kind === "bt-event") {
        pendingEvents.push(msg.ev);
    } else if (msg?.type === "command" && mod) {
        drainEvents();
        switch (msg.cmd as WorkerCommandMessage["cmd"]) {
            case "cancelJob":
                mod.cancelJob(msg.job);
                break;
            case "connect": {
                let rc = mod.tryConnectBluetooth(msg.job);
                if (rc !== 0) rc = mod.findConnection(msg.job);
                if (rc === 0) {
                    connected = true;
                    lastTickAt = 0;
                    scheduleTick();
                }
                post({ type: "event", name: "connect", payload: { job: msg.job, rc } });
                break;
            }
            case "switchScreen":
                mod.switchScreen(msg.oldScreen ?? 0, msg.newScreen ?? 0, msg.job);
                break;
            case "setSetting":
                if (msg.setting) mod.setWidgetValue(msg.setting, msg.job);
                break;
            case "customCommand":
                if (msg.args?.length) mod.customCommand(msg.args, msg.job);
                break;
            case "disconnect": {
                connected = false;
                stopTicks();
                mod.disconnect();
                post({ type: "event", name: "disconnected", payload: {} });
                break;
            }
        }
        drainEvents();
    }
};
