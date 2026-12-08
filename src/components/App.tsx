import { h } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { Frontend } from "../backend/frontend";
import { browserApiStatus, type ApiHint, type RadioKind } from "../backend/apiCheck";
import { isLinuxPlatform } from "../backend/platform";
import { PakScreen, PakTransport, WidgetType } from "../backend/libpak.js";
import { manifests as bundledManifests } from "../manifests";
import { loadExternalManifest, moduleWasmUrl, moduleWasmFallbackUrl } from "../backend/externalManifest";
import {
    bondRequiredUuids,
    findGroup,
    groupChoices,
    manifestTargets,
    targetTransports,
    webDemoChoice,
    webDemoRunnable,
    type PakModuleManifest,
    type PakTarget,
    type SetupChoice,
} from "../backend/manifest";
import {
    Connecting,
    TargetGrid,
    BrowserSupportPanel,
    type ConnPhase,
} from "../screens/Connecting";
import { AdvDump } from "../screens/AdvDump";
import { Session } from "../screens/Session";
import { Sidebar } from "../screens/Sidebar";
import { Modules } from "../screens/Modules";
import { About } from "../screens/About";
import { ActionBar } from "./ActionBar";
import { DeviceIcon, TransportIcon, DeleteIcon } from "./deviceIcons";
import {
    SavedDeviceStore,
    base64Decode,
    base64Encode,
    type SavedDevice,
} from "../backend/savedDevices";
import { deviceNoun, type DecodedWidget } from "./types";

const base = import.meta.env.BASE_URL;
const CONNECT_JOB = 1;

/** Linux bluetoothd crashes on multi-UUID discovery filters, so the BLE
 * picker always runs accept-all there. */
const NO_FILTER = isLinuxPlatform();

type Step = "target" | "transport" | "connecting" | "dashboard" | "modules" | "about";

interface Selection {
    company?: string;
    deviceType?: string;
    transport?: number;
    moduleId?: string;
    targetIndex?: number;
    setupOption?: string;
    source?: string;
}

/** A history entry: selection params + which screen is showing. Unsupported
 * (JS-module) targets have no screen of their own - the dialog is derived
 * in render whenever the selected manifest isn't web-runnable. "modules"
 * and "about" are app screens: context-free, no target/option required. */
interface Route {
    sel: Selection;
    screen?: "transport" | "option" | "connecting" | "dashboard" | "modules" | "about";
}

/** Transport a selection effectively uses: explicit ?transport=, else the
 * setup option's declared transport (covers option-only deep links). */
function effectiveTransport(
    sel: Selection,
    t: PakTarget | undefined
): number | undefined {
    return (
        sel.transport ??
        t?.setupOptions?.find((o) => o.name === sel.setupOption)?.transport
    );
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
            source: q.get("source") ?? undefined,
        },
        screen: (q.get("screen") as Route["screen"]) ?? undefined,
    };
}

