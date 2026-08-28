import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Frontend } from "../backend/frontend";
import { PakScreen, WidgetType } from "../backend/libpak.js";
import { manifests } from "../manifests";
import {
    groupTargets,
    manifestTargets,
    webDemoRunnable,
    wasmBlobName,
    type PakModuleManifest,
    type PakTarget,
    type TargetMember,
} from "../backend/manifest";
import {
    Connecting,
    OptionPicker,
    TargetGrid,
    TransportPicker,
    UnsupportedTarget,
    type ConnPhase,
} from "../screens/Connecting";
import { Session } from "../screens/Session";
import type { DecodedWidget } from "./types";

const base = import.meta.env.BASE_URL;
const CONNECT_JOB = 1;

type Step = "target" | "transport" | "option" | "connecting" | "dashboard";

interface Selection {
    company?: string;
    deviceType?: string;
    transport?: number;
    moduleId?: string;
    targetIndex?: number;
    setupOption?: string;
}

/** A history entry: selection params + which screen is showing. Unsupported
 * (JS-module) targets have no screen of their own - the dialog is derived
 * in render whenever the selected manifest isn't web-runnable. */
interface Route {
    sel: Selection;
    screen?: "transport" | "option" | "connecting" | "dashboard";
}

function parseRoute(search: string): Route {
    const q = new URLSearchParams(search);
    return {
        sel: {
            company: q.has("company") ? q.get("company")! : undefined,
            deviceType: q.has("type") ? q.get("type")! : undefined,
            transport: q.has("transport")
                ? parseInt(q.get("transport") ?? "", 10) || undefined
                : undefined,
            moduleId: q.has("module") ? q.get("module")! : undefined,
            targetIndex: q.has("target")
                ? Math.max(0, parseInt(q.get("target") ?? "0", 10) || 0)
                : undefined,
            setupOption: q.has("option") ? q.get("option")! : undefined,
        },
        screen: (q.get("screen") as Route["screen"]) ?? undefined,
    };
}

function resolveTarget(sel: Selection): {
    m?: PakModuleManifest;
    t?: PakTarget;
} {
    const m = manifests.find((x) => x.id === sel.moduleId);
    const t =
        m && sel.targetIndex !== undefined
            ? manifestTargets(m)[sel.targetIndex]
            : undefined;
    return { m, t };
}

/** Screen implied by bare URLs (no explicit screen=). */
function inferScreen(
    sel: Selection
): "transport" | "option" | "connecting" | undefined {
    if (sel.targetIndex === undefined)
        return sel.company ? "transport" : undefined;
    return resolveTarget(sel).t?.setupOptions?.length ? "option" : "connecting";
}

function routeUrl(r: Route): string {
    const q = new URLSearchParams();
    if (r.sel.company) q.set("company", r.sel.company);
    if (r.sel.deviceType) q.set("type", r.sel.deviceType);
    if (r.sel.transport !== undefined)
        q.set("transport", String(r.sel.transport));
    if (r.sel.moduleId) q.set("module", r.sel.moduleId);
    if (r.sel.targetIndex !== undefined)
        q.set("target", String(r.sel.targetIndex));
    if (r.sel.setupOption) q.set("option", r.sel.setupOption);
    if (r.screen) q.set("screen", r.screen);
    const qs = q.toString();
    return `${location.pathname}${qs ? `?${qs}` : ""}`;
}

function viewStep(r: Route): Step {
    if (r.sel.targetIndex === undefined)
        return r.sel.company ? "transport" : "target";
    return r.screen ?? inferScreen(r.sel) ?? "connecting";
}

