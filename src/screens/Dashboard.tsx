import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import terminalIcon from "@material-symbols/svg-400/sharp/terminal.svg?raw";
import { DeviceIcon } from "../components/deviceIcons";
import { batteryAndroidIcon } from "../components/batteryIcons";
import { DebugTerminal } from "./DebugTerminal";
import { WidgetGroup, WidgetType } from "../backend/libpak.js";
import { deviceNoun, type DecodedWidget } from "../components/types";

interface Props {
    company?: string;
    deviceType?: string;
    props: Map<string, string>;
    widgets: DecodedWidget[];
    logs: string[];
    onSetting: (w: DecodedWidget, value: number | string) => void;
    /** Debug terminal line -> on_custom_command argv. */
    onCommand: (line: string) => void;
    onDisconnect: () => void;
}

function Battery({ label, pct }: { label: string; pct: number }) {
    const clamped = Math.max(0, Math.min(100, pct));
    return (
        <div
            class="app-batt"
            title={label}
            style={clamped <= 15 ? { color: "#e07a7a" } : undefined}
        >
            <span
                class="app-batt-icon"
                dangerouslySetInnerHTML={{ __html: batteryAndroidIcon(clamped) }}
            />
            <small>{Math.round(clamped)}%</small>
        </div>
    );
}

/** Text/number field that stops mirroring remote values while focused. */
function EditableField({
    value,
    type,
    disabled,
    onCommit,
}: {
    value: number | string;
    type: "text" | "number";
    disabled?: boolean;
    onCommit: (v: string) => void;
}) {
    const ref = useRef<HTMLInputElement>(null);
    const [txt, setTxt] = useState(String(value));
    useEffect(() => {
        if (document.activeElement !== ref.current) setTxt(String(value));
    }, [value]);
    return (
        <input
            ref={ref}
            type={type}
            value={txt}
            disabled={disabled}
            onInput={(e) => setTxt(e.currentTarget.value)}
            onChange={() => onCommit(txt)}
            onBlur={() => onCommit(txt)}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
            }}
        />
    );
}

function SliderField({
    v,
    min,
    max,
    disabled,
    onCommit,
}: {
    v: number;
    min: number;
    max: number;
    disabled?: boolean;
    onCommit: (v: number) => void;
}) {
    const ref = useRef<HTMLInputElement>(null);
    const [val, setVal] = useState(v);
    useEffect(() => {
        if (document.activeElement !== ref.current) setVal(v);
    }, [v]);
    return (
        <div class="app-slider">
            <input
                ref={ref}
                type="range"
                min={min}
                max={max}
                value={val}
                disabled={disabled}
                onInput={(e) => setVal(Number(e.currentTarget.value))}
                onChange={() => onCommit(val)}
            />
            <span>{val}</span>
        </div>
    );
}

function GraphView({ g }: { g: NonNullable<DecodedWidget["graph"]> }) {
    const pts = g.values;
    let body;
    if (!pts.length) {
        body = <div class="app-graph-empty">no data</div>;
    } else {
        const min = Math.min(...pts);
        const max = Math.max(...pts);
        const span = max - min || 1;
        const W = 100;
        const H = 40;
        const step = pts.length > 1 ? W / (pts.length - 1) : W;
        const poly = pts
            .map(
                (p, i) =>
                    `${(i * step).toFixed(2)},${(H - ((p - min) / span) * H).toFixed(2)}`
            )
            .join(" ");
        body = (
            <svg
                class="app-graph"
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
            >
                <polyline
                    points={poly}
                    fill="none"
                    stroke="#71aee5"
                    stroke-width="1.5"
                    vector-effect="non-scaling-stroke"
                />
            </svg>
        );
    }
    return (
        <>
            {(g.x_axis_name || g.y_axis_name) && (
                <div class="app-graph-labels">
                    <span>{g.y_axis_name}</span>
                    <span>{g.x_axis_name}</span>
                </div>
            )}
            {body}
        </>
    );
}