function routeHelpers(manifests: PakModuleManifest[]) {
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

function groupForSel(sel: Selection): ReturnType<typeof findGroup> {
    if (sel.company && sel.deviceType)
        return findGroup(manifests, sel.company, sel.deviceType, sel.source);
    const { m, t } = resolveTarget(sel);
    if (!m || !t) return undefined;
    return findGroup(
        manifests,
        t.company ?? t.companies?.[0] ?? m.name,
        t.deviceType,
        m.externalUrl ? m.id : undefined
    );
}

function selFromChoice(
    company: string,
    deviceType: string,
    c: SetupChoice,
    source?: string
): Selection {
    return {
        company,
        deviceType,
        transport: c.transport,
        moduleId: c.member.manifest.id,
        targetIndex: c.member.index,
        setupOption: c.option?.name,
        source,
    };
}

/** Fill module/target when a company group has exactly one runnable choice. */
function expandSel(sel: Selection): Selection {
    if (sel.targetIndex !== undefined || !sel.company || !sel.deviceType)
        return sel;
    const g = findGroup(manifests, sel.company, sel.deviceType, sel.source);
    if (!g) return sel;
    const choices = groupChoices(g);
    if (choices.length !== 1) return sel;
    return selFromChoice(sel.company, sel.deviceType, choices[0], sel.source);
}

/** Pin a selection down to one manifest target plus a setup option that the
 * target actually offers. Resolution order: explicit targetIndex, then a
 * single-member company/deviceType group, then the target offering
 * sel.setupOption. The setup option defines the module session (module-side
 * setup, saved aux), so when the pinned target doesn't offer it, the target
 * relocates to one that does; when no target does, the option is dropped.
 * Returns undefined when no target can be pinned at all. */
function resolveSel(
    sel: Selection
): { m: PakModuleManifest; t: PakTarget; index: number; option?: string } | undefined {
    const group =
        sel.company && sel.deviceType
            ? findGroup(manifests, sel.company, sel.deviceType, sel.source)
            : undefined;
    const m = sel.moduleId
        ? manifests.find((x) => x.id === sel.moduleId)
        : group && group.members.length === 1
          ? group.members[0].manifest
          : undefined;
    if (!m) return undefined;
    const targets = manifestTargets(m);
    const offers = (t: PakTarget, o: string): boolean =>
        !!t.setupOptions?.some((x) => x.name === o);
    let index: number | undefined =
        sel.targetIndex !== undefined && sel.targetIndex < targets.length
            ? sel.targetIndex
            : undefined;
    if (index === undefined && group) {
        const mem = group.members.filter((x) => x.manifest.id === m.id);
        // a multi-member group cannot pin one target until a choice is made
        if (mem.length === 1) index = mem[0].index;
    }
    if (sel.setupOption) {
        const cur = index !== undefined ? targets[index] : undefined;
        if (!cur || !offers(cur, sel.setupOption)) {
            const alt = targets.findIndex((t) => offers(t, sel.setupOption!));
            if (alt >= 0) index = alt;
        }
    }
    if (index === undefined) return undefined;
    const t = targets[index];
    return {
        m,
        t,
        index,
        option:
            sel.setupOption && offers(t, sel.setupOption)
                ? sel.setupOption
                : undefined,
    };
}

/** Enforce the session invariant: target and setup option are always known
 * and consistent before a connecting/dashboard screen. Unresolvable
 * selections keep their group-level params (the device picker can still
 * list choices) and lose screens that require a resolved target; a dropped
 * (stale) option downgrades connecting/dashboard to the option screen. */
function normalizeRoute(r: Route): Route {
    // App screens are context-free: no target/option invariant applies, and
    // any accompanying selection params are irrelevant.
    if (r.screen === "modules" || r.screen === "about")
        return { sel: {}, screen: r.screen };
    const res = resolveSel(r.sel);
    if (!res) {
        return {
            sel: {
                company: r.sel.company,
                deviceType: r.sel.deviceType,
                transport: r.sel.transport,
                source: r.sel.source,
            },
            screen: undefined,
        };
    }
    const optionKnown =
        res.option !== undefined || !res.t.setupOptions?.length;
    return {
        sel: {
            ...r.sel,
            moduleId: res.m.id,
            targetIndex: res.index,
            setupOption: res.option,
        },
        screen:
            r.screen === "connecting" || r.screen === "dashboard"
                ? optionKnown
                    ? r.screen
                    : undefined
                : r.screen,
    };
}

/** Screen implied by bare URLs (no explicit screen=). */
function inferScreen(
    sel: Selection
): "transport" | "connecting" | undefined {
    if (sel.targetIndex === undefined)
        return sel.company ? "transport" : undefined;
    if (sel.setupOption) return "connecting";
    const g = groupForSel(sel);
    if (g && groupChoices(g).length > 1) return "transport";
    return "connecting";
}

return { resolveTarget, groupForSel, selFromChoice, expandSel, resolveSel, normalizeRoute, inferScreen };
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
    if (r.sel.source) q.set("source", r.sel.source);
    if (r.screen) q.set("screen", r.screen);
    const moduleUrl = new URLSearchParams(location.search).get("moduleUrl");
    if (moduleUrl) q.set("moduleUrl", moduleUrl);
    const qs = q.toString();
    return `${location.pathname}${qs ? `?${qs}` : ""}`;
}

function routeStep(r: Route, inferScreen: (sel: Selection) => "transport" | "connecting" | undefined): Step {
    if (r.screen === "dashboard") return "dashboard";
    if (r.screen === "modules" || r.screen === "about") return r.screen;
    if (r.sel.targetIndex === undefined)
        return r.sel.company ? "transport" : "target";
    if (r.screen === "transport" || r.screen === "option") return "transport";
    return r.screen ?? inferScreen(r.sel) ?? "connecting";
}

/** Which radios a target's setup option needs, from its transports. */
function neededRadios(t: PakTarget | undefined, option?: string): RadioKind[] {
    if (!t) return [];
    const transports = new Set<number>();
    for (const o of t.setupOptions ?? []) {
        if (option === undefined || o.name === option)
            transports.add(o.transport);
    }
    // The option filter found nothing (option missing, unknown, or the
    // target has no setup options at all): every transport the target
    // offers is a candidate — its filters prove which radios it speaks.
    if (!transports.size)
        for (const tr of targetTransports(t)) transports.add(tr);
    const out: RadioKind[] = [];
    if (transports.has(PakTransport.BLUETOOTH)) out.push("ble", "classic");
    if (transports.has(PakTransport.USB)) out.push("usb");
    if (
        transports.has(PakTransport.WIFI_AP) ||
        transports.has(PakTransport.HOST_WIFI_AP) ||
        transports.has(PakTransport.LOCAL_NETWORK_UDP) ||
        transports.has(PakTransport.INTERNET)
    )
        out.push("wifi");
    return out;
}

/** Turn a connect-failure message into a missing-API hint when the failure
 * was caused by an unavailable/disabled browser API (else null). */
/** Turn a failure message into a hint about which browser APIs are missing
 * — or null when the failure looks unrelated to the browser. */
