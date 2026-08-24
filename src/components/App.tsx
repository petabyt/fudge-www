import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Frontend } from "../pak/frontend";
import { manifests } from "../manifests";
import { getDeviceIcon } from "../deviceIcons";
import { manifestTargets, type PakModuleManifest, type PakTarget } from "../pak/manifest";

const base = import.meta.env.BASE_URL;

function DeviceIcon({ deviceType }: { deviceType: string | undefined }) {
    return (
        <span
            class="pak-icon"
            style={{ fontSize: "1.1rem" }}
            dangerouslySetInnerHTML={{ __html: getDeviceIcon(deviceType) }}
        />
    );
}

function readUrlParams(): { moduleId: string; targetIndex: number; setupOption?: string } {
    const q = new URLSearchParams(window.location.search);
    const moduleId = q.get("module") ?? undefined;
    const targetIndex = Math.max(0, parseInt(q.get("target") ?? "0", 10) || 0);
    const option = q.get("option") ?? undefined;
    return {
        // dummy is the only non-draft module and the one with a testable wasm
        moduleId: moduleId || (manifests.some((m) => m.id === "dummy") ? "dummy" : manifests[0]?.id),
        targetIndex,
        setupOption: option || undefined,
    };
}

export default function App() {
    const initial = readUrlParams();
    const [moduleId, setModuleId] = useState<string | undefined>(initial.moduleId);
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<"idle" | "loading" | "ready">("idle");
    const [props, setProps] = useState<Map<string, string>>(new Map());
    const [logs, setLogs] = useState<string[]>([]);
    const clientRef = useRef<Frontend | null>(null);
    const logBoxRef = useRef<HTMLDivElement>(null);

    const manifest: PakModuleManifest | undefined = manifests.find((m) => m.id === moduleId);
    const targetIndex = initial.targetIndex;
    const setupOption = initial.setupOption;
    const targets = manifest ? manifestTargets(manifest) : [];
    const target: PakTarget | undefined = targets[targetIndex];

    const appendLog = (line: string): void => {
        setLogs((prev) => [...prev.slice(-199), line]);
    };

    useEffect(() => {
        logBoxRef.current?.scrollTo(0, logBoxRef.current.scrollHeight);
    }, [logs]);

    const validateAndWarn = (): string | null => {
        if (!manifest) return `no module "${moduleId}" in embedded manifests`;
        if (!target) return `no target #${targetIndex} in ${manifest.name}`;
        if (
            setupOption &&
            target.setupOptions &&
            !target.setupOptions.some((o) => o.name === setupOption)
        ) {
            return `unknown option "${setupOption}" for target ${target.deviceType}`;
        }
        return null;
    };

    const loadModule = async (): Promise<void> => {
        setError(validateAndWarn());
        setStatus("loading");
        setProps(new Map());
        setLogs([]);
        try {
            clientRef.current?.terminate();
            const { client, ready } = Frontend.spawn();
            clientRef.current = client;
            client.onEvent((name, payload) => {
                if (name === "property") {
                    const p = payload as { key: string; value: string };
                    setProps((prev) => new Map(prev).set(p.key, p.value));
                    appendLog(`[property] ${p.key} = ${p.value}`);
                } else {
                    appendLog(`[${name}] ${JSON.stringify(payload)}`);
                }
            });
            await client.init({
                wasmUrl: `${base}modules/${manifest?.id}.wasm`,
                targetIndex,
                setupOption,
            });
            setStatus("ready");
        } catch (e) {
            setError(String(e));
            setStatus("idle");
        }
    };

    const discoveryUuids = (target?.bluetoothDiscovery ?? []).flatMap((d) => d.serviceUuids);
    const [connecting, setConnecting] = useState(false);

    const connectDevice = async (): Promise<void> => {
        const client = clientRef.current;
        if (!client) return;
        setConnecting(true);
        try {
            const id = await client.connectBluetooth(discoveryUuids);
            appendLog(`[connect] granted ${id}`);
        } catch (e) {
            const msg = String((e as Error)?.message ?? e);
            if (!/cancel|dismiss|choose/i.test(msg)) setError(msg);
            else appendLog("[connect] cancelled");
        } finally {
            setConnecting(false);
        }
    };

    const battery = props.get("battery-main");
    const optionTitle =
        setupOption && target?.setupOptions?.find((o) => o.name === setupOption)?.title;

    return (
        <div style={{ padding: "2rem", fontFamily: "system-ui", maxWidth: "720px", width: "100%" }}>
            <h1>libpak module loader</h1>

            <p style={{ display: "flex", gap: "0.5rem", alignItems: "center", color: "#666" }}>
                <label for="module-select">Module:</label>
                <select
                    id="module-select"
                    value={moduleId}
                    onChange={(e) => {
                        clientRef.current?.terminate();
                        clientRef.current = null;
                        setModuleId(e.currentTarget.value);
                        setStatus("idle");
                        setProps(new Map());
                        setLogs([]);
                        setError(null);
                    }}
                >
                    {!manifest && <option value={moduleId}>{moduleId}</option>}
                    {manifests.map((m) => (
                        <option value={m.id}>
                            {m.name}
                            {m.isDraft ? " (draft)" : ""}
                        </option>
                    ))}
                </select>
                <span>
                    ?target=<code>{targetIndex}</code>
                    {setupOption && (
                        <>
                            {" "}
                            &amp;option=<code>{setupOption}</code> ({optionTitle ?? "?"})
                        </>
                    )}
                </span>
            </p>

            {manifest && (
                <p style={{ color: "#666" }}>
                    module <b>{manifest.name}</b>
                    {target && (
                        <>
                            {" "}
                            — target <DeviceIcon deviceType={target.deviceType} />{" "}
                            <b>{target.deviceType}</b>
                            {target.company ? ` by ${target.company}` : ""}
                            {target.summary ? `: ${target.summary}` : ""}
                        </>
                    )}
                </p>
            )}

            <div style={{ display: "flex", gap: "0.5rem" }}>
                <button onClick={loadModule} disabled={status === "loading"}>
                    {status === "loading" ? "Loading..." : status === "ready" ? "Reload" : "Load module"}
                </button>
                <button
                    onClick={() => clientRef.current?.runTest()}
                    disabled={status !== "ready"}
                >
                    Run test
                </button>
                <button onClick={connectDevice} disabled={status !== "ready" || connecting}>
                    {connecting ? "Connecting..." : "Connect device"}
                </button>
            </div>

            {error && <p style={{ color: "#b00" }}>Error: {error}</p>}

            {status === "ready" && (
                <div style={{ marginTop: "1rem", padding: "1rem", background: "#f0f0f0" }}>
                    {[...props.entries()].map(([k, v]) => (
                        <div key={k}>
                            <b>{k}</b>: {k === "battery-main" ? `${v}%` : v}
                        </div>
                    ))}
                    {!props.size && <i>no session properties yet</i>}
                </div>
            )}

            <h3 style={{ marginBottom: "0.25rem" }}>Log</h3>
            <div
                ref={logBoxRef}
                style={{
                    height: "240px",
                    overflowY: "auto",
                    background: "#111",
                    color: "#cfc",
                    font: "12px/1.45 monospace",
                    padding: "0.5rem",
                }}
            >
                {logs.map((l, i) => (
                    <div key={i}>{l}</div>
                ))}
                {!logs.length && <span style={{ color: "#777" }}>— empty —</span>}
            </div>
        </div>
    );
}