export function WidgetView({
    w,
    onSetting,
}: {
    w: DecodedWidget;
    onSetting: Props["onSetting"];
}) {
    switch (w.type) {
        case WidgetType.Button:
            return (
                <div
                    class="app-widget-btn"
                    aria-disabled={w.disabled ? "true" : undefined}
                    onClick={() => {
                        if (!w.disabled) onSetting(w, 1);
                    }}
                >
                    {w.title}
                </div>
            );
        case WidgetType.Boolean:
            return (
                <label class="app-toggle">
                    <input
                        type="checkbox"
                        checked={!!Number(w.value)}
                        disabled={w.disabled}
                        onChange={(e) =>
                            onSetting(w, e.currentTarget.checked ? 1 : 0)
                        }
                    />{" "}
                    {Number(w.value) ? "On" : "Off"}
                </label>
            );
        case WidgetType.Int:
            return (
                <EditableField
                    type="number"
                    value={Number(w.value ?? 0)}
                    disabled={w.disabled}
                    onCommit={(t) => onSetting(w, Number(t))}
                />
            );
        case WidgetType.Slider: {
            const s = w.slider ?? { v: Number(w.value ?? 0), min: 0, max: 100 };
            return (
                <SliderField
                    v={s.v}
                    min={s.min}
                    max={s.max}
                    disabled={w.disabled}
                    onCommit={(v) => onSetting(w, v)}
                />
            );
        }
        case WidgetType.String:
            return (
                <EditableField
                    type="text"
                    value={String(w.value ?? "")}
                    disabled={w.disabled}
                    onCommit={(t) => onSetting(w, t)}
                />
            );
        case WidgetType.Dropdown:
            return (
                <select
                    value={Number(w.value ?? 0)}
                    disabled={w.disabled}
                    onChange={(e) => onSetting(w, Number(e.currentTarget.value))}
                >
                    {(w.options ?? []).map((opt, i) => (
                        <option key={i} value={i}>
                            {opt}
                        </option>
                    ))}
                </select>
            );
        case WidgetType.Graph:
            return <GraphView g={w.graph ?? { x_axis_name: "", y_axis_name: "", values: [] }} />;
        default:
            return <small class="app-muted">unsupported widget</small>;
    }
}

export function Dashboard({
    company,
    deviceType,
    props,
    widgets,
    logs,
    onSetting,
    onCommand,
    onDisconnect,
}: Props) {
    const [termOpen, setTermOpen] = useState(false);
    const name =
        props.get("name") ||
        `${company ?? ""} ${deviceNoun(deviceType)}`.trim();
    const fw = props.get("firmware-version");
    const batteries = ["battery-main", "battery-left", "battery-right"]
        .map((k) => ({ k, v: Number(props.get(k)) }))
        .filter((b) => !Number.isNaN(b.v));
    const dash = widgets.filter((w) => w.group === WidgetGroup.Default);

    return (
        <>
            <div class="app-dash-head">
                <DeviceIcon deviceType={deviceType} class="app-dash-icon" />
                <div class="app-dash-title">
                    <b>{name}</b>
                    {fw && <small>firmware {fw}</small>}
                </div>
                {batteries.map((b) => (
                    <Battery
                        key={b.k}
                        label={b.k.replace("battery-", "")}
                        pct={b.v}
                    />
                ))}
                <div
                    class="app-icon-btn"
                    title="Debug terminal"
                    aria-label="Debug terminal"
                    onClick={() => setTermOpen(true)}
                    dangerouslySetInnerHTML={{ __html: terminalIcon }}
                />
                <div class="app-btn accent-red" onClick={onDisconnect}>
                    Disconnect
                </div>
            </div>
            {dash.length ? (
                <div class="app-widgets">
                    {dash.map((w) => (
                        <div key={w.name} class="app-widget">
                            {w.type !== WidgetType.Button && <h4>{w.title}</h4>}
                            <WidgetView w={w} onSetting={onSetting} />
                        </div>
                    ))}
                </div>
            ) : (
                <p class="app-muted">
                    No widgets - "{name}" did not register any for this setup
                    option. Try reconnecting with a different setup option.
                </p>
            )}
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
