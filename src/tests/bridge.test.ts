import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Worker, MessageChannel } from "node:worker_threads";
import {
    BridgeResponder,
    PAK_ERR,
    SAB_SIZE,
    localBridge,
    mailboxBridge,
    type SyncOpBackend,
} from "../backend/moduleBridge.js";

// -- localBridge -----------------------------------------------------------

describe("localBridge", () => {
    const backend: SyncOpBackend = {
        op(op) {
            if (op === "ping") return { rc: 0, data: new Uint8Array([1, 2, 3]) };
            if (op === "boom") throw new Error("kaboom");
            return { rc: PAK_ERR.UNIMPLEMENTED };
        },
    };

    it("dispatches ops and returns rc/data", () => {
        const b = localBridge(backend);
        const r = b.call("svc", "ping");
        assert.equal(r.ok, true);
        assert.equal(r.rc, 0);
        assert.deepEqual(r.data, new Uint8Array([1, 2, 3]));
    });

    it("maps backend throws to PAK_ERR.UNDEFINED", () => {
        const r = localBridge(backend).call("svc", "boom");
        assert.equal(r.ok, false);
        assert.equal(r.rc, PAK_ERR.UNDEFINED);
    });
});

// -- mailboxBridge (worker-driven; the call parks via Atomics.wait) ---------

interface ScenarioOutcome {
    ok?: boolean;
    rc?: number;
    data?: number[];
    elapsedMs?: number;
}

/** Runs inside a spawned Worker: performs one blocking bridge call against
 * the port/SAB handed over by the main thread. */
export function runMailboxScenario(
    kind: string,
    port: MessagePort,
    sab: SharedArrayBuffer
): ScenarioOutcome {
    const bridge = mailboxBridge(port, sab);
    switch (kind) {
        case "roundtrip": {
            const t0 = Date.now();
            const r = bridge.call("bt", "adapters.count");
            const data = r.ok && r.data ? [...r.data] : undefined;
            return { ok: r.ok, rc: r.rc, data, elapsedMs: Date.now() - t0 };
        }
        case "timeout": {
            const t0 = Date.now();
            const r = bridge.call("bt", "never", {}, 60);
            return { ok: r.ok, rc: r.rc, elapsedMs: Date.now() - t0 };
        }
        default:
            throw new Error(`unknown scenario ${kind}`);
    }
}

function spawnScenario(
    scenario: string,
    respond: (msg: any, reply: (seq: number, data?: Uint8Array) => void) => void
): Promise<ScenarioOutcome> {
    const channel = new MessageChannel();
    const sab = new SharedArrayBuffer(SAB_SIZE);
    const responder = new BridgeResponder(
        channel.port2 as unknown as MessagePort,
        sab
    );
    channel.port2.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg.seq !== "number") return;
        respond(msg, (seq, data) => responder.reply(seq, 0, data));
    };

    const selfUrl = import.meta.url;
    const worker = new Worker(
        `const { parentPort, workerData } = require("node:worker_threads");
         parentPort.on("message", async ({ port, sab }) => {
             const mod = await import(workerData.selfUrl);
             parentPort.postMessage(
                 mod.runMailboxScenario(workerData.scenario, port, sab)
             );
         });`,
        { eval: true, workerData: { scenario, selfUrl } }
    );
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("worker timeout")), 5000);
        worker.postMessage({ port: channel.port1, sab }, [channel.port1]);
        worker.on("message", (outcome: ScenarioOutcome) => {
            clearTimeout(timer);
            void worker.terminate();
            resolve(outcome);
        });
        worker.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
        });
    });
}

describe("mailboxBridge", () => {
    it("round-trips a request/reply through the SAB", async () => {
        const out = await spawnScenario("roundtrip", (_msg, reply) =>
            reply(_msg.seq, new Uint8Array([9, 8, 7]))
        );
        assert.equal(out.ok, true);
        assert.equal(out.rc, 0);
        assert.deepEqual(out.data, [9, 8, 7]);
        // Replies must arrive promptly, not via deadline.
        assert.ok((out.elapsedMs ?? Infinity) < 2000);
    });

    it("rejects a stale-seq reply and accepts the matching one", async () => {
        const out = await spawnScenario("roundtrip", (msg, reply) => {
            reply(msg.seq + 999, new Uint8Array([1])); // stale - wrong seq
            setTimeout(() => reply(msg.seq, new Uint8Array([42])), 10);
        });
        assert.equal(out.ok, true);
        assert.deepEqual(out.data, [42]);
    });

    it("times out into PAK_ERR.IO when nothing replies", async () => {
        const out = await spawnScenario("timeout", () => {
            /* silence */
        });
        assert.equal(out.ok, false);
        assert.equal(out.rc, PAK_ERR.IO);
        assert.ok((out.elapsedMs ?? 0) >= 55);
    });

    it("degrades to PAK_ERR.UNSUPPORTED without a SAB", () => {
        const channel = new MessageChannel();
        const b = mailboxBridge(channel.port1 as unknown as MessagePort, null);
        const r = b.call("bt", "anything");
        assert.equal(r.ok, false);
        assert.equal(r.rc, PAK_ERR.UNSUPPORTED);
        channel.port1.close();
        channel.port2.close();
    });
});
