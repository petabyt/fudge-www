export const SAB_SIZE = 64 * 1024;
export const PAYLOAD_MAX = 16 * 1024;
export const DEFAULT_DEADLINE_MS = 10_000;

export const PAK_ERR = {
    NON_FATAL: -1,
    IO: -2,
    UNDEFINED: -3,
    PERMISSION: -4,
    UNSUPPORTED: -5,
    UNIMPLEMENTED: -6,
    DISCONNECTED: -7,
    NO_CONNECTION: -8,
    CANCELLED: -9,
    DEFERRED: -10,
} as const;

export const BT_EVENT = {
    CONNECTED: 1,
    DISCONNECTED: 2,
    GATT_CHAR_WRITTEN: 3,
    GATT_CHAR_READ: 4,
    GATT_CHAR_CHANGED: 5,
    GATT_DESC_WRITTEN: 6,
    SERVICES_DISCOVERED: 7,
} as const;

export const OFF_READY = 0;
export const OFF_SEQ = 4;
export const OFF_STATUS = 8;
export const OFF_RC = 12;
export const OFF_LEN = 16;
export const OFF_PAYLOAD = 20;

export interface BridgeRequest {
    kind: "rpc";
    seq: number;
    svc: string;
    op: string;
    args: any;
}

export interface BtEvent {
    evType: number;
    deviceId?: string;
    characteristicId?: string;
    data?: Uint8Array;
}

export type BridgeEvent = { kind: "bt-event"; ev: BtEvent };

export type BridgeMessage = BridgeRequest | BridgeEvent;

export type RpcResult =
    | { ok: true; rc: number; data?: Uint8Array }
    | { ok: false; rc: number };

export type OpResult = { rc: number; data?: Uint8Array | null };

/** Fully synchronous backend: usable directly inside wasm import calls (CLI/sim). */
export interface SyncOpBackend {
    op(op: string, args: any): OpResult;
}

export interface ModuleBridge {
    call(svc: string, op: string, args?: any, deadlineMs?: number): RpcResult;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function jsonPayload(value: unknown): Uint8Array {
    return encoder.encode(JSON.stringify(value));
}

export function parseJson<T>(data: Uint8Array): T {
    return JSON.parse(decoder.decode(data)) as T;
}

let warnedNoSab = false;

/**
 * Worker-side bridge: posts requests over a MessagePort and parks the thread
 * with Atomics.wait until the main side fills the SharedArrayBuffer reply
 * slot. Without a SAB (no cross-origin isolation) all calls degrade to
 * PAK_ERR_UNSUPPORTED.
 */
export function mailboxBridge(
    port: MessagePort,
    sab: SharedArrayBuffer | null,
    hooks: { onSend?: () => void } = {}
): ModuleBridge {
    const view = sab ? new Int32Array(sab, 0, 5) : null;
    const payloadBytes = sab ? new Uint8Array(sab, OFF_PAYLOAD, PAYLOAD_MAX) : null;
    let nextSeq = 1;

    return {
        call(svc, op, args = {}, deadlineMs = DEFAULT_DEADLINE_MS): RpcResult {
            if (!view || !payloadBytes) {
                if (!warnedNoSab) {
                    warnedNoSab = true;
                    console.warn(
                        "pak: SharedArrayBuffer unavailable (missing COOP/COEP); host calls degrade to PAK_ERR_UNSUPPORTED"
                    );
                }
                return { ok: false, rc: PAK_ERR.UNSUPPORTED };
            }
            const seq = nextSeq++;
            Atomics.store(view, OFF_SEQ / 4, seq >>> 0);
            Atomics.store(view, OFF_READY / 4, 0);
            hooks.onSend?.();
            port.postMessage({ kind: "rpc", seq, svc, op, args } satisfies BridgeRequest);

            const end = Date.now() + deadlineMs;
            for (;;) {
                const remaining = end - Date.now();
                if (remaining <= 0) return { ok: false, rc: PAK_ERR.IO };
                const why = Atomics.wait(view, OFF_READY / 4, 0, remaining);
                const ready = Atomics.load(view, OFF_READY / 4);
                const respSeq = Atomics.load(view, OFF_SEQ / 4) === seq >>> 0;
                if (ready !== 0 && respSeq) break;
                if (why === "timed-out" && !respSeq) continue;
                if (why === "timed-out" && Date.now() >= end) return { ok: false, rc: PAK_ERR.IO };
            }

            const status = Atomics.load(view, OFF_STATUS / 4);
            const rc = Atomics.load(view, OFF_RC / 4);
            if (status !== 0) return { ok: false, rc };
            const len = Math.min(Atomics.load(view, OFF_LEN / 4), PAYLOAD_MAX);
            const data = len > 0 ? payloadBytes.slice(0, len) : undefined;
            return { ok: true, rc, data };
        },
    };
}

/** In-thread bridge around a synchronous backend (CLI, tests). */
export function localBridge(backend: SyncOpBackend): ModuleBridge {
    return {
        call(_svc, op, args = {}): RpcResult {
            try {
                const r = backend.op(op, args);
                return { ok: true, rc: r.rc, data: r.data ?? undefined };
            } catch {
                return { ok: false, rc: PAK_ERR.UNDEFINED };
            }
        },
    };
}

/**
 * Main-side reply writer. btHost routes incoming rpc messages to its async
 * dispatcher and completes each one through reply().
 */
export class BridgeResponder {
    private view: Int32Array;
    private payload: Uint8Array;

    constructor(
        readonly port: MessagePort,
        readonly sab: SharedArrayBuffer
    ) {
        this.view = new Int32Array(sab, 0, 5);
        this.payload = new Uint8Array(sab, OFF_PAYLOAD, PAYLOAD_MAX);
    }

    reply(reqSeq: number, rc: number, data?: Uint8Array | null): void {
        const v = this.view;
        if (data && data.length > PAYLOAD_MAX) {
            rc = PAK_ERR.IO;
            data = null;
        }
        const len = data ? data.length : 0;
        if (data && len > 0) this.payload.set(data.subarray(0, len));
        Atomics.store(v, OFF_LEN / 4, len);
        Atomics.store(v, OFF_RC / 4, rc | 0);
        Atomics.store(v, OFF_STATUS / 4, 0);
        Atomics.store(v, OFF_SEQ / 4, reqSeq >>> 0);
        Atomics.store(v, OFF_READY / 4, 1);
        Atomics.notify(v, OFF_READY / 4);
    }

    fail(reqSeq: number, rc: number): void {
        const v = this.view;
        Atomics.store(v, OFF_LEN / 4, 0);
        Atomics.store(v, OFF_RC / 4, rc | 0);
        Atomics.store(v, OFF_STATUS / 4, 1);
        Atomics.store(v, OFF_SEQ / 4, reqSeq >>> 0);
        Atomics.store(v, OFF_READY / 4, 1);
        Atomics.notify(v, OFF_READY / 4);
    }
}

export function isRequest(msg: any): msg is BridgeRequest {
    return msg && typeof msg === "object" && msg.kind === "rpc";
}