function describeApiError(msg: string, option: string | undefined, t: PakTarget | undefined): ApiHint | null {
    const st = browserApiStatus();
    const needed = neededRadios(t, option);
    const transports = !t
        ? []
        : (t.setupOptions ?? [])
              .filter((o) => option === undefined || o.name === option)
              .map((o) => o.transport);

    let hint: ApiHint | null = null;

    if (/no cross-origin isolation|bridge unavailable/i.test(msg) || (!st.isolated && needed.some((r) => r !== "wifi"))) {
        hint = { reason: "isolated", radios: needed.filter((r) => r !== "wifi"), fromFailure: true };
    } else if (/globally disabled/i.test(msg)) {
        // "…API globally disabled." — the browser has the API but it's
        // switched off (e.g. Brave's Web Bluetooth toggle). The quick check
        // can't see this: navigator.bluetooth still exists, so name the API
        // from the message itself, falling back to what the target needs.
        const fromMsg: RadioKind[] = [];
        if (/web bluetooth/i.test(msg)) fromMsg.push("ble");
        if (/serial/i.test(msg)) fromMsg.push("classic");
        if (/usb/i.test(msg)) fromMsg.push("usb");
        hint = {
            reason: "apis",
            radios: fromMsg.length ? fromMsg : needed,
            fromFailure: true,
        };
    } else if (/neither web bluetooth nor web serial|not supported by this browser/i.test(msg) || !st.secure) {
        const missing = needed.filter((r) => {
            if (r === "ble") return !st.hasBle;
            if (r === "classic") return !st.hasSerial;
            if (r === "usb") return !st.hasUsb;
            return !st.secure;
        });
        if (missing.length || !st.secure)
            hint = {
                reason: st.secure ? "apis" : "insecure",
                radios: missing,
                fromFailure: true,
            };
    }

    // TODO: temporary diagnostic for the empty-panel bug — remove once the
    // culprit is confirmed.
    console.log(
        "[api-hint]",
        JSON.stringify({
            msg,
            option: option ?? null,
            hasTarget: !!t,
            targetDeviceType: t?.deviceType,
            transports,
            needed,
            hint,
        })
    );

    return hint;
}

