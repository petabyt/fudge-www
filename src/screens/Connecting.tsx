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
    onBack: () => void;
    onProceed: (choice: SetupChoice) => void;
}

export function SetupPicker({ group, onBack, onProceed }: SetupPickerProps) {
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
            <div class="app-actions">
                <div class="app-btn" onClick={onBack}>Back</div>
            </div>
        </>
    );
}

// ---------------------------------------------------------------------------
// Unsupported-target dialog: Wi-Fi-only / JS-module targets can't run in the
// browser demo - advertise the Android app instead.
// ---------------------------------------------------------------------------

/** Where index.astro's download section points; the app itself is built from
 * libpak/android. */
const APP_URL = "https://gitlab.futo.org/daniel/fantasyfudge";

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
    company?: string;
    deviceType?: string;
    phase: ConnPhase;
    percent: number | null;
    logs: string[];
    error: string | null;
    /** Cancel was requested; waiting for the job to acknowledge it. */
    cancelling?: boolean;
    onCancel: () => void;
    onRetry: () => void;
}

export function Connecting({
    company,
    deviceType,
    phase,
    percent,
    logs,
    error,
    cancelling,
    onCancel,
    onRetry,
}: ConnectingProps) {
    const logBoxRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        logBoxRef.current?.scrollTo(0, logBoxRef.current.scrollHeight);
    }, [logs]);

    const headline =
        company && deviceType
            ? `Connecting to a ${company} ${deviceNoun(deviceType)}`
            : `Connecting to a ${deviceNoun(deviceType)}`;

    return (
        <>
            <h2>{headline}</h2>
            {phase === "failed" && error ? (
                <p class="app-error">Error: {error}</p>
            ) : phase === "picker" ? (
                <div>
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
            {phase === "loading" && <p class="app-muted">Loading module...</p>}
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
