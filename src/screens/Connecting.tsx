// Pre-session device picker, connecting screen, and unsupported-target notice.

import { h } from "preact";
import { useEffect, useRef } from "preact/hooks";
import chevronRight from "@material-symbols/svg-400/sharp/chevron_right.svg?raw";
import {
    groupChoices,
    groupTargets,
    targetTransports,
    webDemoRunnable,
    type SetupChoice,
    type TargetGroup,
    type PakModuleManifest,
} from "../backend/manifest";
import { DeviceIcon, TransportIcon } from "../components/deviceIcons";
import { PakTransport } from "../backend/libpak.js";
import { deviceNoun, transportName } from "../components/types";
import {
    API_FLAG_HINTS,
    browserApiStatus,
    type ApiHint,
    type RadioKind,
} from "../backend/apiCheck";

// ---------------------------------------------------------------------------
// Device picker: one group per company + device type (modules merged).
// ---------------------------------------------------------------------------

interface TargetGridProps {
    manifests: PakModuleManifest[];
    externalOnly?: boolean;
    onSelect: (company: string, deviceType: string, source?: string) => void;
    onProceed: (choice: SetupChoice, group: TargetGroup) => void;
    selectedGroup?: TargetGroup;
    blocked?: { company: string; deviceType: string; source?: string } | null;
}

const transportColors: Record<number, string> = {
    [PakTransport.BLUETOOTH]: "bluetooth",
    [PakTransport.USB]: "usb",
    [PakTransport.USB_DEVICE_MODE]: "usb",
    [PakTransport.WIFI_AP]: "network",
    [PakTransport.HOST_WIFI_AP]: "network",
    [PakTransport.LOCAL_NETWORK_UDP]: "network",
    [PakTransport.INTERNET]: "internet",
};

export function TargetGrid({ manifests, externalOnly, onSelect, onProceed, selectedGroup, blocked }: TargetGridProps) {
    const groups = groupTargets(manifests);
    if (externalOnly) {
        return (
            <div class="app-picker app-picker-external">
                {groups.filter((g) => g.source).map((g) => (
                    <TargetDetails key={`${g.source}:${g.company}:${g.deviceType}`} group={g} onProceed={onProceed} blocked={blocked} />
                ))}
            </div>
        );
    }
    const group = selectedGroup ?? groups[0];
    if (!group) return null;
    return (
        <div class="app-picker">
            <div class="app-picker-list">
                {groups.map((g) => (
                    <button
                        key={`${g.source ?? "builtin"}:${g.company}:${g.deviceType}`}
                        type="button"
                        class="app-picker-item"
                        aria-pressed={g.company === group.company && g.deviceType === group.deviceType && g.source === group.source}
                        onClick={() => onSelect(g.company, g.deviceType, g.source)}
                    >
                        <DeviceIcon deviceType={g.deviceType} class="app-picker-icon" />
                        <span><b>{g.company}</b><small>{g.members.map((m) => m.target.summary).find(Boolean) ?? deviceNoun(g.deviceType)}</small></span>
                    </button>
                ))}
            </div>
            <TargetDetails group={group} onProceed={onProceed} blocked={blocked} />
        </div>
    );
}

function TargetDetails({ group, onProceed, blocked }: {
    group: TargetGroup;
    onProceed: TargetGridProps["onProceed"];
    blocked?: TargetGridProps["blocked"];
}) {
    const products = [...new Set(group.members.flatMap((m) => m.target.products ?? []))];
    const summary = group.members.map((m) => m.target.summary).find(Boolean) ?? deviceNoun(group.deviceType);
    const transports = [...new Set(group.members.flatMap((m) => targetTransports(m.target)))];
    const unavailable = group.members.every((m) => !webDemoRunnable(m.manifest));
    const draft = group.members.some((m) => m.manifest.isDraft);
    const choices = groupChoices(group);
    return (
            <div class="app-picker-detail">
                <div class="app-picker-detail-layout">
                <div class="app-picker-info">
                <DeviceIcon deviceType={group.deviceType} class="app-picker-icon app-picker-icon-large" />
                <h2>{group.company}</h2>
                <p>{summary}</p>
                {group.source && <small class="app-muted">{group.members[0].manifest.externalUrl}</small>}
                {transports.length ? <div class="app-transport-icons">
                    {transports.map((t) => <span key={t} title={transportName(t)}><TransportIcon transport={t} class="app-transport-icon" /></span>)}
                </div> : null}
                {products.length ? <small class="app-muted">{products.length} models</small> : null}
                {unavailable && <em class="app-badge draft">unavailable</em>}
                {draft && <em class="app-badge draft">draft</em>}
                </div>
                {choices.length ? <div class="app-picker-options">
                    {/* Placeholder: Daniel to provide the setup-options heading. */}
                    <h3>Choose how to connect</h3>
                    <div class="app-picker-choices">
                    {choices.map((c) => (
                        <button type="button" class={`app-picker-choice ${transportColors[c.transport] ?? ""}`} key={`${c.member.manifest.id}:${c.transport}:${c.option?.name ?? ""}`} onClick={() => onProceed(c, group)}>
                            <TransportIcon transport={c.transport} class="app-transport-icon" />
                            <span><b>{choices.length === 1 && !c.option ? "Connect" : c.option?.title ?? transportName(c.transport)}</b><small>{c.member.manifest.name}</small></span>
                            <span class="app-picker-choice-arrow" aria-hidden="true" dangerouslySetInnerHTML={{ __html: chevronRight }} />
                        </button>
                    ))}
                    </div>
                </div> : null}
                </div>
                {(unavailable || !choices.length || (blocked?.company === group.company && blocked.deviceType === group.deviceType && blocked.source === group.source)) && <UnsupportedTarget company={group.company} deviceType={group.deviceType} />}
            </div>
    );
}