/** "last connected 3 hours ago" style label. */
function lastConnected(ts: number): string {
    const s = Math.max(0, Date.now() - ts) / 1000;
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
    const d = Math.floor(h / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** Icon + the transport the saved record was connected through. Resolved
 * through the target/option invariant so stale targetIndex records show the
 * right device glyph. */
function SavedTargetBits({ rec, resolveSel }: { rec: SavedDevice; resolveSel: ReturnType<typeof routeHelpers>["resolveSel"] }) {
    const res = resolveSel({
        moduleId: rec.manifestId,
        targetIndex: rec.targetIndex,
        setupOption: rec.setupOption,
    });
    return (
        <>
            <DeviceIcon
                deviceType={res?.t.deviceType}
                class="app-saved-icon"
            />
            <TransportIcon transport={rec.transport} class="app-saved-ticon" />
        </>
    );
}

export default function App() {
    const [url, setUrl] = useState(() => new URLSearchParams(location.search).get("moduleUrl"));
    const [loaded, setLoaded] = useState<{ url: string; manifest?: PakModuleManifest; error?: string } | null>(null);
    useEffect(() => {
        const onPop = (): void => setUrl(new URLSearchParams(location.search).get("moduleUrl"));
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, []);
    useEffect(() => {
        if (!url) return;
        const controller = new AbortController();
        void loadExternalManifest(url, controller.signal).then(
            (manifest) => setLoaded({ url, manifest }),
            (error) => { if (!controller.signal.aborted) setLoaded({ url, error: String(error) }); }
        );
        return () => controller.abort();
    }, [url]);
    if (url && loaded?.url !== url) {
        // Placeholder: Daniel to provide external module loading copy.
        return <div class="app-shell"><div class="app-content">[Loading external module…]</div></div>;
    }
    const external = url ? loaded?.manifest : undefined;
    return <AppSession key={url ?? "built-in"} manifests={external ? [external, ...bundledManifests] : bundledManifests} externalOnly={!!url} externalError={url ? loaded?.error : undefined} />;
}

function AppSession({ manifests, externalOnly, externalError }: { manifests: PakModuleManifest[]; externalOnly: boolean; externalError?: string }) {
    const { resolveTarget, groupForSel, selFromChoice, expandSel, resolveSel, normalizeRoute, inferScreen } = routeHelpers(manifests);
    const viewStep = (r: Route): Step => routeStep(r, inferScreen);
    const initial = normalizeRoute(parseRoute(window.location.search));
    const [sel, setSel] = useState<Selection>(initial.sel);
    const manifest: PakModuleManifest | undefined = manifests.find(
        (m) => m.id === sel.moduleId
    );
    const targets = manifest ? manifestTargets(manifest) : [];
    const target: PakTarget | undefined =
        sel.targetIndex !== undefined ? targets[sel.targetIndex] : undefined;

    const [step, setStep] = useState<Step>(() => viewStep(initial));
    const [blocked, setBlocked] = useState<{
        company: string;
        deviceType: string;
        source?: string;
    } | null>(null);

    const clientRef = useRef<Frontend | null>(null);
    const runIdRef = useRef(0);
    const autoStartedRef = useRef(false);
    const cancelReqRef = useRef(false);
    const forceCancelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const seqRef = useRef(0);
    const sessionLiveRef = useRef(false);
    /** Active BlueZ dump request (requiresFullMfgData targets, Linux). */
    const [dumpReq, setDumpReq] = useState<{
        deviceId: string;
        name: string;
        error: string | null;
        /** The granted device advertises a requiresBond service (the OS
         * pre-pair banner shows and paste-time gates enforce the bond). */
        bondNotice: boolean;
    } | null>(null);
    const dumpOutcomeRef = useRef<((v: "done" | "skip") => void) | null>(null);

    const [connPhase, setConnPhase] = useState<ConnPhase>("idle");
    const [connError, setConnError] = useState<string | null>(null);
    /** Missing-browser-API hint for the connecting screen (set when a
     * connect failure is caused by unavailable/disabled web APIs). */
    const [connApiHint, setConnApiHint] = useState<ApiHint | null>(null);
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

    // -- saved devices ----------------------------------------------------------
    const savedStoreRef = useRef(new SavedDeviceStore());
    const [savedList, setSavedList] = useState<SavedDevice[]>([]);
    const refreshSaved = (): void => {
        setSavedList(
            manifests.flatMap((m) => savedStoreRef.current.list(m.id))
        );
    };
    useEffect(() => {
        refreshSaved();
    }, []);

    /** deviceId of the granted device in the current connect attempt. */
    const grantedDeviceRef = useRef<string | null>(null);
    /** Saved record carried by the current connect attempt (for retry). */
    const savedAttemptRef = useRef<SavedDevice | null>(null);

    // -- history --------------------------------------------------------------
    // Two writers only: programmatic pushes apply their own state right
    // away, and the popstate handler below handles browser-initiated moves.

    const applyRoute = (r: Route): void => {
        setSel(r.sel);
        setStep(viewStep(r));
    };

    const pushRoute = (r: Route): void => {
        const n = normalizeRoute(r);
        history.pushState(
            { fudgeApp: ++seqRef.current },
            "",
            routeUrl(n)
        );
        applyRoute(n);
    };

    const replaceRoute = (r: Route): void => {
        const n = normalizeRoute(r);
        history.replaceState(
            { fudgeApp: seqRef.current },
            "",
            routeUrl(n)
        );
        applyRoute(n);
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
        setConnApiHint(null);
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
                const p = payload as DecodedWidget & { deleted?: true };
                setWidgets((prev) => {
                    const next = new Map(prev);
                    if (p.deleted) next.delete(p.name);
                    else next.set(p.name, p);
                    return next;
                });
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
            case "saveDevice": {
                // Module persisted this device (key/token in aux): store it
                // keyed by the granted browser device so /app can offer a
                // picker-free reconnect.
                const p = payload as {
                    uniqueId: string;
                    name: string;
                    aux: Uint8Array | null;
                };
                appendLog(
                    `[session] device saved for reconnect (${p.name || p.uniqueId})`
                );
                if (manifest && grantedDeviceRef.current) {
                    savedStoreRef.current.upsert(manifest.id, {
                        uniqueId: p.uniqueId,
                        name: p.name || p.uniqueId,
                        aux: p.aux ? base64Encode(p.aux) : null,
                        deviceId: grantedDeviceRef.current,
                        manifestId: manifest.id,
                        targetIndex: target
                            ? Math.max(0, targets.indexOf(target))
                            : 0,
                        setupOption: sel.setupOption,
                        transport:
                            sel.transport ?? PakTransport.BLUETOOTH,
                    });
                    refreshSaved();
                }
                break;
            }
            case "disconnected": {
                // Radio-side loss (camera powered off) - same wind-down as a
                // manual disconnect. Manual disconnects emit this too, so the
                // duplicate is harmless (teardown/leaveToGrid are idempotent).
                appendLog("[session] device disconnected");
                teardown();
                resetSession();
                setLogs(["[session] device disconnected"]);
                leaveToGrid();
                break;
            }
            default:
                break;
        }
    };

    /**
     * Full connect flow for one target. The radio picker opens first so it
     * runs inside the entering user gesture; wasm load and on_try_connect
     * run concurrently behind it. `saved` (from the /app saved list) skips
     * the picker via the origin's grant set and carries the pairing key.
     */
    const startConnection = async (
        m: PakModuleManifest,
        t: PakTarget,
        option?: string,
        saved?: SavedDevice,
        transportHint?: "bt" | "usb"
    ): Promise<void> => {
        const runId = ++runIdRef.current;
        savedAttemptRef.current = saved ?? null;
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
            wasmUrl: moduleWasmUrl(m, base),
            wasmFallbackUrl: moduleWasmFallbackUrl(m),
            setupOption: option,
            signature: m.signature,
        });

        // Radio grant: saved attempts reconnect without a picker first
        // (navigator.bluetooth.getDevices / navigator.usb.getDevices),
        // falling back to the normal in-gesture picker when the device is
        // no longer granted. Targets with no matching filter (e.g. the
        // dummy module) have nothing to pick - skip pairing and fall
        // straight through to on_find_connection.
        const usedTransport: "bt" | "usb" =
            transportHint ?? (saved?.transport === PakTransport.USB ? "usb" : "bt");
        const disc = t.bluetoothFilters ?? [];
        let savedUsed: SavedDevice | undefined;
        if (usedTransport === "usb") {
            const uf = t.usbFilter ?? t.usbFilters?.[0];
            if (!uf || (uf.vid === undefined && uf.pid === undefined)) {
                appendLog("[connect] no usb filter - skipping pairing");
            } else {
                if (saved) {
                    try {
                        const grant = await client.reconnectUsb(saved.deviceId);
                        if (runIdRef.current !== runId) return;
                        appendLog(
                            `[connect] reconnecting saved device (${grant.name || saved.name})`
                        );
                        savedUsed = saved;
                        grantedDeviceRef.current = grant.deviceId;
                    } catch {
                        if (runIdRef.current !== runId) return;
                        appendLog(
                            "[connect] saved device no longer granted - opening picker"
                        );
                    }
                }
                if (!savedUsed) {
                    appendLog("[connect] requesting USB device access...");
                    try {
                        const grant = await client.connectUsb({
                            vid: uf.vid,
                            pid: uf.pid,
                        });
                        if (runIdRef.current !== runId) return;
                        appendLog(
                            `[connect] device granted${grant.name ? ` (${grant.name})` : ""}`
                        );
                        grantedDeviceRef.current = grant.deviceId;
                    } catch (e) {
                        if (runIdRef.current !== runId) return;
                        const msg = String((e as Error)?.message ?? e);
                        appendLog(`[connect] ${msg}`);
                        if (/gesture|user activation/i.test(msg)) {
                            // Deep link without a gesture: let the user
                            // click instead (same as the BT picker path).
                            setConnPhase("picker");
                        } else if (/cancel|dismiss|choose|no devices/i.test(msg)) {
                            setConnPhase("failed");
                        } else {
                            setConnPhase("failed");
                            setConnError(msg);
                            setConnApiHint(
                                describeApiError(msg, sel.setupOption, target)
                            );
                        }
                        return;
                    }
                }
            }
        } else if (!disc.length) {
            appendLog("[connect] no device filter - skipping pairing");
        } else {
            if (saved) {
                try {
                    const grant = await client.reconnectBluetooth(saved.deviceId);
                    if (runIdRef.current !== runId) return;
                    appendLog(
                        `[connect] reconnecting saved device (${grant.name || saved.name})`
                    );
                    savedUsed = saved;
                    grantedDeviceRef.current = grant.deviceId;
                } catch {
                    if (runIdRef.current !== runId) return;
                    appendLog(
                        "[connect] saved device no longer granted - opening picker"
                    );
                }
            }
            if (!savedUsed) {
            if (NO_FILTER) {
                appendLog("[connect] picker filters disabled (accept-all)");
            }
            try {
                const grant = await client.connectBluetooth(
                    disc,
                    t.usedGattServiceUuids ?? [],
                    {
                        acceptAllDevices: NO_FILTER,
                        onPicked: (name) =>
                            appendLog(
                                name
                                    ? `[connect] requesting access to "${name}"...`
                                    : "[connect] requesting access to device..."
                            ),
                    }
                );
                if (runIdRef.current !== runId) return;
                appendLog("[connect] device granted");
                grantedDeviceRef.current = grant.deviceId;

                // Bond detection: discovery is unencrypted, so the device's
                // service list reveals whether it is a requiresBond camera
                // before anything triggers pairing (which aborts Chromium on
                // Linux). Drop the link afterwards regardless: BlueZ drops
                // advertisement data while connected, so user dumps would
                // lack the manufacturer blob otherwise.
                const bondUuids = bondRequiredUuids(disc);
                let bondNotice = false;
                if (bondUuids.length) {
                    try {
                        const uuids = await client.listServices(grant.deviceId);
                        if (runIdRef.current !== runId) return;
                        bondNotice = uuids.some((u) => bondUuids.includes(u));
                        appendLog(
                            bondNotice
                                ? "[connect] device requires bonding"
                                : "[connect] no bonding required"
                        );
                    } catch (e) {
                        // Discovery failed (radio hiccup) - the paste-time
                        // requiresBond cross-check catches it later.
                        appendLog(
                            `[connect] discovery failed: ${String((e as Error)?.message ?? e)}`
                        );
                    }
                    client.disconnectGatt(grant.deviceId);
                }

                if (t.requiresFullMfgData && grant.mfrCount === 0) {
                    // Platform delivered no advertisement data (Linux has no
                    // watchAdvertisements): ask for a BlueZ dump before the
                    // module's match runs.
                    setConnPhase("addump");
                    setDumpReq({
                        deviceId: grant.deviceId,
                        name: grant.name,
                        error: null,
                        bondNotice,
                    });
                    const outcome = await new Promise<"done" | "skip">((res) => {
                        dumpOutcomeRef.current = res;
                    });
                    dumpOutcomeRef.current = null;
                    setDumpReq(null);
                    if (runIdRef.current !== runId) return;
                    if (outcome === "skip") {
                        appendLog("[connect] skipping advertisement dump");
                    }
                }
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
                    setConnApiHint(
                        describeApiError(msg, sel.setupOption, target)
                    );
                }
                return;
            }
            }
        }

        try {
            await ready;
        } catch (e) {
            if (runIdRef.current !== runId) return;
            setConnPhase("failed");
            setConnError(String(e));
            setConnApiHint(describeApiError(String(e), sel.setupOption, target));
            return;
        }
        if (runIdRef.current !== runId) return;

        setConnPhase("connecting");
        appendLog("[connect] running on_try_connect...");
        const savedPayload = savedUsed
            ? {
                  uniqueId: savedUsed.uniqueId,
                  name: savedUsed.name,
                  aux: savedUsed.aux ? base64Decode(savedUsed.aux) : null,
              }
            : undefined;
        const rc = await client.connect(CONNECT_JOB, savedPayload, usedTransport);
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
        grantedDeviceRef.current = null;
        if (forceCancelTimer.current) {
            clearTimeout(forceCancelTimer.current);
            forceCancelTimer.current = null;
        }
        cancelReqRef.current = false;
        setCancelPending(false);
        setDumpReq(null);
        dumpOutcomeRef.current = null;
        try {
            clientRef.current?.terminate();
        } catch {
            /* already gone */
        }
        clientRef.current = null;
    };

    useEffect(() => () => {
        runIdRef.current++;
        if (forceCancelTimer.current) clearTimeout(forceCancelTimer.current);
        clientRef.current?.terminate();
        clientRef.current = null;
    }, []);

    // -- history effects -------------------------------------------------------

    // Browser-initiated navigation: reconcile state from the URL. Never
    // pushes; leaving a live dashboard session tears down and rewrites to
    // the grid. Landing on a connecting entry goes idle (no auto-retry).
    useEffect(() => {
        const mountedModuleUrl = new URLSearchParams(location.search).get("moduleUrl");
        const onPop = (): void => {
            if (new URLSearchParams(location.search).get("moduleUrl") !== mountedModuleUrl) return;
            const next = normalizeRoute(parseRoute(location.search));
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
        let route = initial;
        const expanded = expandSel(initial.sel);
        if (
            expanded.targetIndex !== undefined &&
            initial.sel.targetIndex === undefined
        ) {
            route = { sel: expanded, screen: "connecting" };
            history.replaceState({ fudgeApp: 0 }, "", routeUrl(route));
            applyRoute(route);
        } else if (initial.sel.targetIndex !== undefined && !initial.screen) {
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
        const { m, t } = resolveTarget(route.sel);
        if (
            m &&
            t &&
            !m.externalUrl &&
            webDemoChoice(m, effectiveTransport(route.sel, t) ?? 0) &&
            viewStep(route) === "connecting"
        ) {
            autoStartedRef.current = true;
            setConnPhase("loading");
            void startConnection(
                m,
                t,
                route.sel.setupOption,
                undefined,
                route.sel.transport === PakTransport.USB ? "usb" : "bt"
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const beginChoice = (c: SetupChoice, company: string, deviceType: string, source?: string): void => {
        const m = c.member.manifest;
        const t = c.member.target;
        const selNext = selFromChoice(company, deviceType, c, source);
        if (!webDemoChoice(m, c.transport)) {
            setBlocked({ company, deviceType, source });
            return;
        }
        pushRoute({ sel: selNext, screen: "connecting" });
        void startConnection(m, t, c.option?.name, undefined, c.transport === PakTransport.USB ? "usb" : "bt");
    };

    const chooseGroup = (company: string, deviceType: string, source?: string): void => {
        setBlocked(null);
        if (sel.company === company && sel.deviceType === deviceType && sel.source === source && step === "transport") return;
        pushRoute({
            sel: { company, deviceType, source },
            screen: "transport",
        });
    };

    /** Saved-list click: enter the same wizard flow carrying the record. */
    const startSaved = (rec: SavedDevice): void => {
        // Resolve through the invariant: a stale rec.targetIndex (record
        // saved before a manifest gained/reshuffled targets) self-heals by
        // relocating to the target that offers rec.setupOption.
        const res = resolveSel({
            moduleId: rec.manifestId,
            targetIndex: rec.targetIndex,
            setupOption: rec.setupOption,
        });
        if (!res || !webDemoRunnable(res.m)) return;
        pushRoute({
            sel: {
                moduleId: res.m.id,
                targetIndex: res.index,
                setupOption: res.option,
            },
            screen: "connecting",
        });
        void startConnection(res.m, res.t, res.option, rec);
    };

    const removeSaved = (rec: SavedDevice): void => {
        if (
            !confirm(
                `Delete saved device "${rec.name}"?\n\nIts pairing key is lost - reconnecting requires the camera's pairing mode again.`
            )
        )
            return;
        savedStoreRef.current.remove(rec.manifestId, rec.deviceId);
        refreshSaved();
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

    /** Paste submit: parse + ingest; paste-time gates stay in the dialog:
     * 1. requiresFullMfgData targets need the manufacturer blob, which BlueZ
     *    drops while the camera is connected.
     * 2. requiresBond devices must be bonded via the OS first - bonding
     *    mid-session aborts Chromium, so refuse and have the user exit. */
    const submitDump = (text: string): void => {
        const c = clientRef.current;
        if (!c || !dumpReq) return;
        let advUuids: string[];
        let bonded: boolean;
        let connected: boolean;
        let hasMfr: boolean;
        try {
            ({ advUuids, bonded, connected, hasMfr } =
                c.provideAdvertisementDump(dumpReq.deviceId, text));
        } catch (e) {
            setDumpReq({ ...dumpReq, error: String((e as Error)?.message ?? e) });
            return;
        }
        appendLog("[connect] BlueZ advertisement data ingested");
        if (target?.requiresFullMfgData && !hasMfr) {
            const why = connected
                ? "the camera was connected when the dump was taken (BlueZ drops advertisement data then)"
                : "the camera did not advertise manufacturer data";
            setDumpReq({
                ...dumpReq,
                error: `The dump contains no manufacturer data - ${why}. Disconnect or power-cycle the camera, re-run the command and paste again.`,
            });
            return;
        }
        const flagged = bondRequiredUuids(target?.bluetoothFilters ?? []);
        const needsBond =
            dumpReq.bondNotice || flagged.some((u) => advUuids.includes(u));
        if (needsBond && !bonded) {
            setDumpReq({
                ...dumpReq,
                error:
                    "The dump shows the camera is not bonded yet (Bonded: false). Exit the app, pair it with the OS (bluetoothctl pair), then reopen and reconnect - pairing from inside the browser would crash Chromium.",
            });
            return;
        }
        dumpOutcomeRef.current?.("done");
    };

    /** Bond banner exit: tear the session down and return to the grid so the
     * page stops blocking OS bonding. The user pairs, reopens /app and
     * reconnects (a fresh page-load grant is the proven-good path). */
    const exitSession = (): void => {
        teardown();
        leaveToGrid();
    };

    const skipDump = (): void => {
        dumpOutcomeRef.current?.("skip");
    };

    // Stable identity so memoized widget views skip tick-driven App re-renders.
    const sendSetting = useCallback(
        (
            w: DecodedWidget,
            value: number | string,
            bands?: { name: string; value: number; min: number; max: number }[]
        ): void => {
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
                if (w.type === WidgetType.Equalizer && cur.equalizer && bands) {
                    next.equalizer = { bands };
                }
                return new Map(prev).set(w.name, next);
            });
            clientRef.current?.setSetting({ name: w.name, type: w.type, value, bands });
        },
        [],
    );

    /** Built-in screens + debug terminal -> on_custom_command argv. */
    const sendCustomCommand = (args: string[]): void => {
        if (!args.length) return;
        appendLog(`> ${args.join(" ")}`);
        clientRef.current?.customCommand(args);
    };

    /** Debug terminal line -> argv. */
    const sendCommand = (line: string): void => {
        sendCustomCommand(line.trim().split(/\s+/).filter(Boolean));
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

    /** Sidebar (app mode) navigation: app screens are context-free routes. */
    const navigateApp = (screen: "target" | "modules" | "about"): void => {
        if (screen === "target") {
            pushRoute({ sel: {} });
            return;
        }
        pushRoute({ sel: {}, screen });
    };

    const content = (() => {
        if (step === "modules") {
            return (
                <div class="app-wrap">
                    <Modules manifests={manifests} />
                </div>
            );
        }
        if (step === "about") {
            return (
                <div class="app-wrap">
                    <About />
                </div>
            );
        }
        const unsupported =
        step !== "transport" && !!manifest &&
        !!target &&
        !webDemoChoice(manifest, effectiveTransport(sel, target) ?? 0);
    if (step === "connecting" && target && !unsupported) {
        if (connPhase === "addump" && dumpReq) {
            return (
                <div class="app-wrap app-connecting-wrap">
                    <AdvDump
                        name={dumpReq.name}
                        error={dumpReq.error}
                        bondNotice={dumpReq.bondNotice}
                        onSubmit={submitDump}
                        onExit={exitSession}
                        onSkip={skipDump}
                        onCancel={cancelConnect}
                    />
                </div>
            );
        }
        return (
            <div class="app-wrap app-connecting-wrap">
                <Connecting
                    phase={connPhase}
                    percent={percent}
                    logs={logs}
                    error={connError}
                    apiHint={connApiHint}
                    cancelling={cancelPending}
                    onCancel={cancelConnect}
                    onRetry={() =>
                        manifest &&
                        void startConnection(
                            manifest,
                            target,
                            sel.setupOption,
                            savedAttemptRef.current ?? undefined,
                            sel.transport === PakTransport.USB ? "usb" : "bt"
                        )
                    }
                />
            </div>
        );
    }

    if (step === "dashboard" && target && !unsupported) {
            return (
                <Session
                    company={company}
                    deviceType={target.deviceType}
                    props={props}
                    widgets={[...widgets.values()]}
                    logs={logs}
                    activeScreen={pakScreen}
                    onSetting={sendSetting}
                    onCommand={sendCommand}
                    onCustomCommand={sendCustomCommand}
                />
            );
    }

    const st = browserApiStatus();
    const missingRadios: RadioKind[] = [
        !st.hasBle && "ble",
        !st.hasSerial && "classic",
        !st.hasUsb && "usb",
    ].filter((r): r is RadioKind => !!r);
    const apiHint: ApiHint | null = missingRadios.length
        ? { reason: st.secure ? "apis" : "insecure", radios: missingRadios, fromFailure: false }
        : null;
    return (
        <div class="app-wrap app-connect-wrap">
            <div class="app-connect-notices">
            <div class="app-warn">
                The web-based client is still a work in progress and may not work well yet.
                <br/>
                It requires bleeding-edge browser features such as <a href="https://developer.mozilla.org/en-US/docs/Web/API/WebUSB_API">WebUSB</a>,{" "}
                <a href="https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API">Web Bluetooth</a>, and <a href="https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API">Web Serial</a>{" "}
                that may not be supported across all OSes and browsers.

                Firefox for example flat out does not support any of these features <a href="https://github.com/mozilla/standards-positions/issues/95#issuecomment-644962468">at all</a>.
            </div>
            {apiHint && <BrowserSupportPanel hint={apiHint} />}
            {savedList.length ? (
                <div class="app-saved">
                    <h2>Saved devices</h2>
                    <div class="app-saved-list">
                        {savedList.map((rec) => (
                            <div key={rec.deviceId} class="app-saved-item">
                                <div
                                    class="app-saved-row"
                                    onClick={() => startSaved(rec)}
                                >
                                    <SavedTargetBits rec={rec} resolveSel={resolveSel} />
                                    <b>{rec.name}</b>
                                    <span class="app-saved-time" title={rec.uniqueId}>
                                        last connected {lastConnected(rec.ts)}
                                    </span>
                                </div>
                                <span
                                    class="app-saved-del"
                                    title="Forget this device"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeSaved(rec);
                                    }}
                                >
                                    <DeleteIcon class="app-saved-del-icon" />
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
            </div>
            {/* Placeholder: Daniel to provide external module error copy. */}
            {externalError && <div class="app-warn">[External module failed to load] <code>{externalError}</code></div>}
            <TargetGrid
                manifests={manifests}
                externalOnly={externalOnly}
                selectedGroup={step === "transport" || unsupported ? groupForSel(sel) : undefined}
                onSelect={chooseGroup}
                onProceed={(choice, group) => beginChoice(choice, group.company, group.deviceType, group.source)}
                blocked={unsupported ? groupForSel(sel) : blocked}
            />
        </div>
    );
    })();

    /** Shell-level action bar: pinned above the content area, right of the
     * sidebar. Back semantics per screen: app screens return to the grid,
     * connecting cancels, the grid exits to the main site. */
    const bar = (() => {
        if (step === "modules") return { title: "Modules", onBack: () => goBack({ sel: {} }) };
        if (step === "about") return { title: "About Fudge", onBack: () => goBack({ sel: {} }) };
        if (step === "transport") return { title: "Connect to a device", onBack: () => goBack({ sel: {} }) };
        if (step === "connecting" && target) {
            return {
                title:
                    company && target.deviceType
                        ? `Connecting to a ${company} ${deviceNoun(target.deviceType)}`
                        : `Connecting to a ${deviceNoun(target.deviceType)}`,
                onBack: cancelConnect,
            };
        }
        return { title: "Connect to a device", href: base };
    })();

    return (
        <div class="app-shell">
            {step === "dashboard" ? (
                <Sidebar
                    mode="session"
                    onNavigate={navigateApp}
                    screens={[...supportedScreens]}
                    activeScreen={pakScreen}
                    onSelectScreen={selectPakScreen}
                    onDisconnect={() => void disconnectDevice()}
                />
            ) : step !== "connecting" ? (
                <Sidebar
                    mode="app"
                    active={step === "transport" ? "target" : step}
                    onNavigate={navigateApp}
                />
            ) : null}
            <div class="app-main">
                {step === "dashboard" ? null : <ActionBar {...bar} />}
                <div class="app-content">{content}</div>
            </div>
        </div>
    );
}
