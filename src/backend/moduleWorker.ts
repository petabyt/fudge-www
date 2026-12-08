/// <reference lib="webworker" />
import { Module } from "./runtime.js";
import { mailboxBridge, BT_EVENT, type BtEvent } from "./moduleBridge.js";
import { verifyModuleSignature, type ModuleSignature } from "./signature.js";
import { fetchWasm } from "./wasmFetch.js";

export interface WorkerInitMessage {
    type: "init";
    wasmUrl: string;
    wasmFallbackUrl?: string;
    setupOption?: string;
    /** Advisory blob signature from the manifest (log-only, never blocks). */
    signature?: ModuleSignature;
    bridgePort?: MessagePort;
    bridgeSab?: SharedArrayBuffer;
}

function post(msg: WorkerToMain): void {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
}

/** Browser brand from userAgentData ("Brave", "Google Chrome", ...) — short
 * enough for the camera's paired-device list. */
function pakClientName(): string {
    const uad = (navigator as any).userAgentData;
    const brands: { brand: string; version: string }[] = uad?.brands ?? [];
    const real = brands.filter(
        (b) => !/not/i.test(b.brand) && b.brand !== "Chromium"
    );
    return real[0]?.brand ?? "Chromium";
}

export interface WorkerSetSetting {
    name: string;
    type: number;
    value: number | string;
    /** Equalizer widgets: the complete new band array. */
    bands?: { name: string; value: number; min: number; max: number }[];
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
    /** connect: previously saved device (aux carries the pairing key). */
    saved?: { uniqueId: string; name?: string; aux?: number[] };
    /** connect: which radio the wizard granted ("bt" | "usb"). Decides the
     * on_try_connect_* handler; findConnection stays the fallback. */
    transport?: "bt" | "usb";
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
        const { bytes, url } = await fetchWasm(msg.wasmUrl, msg.wasmFallbackUrl);
        // Signature is advisory: report the verdict and move on (log-only).
        const verdict = await verifyModuleSignature(bytes, msg.signature);
        post({
            type: "event",
            name: "log",
            payload: { source: "app", text: `module signature: ${verdict}` },
        });
        if (verdict !== "ok") {
            console.warn(`module signature verification: ${verdict} (${url})`);
        }
        const bridge =
            msg.bridgePort && msg.bridgeSab
                ? mailboxBridge(msg.bridgePort, msg.bridgeSab, { onSend: drainEvents })
                : undefined;
        mod = await Module.load(bytes, {
            setupOption: msg.setupOption,
            clientName: pakClientName(),
            bridge,
        });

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
            "folder",
            "progress",
            "fileMetadata",
            "fileThumbnail",
            "saveDevice",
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
        if (connected && msg.ev.evType === BT_EVENT.DISCONNECTED) {
            // Radio-side loss (camera powered off etc.) - end the session.
            connected = false;
            stopTicks();
            post({ type: "event", name: "disconnected", payload: {} });
        }
    } else if (msg?.kind === "usb-event") {
        // USB has no module-side event callbacks; the next transfer fails
        // and the module reports the error itself. Just end the session.
        if (connected) {
            connected = false;
            stopTicks();
            post({ type: "event", name: "disconnected", payload: {} });
        }
    } else if (msg?.type === "command" && mod) {
        drainEvents();
        switch (msg.cmd as WorkerCommandMessage["cmd"]) {
            case "cancelJob":
                mod.cancelJob(msg.job);
                break;
            case "connect": {
                const saved = msg.saved
                    ? {
                          uniqueId: msg.saved.uniqueId,
                          name: msg.saved.name,
                          aux: msg.saved.aux
                              ? new Uint8Array(msg.saved.aux)
                              : null,
                      }
                    : undefined;
                let rc =
                    msg.transport === "usb"
                        ? mod.tryConnectUsb(msg.job, saved)
                        : mod.tryConnectBluetooth(msg.job, 0, saved);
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