// ---------------------------------------------------------------------------
// Unsupported-target notice: Wi-Fi-only / JS-module targets can't run in the
// browser demo - advertise the Android app instead.
// ---------------------------------------------------------------------------

/** Google Play testing-track link; the app itself is built from
 * libpak/android. */
const APP_URL = "https://play.google.com/apps/testing/dev.danielc.fujiapp";

interface UnsupportedTargetProps {
    company?: string;
    deviceType?: string;
}

export function UnsupportedTarget({
    company,
    deviceType,
}: UnsupportedTargetProps) {
    const noun = deviceNoun(deviceType);
    return (
        <div class="app-picker-notice" role="status">
                <h3>
                    Can't connect to a {company ? `${company} ` : ""} {noun} here
                </h3>
                <p>The Fudge app can though:</p>
                <a href={APP_URL}>
                    <img
                        src="/images/GetItOnGooglePlay_Badge_Web_color_English.png"
                        alt="Get it on Google Play"
                        height="56"
                    />
                </a>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Browser support panel: what's missing and how to enable it.
// ---------------------------------------------------------------------------

const RADIO_LABELS: Record<RadioKind, string> = {
    ble: "Web Bluetooth",
    classic: "Web Serial",
    usb: "Web USB",
    wifi: "network access",
};

function CopyFlag({ flag }: { flag: string }) {
    return <code>{flag}</code>;
}

/** Tell the user which device APIs are missing and how to turn them on.
 * Shown on the Devices screen when the quick check finds something missing,
 * and after a connect failure that points at the browser. */
export function BrowserSupportPanel({ hint }: { hint: ApiHint }) {
    const st = browserApiStatus();
    return (
        <div class="app-warn app-support">
            {hint.reason === "insecure" ? (
                <p>
                    This page isn't in a secure context, so browser device
                    APIs are unavailable. Open it over{" "}
                    <b>HTTPS or localhost</b> and try again.
                </p>
            ) : (
                <>
                    {hint.reason === "isolated" && (
                        <p>
                            The page isn't <b>cross-origin isolated</b>, so the
                            bluetooth bridge is unavailable. Open it over{" "}
                            <b>HTTPS or localhost</b> and try again.
                        </p>
                    )}
                    {hint.reason === "apis" &&
                        hint.radios.map((r) => {
                            // A failure message naming the API always shows
                            // its row — the quick check can only see whether
                            // the API exists, not whether it's switched off.
                            // Otherwise: re-check at render time, the user
                            // may have flipped the flag without a reload.
                            const available = st[
                                r === "ble" ? "hasBle" : r === "classic" ? "hasSerial" : "hasUsb"
                            ];
                            if (available && !hint.fromFailure) return null;
                            const flag = API_FLAG_HINTS[r];
                            return (
                                <p key={r}>
                                    <b>{RADIO_LABELS[r]}</b> is not available in
                                    this browser.
                                    {flag && (
                                        <>
                                            {" "}To enable it, look for the
                                            flag in your browser's flags page
                                            and restart: <CopyFlag flag={flag} />
                                        </>
                                    )}
                                </p>
                            );
                        })}
                </>
            )}
            <p class="app-support-recheck">
                After changing anything, reload this page and try again.
            </p>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Connecting screen: headline, progress, and log console.
// ---------------------------------------------------------------------------

export type ConnPhase =
    | "idle"
    | "loading"
    | "picker"
    | "addump"
    | "connecting"
    | "failed";

interface ConnectingProps {
    phase: ConnPhase;
    percent: number | null;
    logs: string[];
    error: string | null;
    /** Set when the failure was caused by missing browser APIs. */
    apiHint?: ApiHint | null;
    /** Cancel was requested; waiting for the job to acknowledge it. */
    cancelling?: boolean;
    onCancel: () => void;
    onRetry: () => void;
}

export function Connecting({
    phase,
    percent,
    logs,
    error,
    apiHint,
    cancelling,
    onCancel,
    onRetry,
}: ConnectingProps) {
    const logBoxRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        logBoxRef.current?.scrollTo(0, logBoxRef.current.scrollHeight);
    }, [logs]);

    return (
        <>
            {phase === "failed" && apiHint ? (
                <BrowserSupportPanel hint={apiHint} />
            ) : phase === "failed" && error ? (
                <p class="app-error">Error: {error}</p>
            ) : phase === "picker" ? (
                <div class="app-radio-picker-note">
                    Browser needs a click to open the device picker.{" "}
                    <button type="button" class="app-btn" onClick={onRetry}>Choose device</button>
                </div>
            ) : phase === "idle" ? (
                <p class="app-muted">Ready when you are.</p>
            ) : percent !== null && percent > 0 ? (
                <div
                    class="app-progress"
                    role="progressbar"
                    aria-valuenow={percent ?? undefined}
                >
                    <div
                        class="app-progress-fill"
                        style={{ width: `${percent ?? 0}%` }}
                    />
                </div>
            ) : null}
            <div class="app-console" ref={logBoxRef}>
                {logs.map((l, i) => (
                    <div key={i}>{l}</div>
                ))}
                {!logs.length && <span class="app-muted">— no output yet —</span>}
            </div>
            <div class="app-actions">
                {phase === "failed" ? (
                    <button type="button" class="app-btn" onClick={onRetry}>Try again</button>
                ) : phase === "idle" ? (
                    <button type="button" class="app-btn" onClick={onRetry}>Connect</button>
                ) : null}{" "}
                <button
                    type="button"
                    class="app-btn"
                    disabled={cancelling}
                    onClick={onCancel}
                >
                    {cancelling ? "Cancelling..." : "Cancel"}
                </button>
            </div>
        </>
    );
}
