// Pre-session screens of the demo wizard: target grid, setup picker,
// the connecting screen itself, and the unsupported-target dialog.

import { h } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { manifests } from "../manifests";
import {
    groupChoices,
    groupTargets,
    targetTransports,
    webDemoRunnable,
    type SetupChoice,
    type TargetGroup,
} from "../backend/manifest";
import { DeviceIcon, TransportIcon } from "../components/deviceIcons";
import { deviceNoun, transportName } from "../components/types";
import {
    API_FLAG_HINTS,
    browserApiStatus,
    type ApiHint,
    type RadioKind,
} from "../backend/apiCheck";

// ---------------------------------------------------------------------------
// Target grid: one card per company + device type (modules merged).
// ---------------------------------------------------------------------------

interface TargetGridProps {
    onSelect: (company: string, deviceType: string) => void;
}

export function TargetGrid({ onSelect }: TargetGridProps) {
    const groups = groupTargets(manifests);
    return (
        <div class="app-cards">
            {groups.map((g) => {
                const products = [
                    ...new Set(
                        g.members.flatMap((m) => m.target.products ?? [])
                    ),
                ];
                const summary =
                    g.members.map((m) => m.target.summary).find(Boolean) ??
                    deviceNoun(g.deviceType);
                const transports = [
                    ...new Set(
                        g.members.flatMap((m) =>
                            targetTransports(m.target)
                        )
                    ),
                ];
                const unavailable = g.members.every(
                    (m) => !webDemoRunnable(m.manifest)
                );
                const draft = g.members.some((m) => m.manifest.isDraft);
                return (
                    <div
                        key={`${g.company}:${g.deviceType}`}
                        class="app-card"
                        onClick={() => onSelect(g.company, g.deviceType)}
                    >
                        <DeviceIcon
                            deviceType={g.deviceType}
                            class="app-card-icon"
                        />
                        <b>{g.company}</b>
                        <span>{summary}</span>
                        {transports.length ? (
                            <div class="app-card-ticons">
                                {transports.map((t) => (
                                    <span key={t} title={transportName(t)}>
                                        <TransportIcon
                                            transport={t}
                                            class="app-card-ticon"
                                        />
                                    </span>
                                ))}
                            </div>
                        ) : null}
                        {products.length ? (
                            <small class="app-muted">
                                {products.length} models
                            </small>
                        ) : null}
                        {unavailable ? (
                            <em class="app-badge draft">unavailable</em>
                        ) : draft ? (
                            <em class="app-badge draft">draft</em>
                        ) : null}
                    </div>
                );
            })}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Setup picker: transports and setup options for a merged company group.
// ---------------------------------------------------------------------------

interface SetupPickerProps {
    group: TargetGroup;
    onProceed: (choice: SetupChoice) => void;
}

export function SetupPicker({ group, onProceed }: SetupPickerProps) {
    const choices = groupChoices(group);
    return (
        <>
            <p class="app-muted">
                Choose an option to connect to your {group.company} {deviceNoun(group.deviceType)}.
            </p>
            <div class="app-cards setup">
                {choices.map((c) => (
                    <div
                        key={`${c.member.manifest.id}:${c.transport}:${c.option?.name ?? ""}`}
                        class="app-card"
                        onClick={() => onProceed(c)}
                    >
                        <div class="app-card-title">
                            <TransportIcon
                                transport={c.transport}
                                class="app-card-ticon"
                            />
                            <b>{c.option?.title ?? transportName(c.transport)}</b>
                        </div>
                        <small class="app-card-mod app-muted">{c.member.manifest.name}</small>
                    </div>
                ))}
            </div>
        </>
    );
}

// ---------------------------------------------------------------------------
// Unsupported-target dialog: Wi-Fi-only / JS-module targets can't run in the
// browser demo - advertise the Android app instead.
// ---------------------------------------------------------------------------

/** Google Play testing-track link; the app itself is built from
 * libpak/android. */
const APP_URL = "https://play.google.com/apps/testing/dev.danielc.fujiapp";

interface UnsupportedTargetProps {
    company?: string;
    deviceType?: string;
    onClose: () => void;
}

export function UnsupportedTarget({
    company,
    deviceType,
    onClose,
}: UnsupportedTargetProps) {
    const noun = deviceNoun(deviceType);
    return (
        <div class="app-modal-backdrop" onClick={onClose}>
            <div
                class="app-modal"
                role="dialog"
                aria-modal="true"
                aria-label={`${company ?? "Device"} ${noun} unsupported in web demo`}
                onClick={(e) => e.stopPropagation()}
            >
                <h2>
                    Can't connect to a {company ? `${company} ` : ""} {noun} here
                </h2>
                <p>
                    Web browsers aren't able to connect to WiFi devices.
                </p>
                <p>The Fudge app can though:</p>
                <a href={APP_URL}>
                    <img
                        src="/images/GetItOnGooglePlay_Badge_Web_color_English.png"
                        alt="Get it on Google Play"
                        height="56"
                    />
                </a>
                <div class="app-actions">
                    <div class="app-btn" onClick={onClose}>Back</div>
                </div>
            </div>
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
                <div class="app-picker-note">
                    Browser needs a click to open the device picker.{" "}
                    <div class="app-btn" onClick={onRetry}>Choose device</div>
                </div>
            ) : phase === "idle" ? (
                <p class="app-muted">Ready when you are.</p>
            ) : (
                <div
                    class={`app-progress${percent === null ? " indeterminate" : ""}`}
                    role="progressbar"
                    aria-valuenow={percent ?? undefined}
                >
                    <div
                        class="app-progress-fill"
                        style={{ width: `${percent ?? 0}%` }}
                    />
                </div>
            )}
            <div class="app-console" ref={logBoxRef}>
                {logs.map((l, i) => (
                    <div key={i}>{l}</div>
                ))}
                {!logs.length && <span class="app-muted">— no output yet —</span>}
            </div>
            <div class="app-actions">
                {phase === "failed" ? (
                    <div class="app-btn" onClick={onRetry}>Try again</div>
                ) : phase === "idle" ? (
                    <div class="app-btn" onClick={onRetry}>Connect</div>
                ) : null}{" "}
                <div
                    class="app-btn"
                    aria-disabled={cancelling ? "true" : undefined}
                    onClick={cancelling ? undefined : onCancel}
                >
                    {cancelling ? "Cancelling..." : "Cancel"}
                </div>
            </div>
        </>
    );
}
