// Pre-session screens of the demo wizard: target grid, setup-option picker,
// the connecting screen itself, and the unsupported-target dialog.

import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { manifests } from "../manifests";
import {
    groupTargets,
    groupTransports,
    membersForTransport,
    preferredMember,
    webDemoRunnable,
    type PakTarget,
    type TargetGroup,
    type TargetMember,
} from "../backend/manifest";
import { DeviceIcon } from "../components/deviceIcons";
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
// Setup-option picker.
// ---------------------------------------------------------------------------

interface OptionPickerProps {
    target: PakTarget;
    /** When set, only setup options for this transport are shown. */
    transport?: number;
    onBack: () => void;
    onProceed: (optionName?: string) => void;
}

export function OptionPicker({
    target,
    transport,
    onBack,
    onProceed,
}: OptionPickerProps) {
    const opts = (target.setupOptions ?? []).filter(
        (o) => transport === undefined || o.transport === transport
    );
    return (
        <>
            <h2>How is it connected?</h2>
            <p class="app-muted">
                Pick the setup for your {deviceNoun(target.deviceType)}
                {target.company ? ` by ${target.company}` : ""}.
            </p>
            <div class="app-cards">
                {opts.map((o) => (
                    <div
                        key={o.name}
                        class="app-card"
                        onClick={() => onProceed(o.name)}
                    >
                        <b>{o.title}</b>
                        <span class="app-muted">{transportName(o.transport)}</span>
                    </div>
                ))}
                {transport === undefined && (
                    <div class="app-card" onClick={() => onProceed()}>
                        <b>No setup</b>
                        <span class="app-muted">Bluetooth / USB</span>
                    </div>
                )}
            </div>
            <p>
                <div class="app-btn" onClick={onBack}>Back</div>
            </p>
        </>
    );
}

// ---------------------------------------------------------------------------
// Transport picker: Bluetooth / USB / Wi-Fi for a merged company group.
// ---------------------------------------------------------------------------

interface TransportPickerProps {
    group: TargetGroup;
    onBack: () => void;
    onProceed: (transport: number, member: TargetMember) => void;
}

export function TransportPicker({
    group,
    onBack,
    onProceed,
}: TransportPickerProps) {
    const transports = groupTransports(group);
    const overlap = transports.some(
        (tr) => membersForTransport(group, tr).length > 1
    );
    const modules = [
        ...new Map(
            group.members.map((m) => [m.manifest.id, m.manifest])
        ).values(),
    ];
    const [moduleId, setModuleId] = useState(
        () => preferredMember(group.members).manifest.id
    );
    return (
        <>
            <h2>How is it connected?</h2>
            <p class="app-muted">
                Pick the transport for your {deviceNoun(group.deviceType)}
                {group.company ? ` by ${group.company}` : ""}.
            </p>
            <div class="app-cards">
                {transports.map((tr) => (
                    <div
                        key={tr}
                        class="app-card"
                        onClick={() => {
                            const mems = membersForTransport(group, tr);
                            const picked =
                                mems.find((m) => m.manifest.id === moduleId) ??
                                preferredMember(mems);
                            onProceed(tr, picked);
                        }}
                    >
                        <b>{transportName(tr)}</b>
                    </div>
                ))}
            </div>
            {overlap && (
                <label class="app-module-pick">
                    <span class="app-muted">Module</span>
                    <select
                        value={moduleId}
                        onChange={(e) => setModuleId(e.currentTarget.value)}
                    >
                        {modules.map((m) => (
                            <option key={m.id} value={m.id}>
                                {m.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <p>
                <div class="app-btn" onClick={onBack}>Back</div>
            </p>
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
                <p>
                    <div class="app-btn" onClick={onClose}>Back</div>
                </p>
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
                <p>
                    Browser needs a click to open the device picker.{" "}
                    <div class="app-btn" onClick={onRetry}>Choose device</div>
                </p>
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
            <p>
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
            </p>
        </>
    );
}
