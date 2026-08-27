// Pre-session screens of the demo wizard: target grid, setup-option picker,
// the connecting screen itself, and the unsupported-target dialog.

import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import terminalIcon from "@material-symbols/svg-400/sharp/terminal.svg?raw";
import { manifests } from "../../manifests";
import {
    manifestTargets,
    webDemoRunnable,
    type PakTarget,
} from "../../pak/manifest";
import { DeviceIcon } from "../deviceIcons";
import { deviceNoun, transportName } from "../types";
import { DebugTerminal } from "./DebugTerminal";

// ---------------------------------------------------------------------------
// Target grid: every manifest x target as a clickable card.
// ---------------------------------------------------------------------------

interface TargetGridProps {
    onSelect: (moduleId: string, targetIndex: number) => void;
}

export function TargetGrid({ onSelect }: TargetGridProps) {
    const cards = manifests.flatMap((m) =>
        manifestTargets(m).map((t, i) => ({ m, t, i }))
    );
    return (
        <div class="app-cards">
            {cards.map(({ m, t, i }) => (
                <button
                    key={`${m.id}:${i}`}
                    class="app-card"
                    onClick={() => onSelect(m.id, i)}
                >
                    <DeviceIcon deviceType={t.deviceType} class="app-card-icon" />
                    <b>{t.company ?? t.companies?.[0] ?? m.name}</b>
                    <span>{t.summary ?? deviceNoun(t.deviceType)}</span>
                    {t.products?.length ? (
                        <small class="app-muted">{t.products.length} models</small>
                    ) : null}
                    {!webDemoRunnable(m) ? null : m.isDraft ? (
                        <em class="app-badge draft">draft</em>
                    ) : null}
                </button>
            ))}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Setup-option picker.
// ---------------------------------------------------------------------------

interface OptionPickerProps {
    target: PakTarget;
    onBack: () => void;
    onProceed: (optionName?: string) => void;
}

export function OptionPicker({ target, onBack, onProceed }: OptionPickerProps) {
    return (
        <>
            <h2>How is it connected?</h2>
            <p class="app-muted">
                Pick the setup for your {deviceNoun(target.deviceType)}
                {target.company ? ` by ${target.company}` : ""}.
            </p>
            <div class="app-cards">
                {(target.setupOptions ?? []).map((o) => (
                    <button
                        key={o.name}
                        class="app-card"
                        onClick={() => onProceed(o.name)}
                    >
                        <b>{o.title}</b>
                        <span class="app-muted">{transportName(o.transport)}</span>
                    </button>
                ))}
                <button class="app-card" onClick={() => onProceed()}>
                    <b>No setup</b>
                    <span class="app-muted">Bluetooth / USB</span>
                </button>
            </div>
            <p>
                <button onClick={onBack}>Back</button>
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
                    {company ? `${company} ` : ""}
                    {noun} needs the Android app
                </h2>
                <p>
                    Dashcams like this are controlled over Wi-Fi, which browsers
                    don't let a web page do - and their modules are JavaScript
                    based, which the web demo can't load yet.
                </p>
                <p>The Fudge Android app speaks Wi-Fi directly:</p>
                <a href={APP_URL}>
                    <img
                        src="/images/GetItOnGooglePlay_Badge_Web_color_English.png"
                        alt="Get it on Google Play"
                        height="56"
                    />
                </a>
                <p>
                    <button onClick={onClose}>Back</button>
                </p>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Connecting screen: headline, progress, log console and debug terminal.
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
    /** A line typed into the debug terminal (goes to on_custom_command). */
    onCommand: (line: string) => void;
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
    onCommand,
}: ConnectingProps) {
    const logBoxRef = useRef<HTMLDivElement>(null);
    const [termOpen, setTermOpen] = useState(false);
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
                    <button onClick={onRetry}>Choose device</button>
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
                {phase === "idle" || phase === "failed" ? (
                    <button
                        class="app-icon-btn"
                        title="Debug terminal"
                        aria-label="Debug terminal"
                        onClick={() => setTermOpen(true)}
                        dangerouslySetInnerHTML={{ __html: terminalIcon }}
                    />
                ) : null}{" "}
                {phase === "failed" ? (
                    <button onClick={onRetry}>Try again</button>
                ) : phase === "idle" ? (
                    <button onClick={onRetry}>Connect</button>
                ) : null}{" "}
                <button onClick={onCancel} disabled={cancelling}>
                    {cancelling ? "Cancelling..." : "Cancel"}
                </button>
            </p>
            {termOpen && (
                <DebugTerminal
                    logs={logs}
                    onSend={onCommand}
                    onClose={() => setTermOpen(false)}
                />
            )}
        </>
    );
}