export default function App() {
    const initial = parseRoute(window.location.search);
    const [sel, setSel] = useState<Selection>(initial.sel);
    const manifest: PakModuleManifest | undefined = manifests.find(
        (m) => m.id === sel.moduleId
    );
    const targets = manifest ? manifestTargets(manifest) : [];
    const target: PakTarget | undefined =
        sel.targetIndex !== undefined ? targets[sel.targetIndex] : undefined;

    const [step, setStep] = useState<Step>(() => viewStep(initial));

    const clientRef = useRef<Frontend | null>(null);
    const runIdRef = useRef(0);
    const autoStartedRef = useRef(false);
    const cancelReqRef = useRef(false);
    const forceCancelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const seqRef = useRef(0);
    const sessionLiveRef = useRef(false);

    const [connPhase, setConnPhase] = useState<ConnPhase>("idle");
    const [connError, setConnError] = useState<string | null>(null);
    const [cancelPending, setCancelPending] = useState(false);
    const [percent, setPercent] = useState<number | null>(null);
    const [logs, setLogs] = useState<string[]>([]);
    const [props, setProps] = useState<Map<string, string>>(new Map());
    const [widgets, setWidgets] = useState<Map<string, DecodedWidget>>(
        new Map()
    );
    const [supportedScreens, setSupportedScreens] = useState<Set<number>>(
        new Set()
    );
    const [pakScreen, setPakScreen] = useState<number>(PakScreen.DASHBOARD);

    /** Latest step/phase/sel for use inside the stable popstate handler. */
    const navRef = useRef({ step, connPhase, sel });
    navRef.current = { step, connPhase, sel };

    // -- history --------------------------------------------------------------
    // Two writers only: programmatic pushes apply their own state right
    // away, and the popstate handler below handles browser-initiated moves.

    const applyRoute = (r: Route): void => {
        setSel(r.sel);
        setStep(viewStep(r));
    };

    const pushRoute = (r: Route): void => {
        history.pushState(
            { fudgeApp: ++seqRef.current },
            "",
            routeUrl(r)
        );
        applyRoute(r);
    };

    const replaceRoute = (r: Route): void => {
        history.replaceState(
            { fudgeApp: seqRef.current },
            "",
            routeUrl(r)
        );
        applyRoute(r);
    };

    const leaveToGrid = (): void => {
        const grid: Route = { sel: {} };
        history.replaceState({ fudgeApp: seqRef.current }, "", routeUrl(grid));
        applyRoute(grid);
    };

    /** Back-like exit from the current screen. Uses real history.back() when
     * the current entry is one we pushed (marker > root), so stale forward
     * entries don't linger; otherwise rewrites to the fallback in place so
     * Back never exits the site unexpectedly. */
    const goBack = (fallback: Route): void => {
        const mark = (history.state as { fudgeApp?: number } | null)?.fudgeApp;
        if (mark !== undefined && mark > 0) {
            history.back();
        } else {
            history.replaceState({ fudgeApp: seqRef.current }, "", routeUrl(fallback));
            applyRoute(fallback);
        }
    };

    const appendLog = (line: string): void => {
        setLogs((prev) => [...prev.slice(-199), line]);
    };

    const company = target?.company ?? target?.companies?.[0] ?? manifest?.name;

    /** Reset all per-session state. */
    const resetSession = (): void => {
        setProps(new Map());
        setWidgets(new Map());
        setSupportedScreens(new Set());
        setPakScreen(PakScreen.DASHBOARD);
        setPercent(null);
        setConnError(null);
    };

    const routeEvent = (name: string, payload: unknown): void => {
        switch (name) {
            case "log": {
                const p = payload as { source: string; text: string };
                appendLog(`${p.source}: ${p.text}`);
                break;
            }
            case "property": {
                const p = payload as { key: string; value: string };
                setProps((prev) => new Map(prev).set(p.key, p.value));
                break;
            }
            case "progress": {
                const p = payload as { job: number; percent: number };
                if (p.job === CONNECT_JOB) setPercent(p.percent);
                break;
            }
            case "widget": {
                const w = payload as DecodedWidget;
                setWidgets((prev) => new Map(prev).set(w.name, w));
                break;
            }
            case "screen": {
                const p = payload as { screen: number; supported: boolean };
                setSupportedScreens((prev) => {
                    const next = new Set(prev);
                    if (p.supported) next.add(p.screen);
                    else next.delete(p.screen);
                    return next;
                });
                break;
            }
            default:
                break;
        }
    };

    /**
     * Full connect flow for one target. The radio picker opens first so it
     * runs inside the entering user gesture; wasm load and on_try_connect
     * run concurrently behind it.
     */
    const startConnection = async (
        m: PakModuleManifest,
        t: PakTarget,
        option?: string
    ): Promise<void> => {
        const runId = ++runIdRef.current;
        clientRef.current?.terminate();
        if (forceCancelTimer.current) {
            clearTimeout(forceCancelTimer.current);
            forceCancelTimer.current = null;
        }
        cancelReqRef.current = false;
        setCancelPending(false);
        resetSession();
        setLogs([]);
        setConnPhase("loading");

        const { client, ready } = Frontend.spawn();
        clientRef.current = client;
        client.onEvent((name, payload) => {
            if (runIdRef.current === runId) routeEvent(name, payload);
        });
        // Kick off wasm load immediately; completion arrives via `ready`.
        void client.init({
            wasmUrl: `${base}modules/${wasmBlobName(m)}`,
            setupOption: option,
        });

        // Radio grant: opens the Web Bluetooth/Serial picker in-gesture.
        // Targets with no bluetooth filter (e.g. the dummy module) have
        // nothing to pick - skip pairing and fall straight through to
        // on_find_connection. Otherwise pair using the target's filters.
        const disc = t.bluetoothFilter ?? [];
        const uuids = disc.flatMap((d) => d.serviceUuids ?? []);
        const classic = disc.some((d) => d.classic);
        // "CMF.*" -> namePrefix "CMF"; fancier regexes can't cross into Web
        // Bluetooth, and mfgData/mfgDataMask stay unmapped for now.
        const prefixes = disc
            .map((d) => d.namePattern?.replace(/\.\*$/, ""))
            .filter((p): p is string => !!p);
        if (!uuids.length && !prefixes.length) {
            appendLog("[connect] no device filter - skipping pairing");
        } else {
            try {
                await client.connectBluetooth(uuids, prefixes, { classic });
                if (runIdRef.current !== runId) return;
                appendLog("[connect] device granted");
            } catch (e) {
                if (runIdRef.current !== runId) return;
                const msg = String((e as Error)?.message ?? e);
                appendLog(`[connect] ${msg}`);
                if (/gesture|user activation/i.test(msg)) {
                    // Deep link without a gesture: let the user click instead.
                    setConnPhase("picker");
                } else if (/cancel|dismiss|choose|no devices/i.test(msg)) {
                    // Pairing dialog was closed: stay here so the user can
                    // retry or exit via Cancel.
                    setConnPhase("failed");
                } else {
                    setConnPhase("failed");
                    setConnError(msg);
                }
                return;
            }
        }

        try {
            await ready;
        } catch (e) {
            if (runIdRef.current !== runId) return;
            setConnPhase("failed");
            setConnError(String(e));
            return;
        }
        if (runIdRef.current !== runId) return;

        setConnPhase("connecting");
        appendLog("[connect] running on_try_connect...");
        const rc = await client.connect(CONNECT_JOB);
        if (runIdRef.current !== runId) return;

        if (cancelReqRef.current) {
            // Cancel was requested while the job ran; the module acknowledged
            // it (or the force timer fired) - wind down and go back.
            teardown();
            goBack({ sel: {} });
            return;
        }

        if (rc === 0) {
            setPakScreen(PakScreen.DASHBOARD);
            client.switchScreen(PakScreen.NONE, PakScreen.DASHBOARD, CONNECT_JOB);
            setPercent(100);
            sessionLiveRef.current = true;
            replaceRoute({
                sel: {
                    moduleId: m.id,
                    targetIndex: Math.max(0, targets.indexOf(t)),
                    setupOption: option,
                },
                screen: "dashboard",
            });
        } else {
            appendLog(`[connect] connection failed (rc=${rc})`);
            setConnPhase("failed");
            setConnError(`connection failed (rc=${rc})`);
        }
    };

    /** Kill the current worker/session and reset cancel bookkeeping. */
    const teardown = (): void => {
        sessionLiveRef.current = false;
        runIdRef.current++;
        if (forceCancelTimer.current) {
            clearTimeout(forceCancelTimer.current);
            forceCancelTimer.current = null;
        }
        cancelReqRef.current = false;
        setCancelPending(false);
        try {
            clientRef.current?.terminate();
        } catch {
            /* already gone */
        }
        clientRef.current = null;
    };

    // -- history effects -------------------------------------------------------

    // Browser-initiated navigation: reconcile state from the URL. Never
    // pushes; leaving a live dashboard session tears down and rewrites to
    // the grid. Landing on a connecting entry goes idle (no auto-retry).
    useEffect(() => {
        const onPop = (): void => {
            const next = parseRoute(location.search);
            const cur = navRef.current;

            const staysInSession =
                clientRef.current !== null &&
                next.screen === "dashboard" &&
                next.sel.moduleId === cur.sel.moduleId &&
                next.sel.targetIndex === cur.sel.targetIndex;
            if (clientRef.current && !staysInSession) {
                if (cur.connPhase === "connecting")
                    clientRef.current.cancelJob(CONNECT_JOB);
                const wasLive = sessionLiveRef.current;
                teardown();
                resetSession();
                setLogs([]);
                if (wasLive) {
                    leaveToGrid();
                    return;
                }
            }

            if (next.screen === "dashboard" && !clientRef.current) {
                leaveToGrid();
                return;
            }

            applyRoute(next);
            if (viewStep(next) === "connecting") setConnPhase("idle");
        };
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Mount: normalize legacy deep links (?module&target without screen=)
    // into a marked root entry, then keep their auto-connect behavior - only
    // history entries take the idle path instead.
    useEffect(() => {
        const onBeforeUnload = (e: BeforeUnloadEvent): void => {
            if (!sessionLiveRef.current) return;
            e.preventDefault();
            e.returnValue = "";
        };
        window.addEventListener("beforeunload", onBeforeUnload);
        return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }, []);

    useEffect(() => {
        if (initial.screen === "dashboard") {
            leaveToGrid();
            return;
        }
        if (initial.sel.targetIndex !== undefined && !initial.screen) {
            const m = resolveTarget(initial.sel).m;
            const screen =
                m && webDemoRunnable(m) ? inferScreen(initial.sel) : undefined;
            history.replaceState(
                { fudgeApp: 0 },
                "",
                routeUrl({ sel: initial.sel, screen })
            );
        }
        if (autoStartedRef.current) return;
        const { m, t } = resolveTarget(initial.sel);
        if (m && t && webDemoRunnable(m) && viewStep(initial) === "connecting") {
            autoStartedRef.current = true;
            setConnPhase("loading");
            void startConnection(m, t, initial.sel.setupOption);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const chooseGroup = (company: string, deviceType: string): void => {
        pushRoute({
            sel: { company, deviceType },
            screen: "transport",
        });
    };

    const chooseTransport = (transport: number, member: TargetMember): void => {
        const m = member.manifest;
        const t = member.target;
        const options = (t.setupOptions ?? []).filter(
            (o) => o.transport === transport
        );
        const setupOption = options.length === 1 ? options[0].name : undefined;
        const selNext: Selection = {
            ...sel,
            transport,
            moduleId: m.id,
            targetIndex: member.index,
            setupOption,
        };
        const runnable = webDemoRunnable(m);
        if (!runnable) {
            pushRoute({ sel: selNext });
            return;
        }
        if (options.length > 1) {
            pushRoute({ sel: selNext, screen: "option" });
            return;
        }
        pushRoute({ sel: selNext, screen: "connecting" });
        void startConnection(m, t, setupOption);
    };

    const chooseOption = (optionName?: string): void => {
        const selNext: Selection = { ...sel, setupOption: optionName };
        pushRoute({ sel: selNext, screen: "connecting" });
        if (manifest && target) void startConnection(manifest, target, optionName);
    };

    const cancelConnect = (): void => {
        const c = clientRef.current;
        if (!c || cancelReqRef.current) return;
        if (connPhase === "connecting") {
            // Module is blocked inside on_try_connect: flag the job cancelled
            // (pak_rt_is_job_cancelled) and let it wind down gracefully.
            cancelReqRef.current = true;
            setCancelPending(true);
            appendLog("[connect] cancel requested...");
            c.cancelJob(CONNECT_JOB);
            // Modules that never poll the flag still get killed eventually.
            forceCancelTimer.current = setTimeout(() => {
                teardown();
                goBack({ sel: {} });
            }, 5000);
            return;
        }
        // No module code in flight: safe to kill outright.
        teardown();
        goBack({ sel: {} });
    };

    const sendSetting = (w: DecodedWidget, value: number | string): void => {
        // Per libpak semantics: a widget change updates the value host-side
        // and on_setting_changed merely notifies the module - no echo is
        // expected. This map IS the host-side store, so apply the new value
        // here immediately (tick-driven re-renders would otherwise reset the
        // controls); genuine pak_rt_set_widget events still overwrite it.
        setWidgets((prev) => {
            const cur = prev.get(w.name);
            if (!cur) return prev;
            const next: DecodedWidget = { ...cur, value };
            if (w.type === WidgetType.Slider && cur.slider) {
                next.slider = { ...cur.slider, v: Number(value) };
            }
            return new Map(prev).set(w.name, next);
        });
        clientRef.current?.setSetting({ name: w.name, type: w.type, value });
    };

    /** Debug terminal line -> on_custom_command argv. */
    const sendCommand = (line: string): void => {
        const args = line.trim().split(/\s+/).filter(Boolean);
        if (!args.length) return;
        appendLog(`> ${args.join(" ")}`);
        clientRef.current?.customCommand(args);
    };

    const selectPakScreen = (screen: number): void => {
        setPakScreen((prev) => {
            if (prev === screen) return prev;
            clientRef.current?.switchScreen(prev, screen);
            return screen;
        });
    };

    const disconnectDevice = async (): Promise<void> => {
        const c = clientRef.current;
        if (c) {
            // Let on_disconnect run in the worker first - posting it after
            // teardown() would send it to a terminated worker and hang.
            // Race with a timeout so a dead worker can't block navigation.
            await Promise.race([
                c.disconnect().catch(() => {}),
                new Promise((r) => setTimeout(r, 2000)),
            ]);
        }
        teardown();
        resetSession();
        setLogs([]);
        leaveToGrid();
    };

    // Unsupported (JS) targets: the dialog is derived from the selection, not
    // a step of its own, so Back from it works like any other screen.
    const unsupported =
        step !== "target" &&
        !!manifest &&
        !!target &&
        !webDemoRunnable(manifest);
    if (unsupported && target && manifest) {
        return (
            <div class="app-wrap">
                <UnsupportedTarget
                    company={company}
                    deviceType={target.deviceType}
                    onClose={() => goBack({ sel: {} })}
                />
            </div>
        );
    }

    if (step === "transport" && sel.company && sel.deviceType) {
        const group = groupTargets(manifests).find(
            (g) => g.company === sel.company && g.deviceType === sel.deviceType
        );
        if (group) {
            return (
                <div class="app-wrap">
                    <h1>{group.company}</h1>
                    <TransportPicker
                        group={group}
                        onBack={() => goBack({ sel: {} })}
                        onProceed={chooseTransport}
                    />
                </div>
            );
        }
    }

    if (step === "option" && target && manifest) {
        return (
            <div class="app-wrap">
                <h1>{sel.company ?? manifest.name}</h1>
                <OptionPicker
                    target={target}
                    transport={sel.transport}
                    onBack={() =>
                        goBack(
                            sel.company && sel.deviceType
                                ? {
                                      sel: {
                                          company: sel.company,
                                          deviceType: sel.deviceType,
                                      },
                                      screen: "transport",
                                  }
                                : { sel: {} }
                        )
                    }
                    onProceed={chooseOption}
                />
            </div>
        );
    }

    if (step === "connecting" && target) {
        return (
            <div class="app-wrap">
                <Connecting
                    company={company}
                    deviceType={target.deviceType}
                    phase={connPhase}
                    percent={percent}
                    logs={logs}
                    error={connError}
                    cancelling={cancelPending}
                    onCancel={cancelConnect}
                    onRetry={() =>
                        manifest &&
                        void startConnection(manifest, target, sel.setupOption)
                    }
                />
            </div>
        );
    }

    if (step === "dashboard" && target) {
        return (
            <Session
                company={company}
                deviceType={target.deviceType}
                props={props}
                widgets={[...widgets.values()]}
                logs={logs}
                screens={[...supportedScreens]}
                activeScreen={pakScreen}
                onSelectScreen={selectPakScreen}
                onSetting={sendSetting}
                onCommand={sendCommand}
                onDisconnect={() => void disconnectDevice()}
            />
        );
    }

    return (
        <div class="app-wrap">
            <h1>Choose a device</h1>
            <p>The web-based client is still a work in progress and may not work well yet.</p>
            <TargetGrid onSelect={chooseGroup} />
        </div>
    );
}
