import { h } from "preact";
import { memo } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import terminalIcon from "@material-symbols/svg-400/sharp/terminal.svg?raw";
import {
    DeviceIcon,
    loadDeviceIcon,
    loadNamedIcon,
} from "../components/deviceIcons";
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
    onSetting: (
        w: DecodedWidget,
        value: number | string,
        bands?: { name: string; value: number; min: number; max: number }[]
    ) => void;
    /** Debug terminal line -> on_custom_command argv. */
    onCommand: (line: string) => void;
    onDisconnect: () => void;
}

/** Battery pill with an optional device glyph stacked above (left/right bud,
 * charging case). `flip` mirrors the glyph for the left bud. */
function Battery({
    label,
    pct,
    icon,
    flip,
}: {
    label: string;
    pct: number;
    icon?: string;
    flip?: boolean;
}) {
    const clamped = Math.max(0, Math.min(100, pct));
    return (
        <div
            class="app-batt"
            title={label}
            style={clamped <= 15 ? { color: "#e07a7a" } : undefined}
        >
            {icon ? (
                <span
                    class={"app-batt-device" + (flip ? " flip" : "")}
                    dangerouslySetInnerHTML={{ __html: icon }}
                />
            ) : null}
            <span
                class="app-batt-icon"
                dangerouslySetInnerHTML={{ __html: batteryAndroidIcon(clamped) }}
            />
            <small>{Math.round(clamped)}%</small>
        </div>
    );
}

/** Per-slot device glyphs: left/right buds mirrored, case glyph for "main".
 * Only meaningful for earbuds; other devices show bare battery pills. */
function useBattIcons(deviceType?: string): Record<string, string> {
    const [icons, setIcons] = useState<Record<string, string>>({});
    useEffect(() => {
        if (deviceType !== "earbuds") return;
        let alive = true;
        void Promise.all([
            loadNamedIcon("earbud_case"),
            loadDeviceIcon("earbuds"),
        ]).then(([caseIcon, budIcon]) => {
            if (alive) setIcons({ main: caseIcon, left: budIcon, right: budIcon });
        });
        return () => {
            alive = false;
        };
    }, [deviceType]);
    return icons;
}

/** Text/number field that stops mirroring remote values while focused. */
function EditableField({
    value,
    type,
    onCommit,
}: {
    value: number | string;
    type: "text" | "number";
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
    onCommit,
}: {
    v: number;
    min: number;
    max: number;
    onCommit: (v: number) => void;
}) {
    const ref = useRef<HTMLInputElement>(null);
    const [val, setVal] = useState(v);
    useEffect(() => {
        // Uncontrolled input: only sync when the change came from outside
        // (module echo / store), never while the user holds the slider.
        if (ref.current && document.activeElement !== ref.current) {
            ref.current.value = String(v);
            setVal(v);
        }
    }, [v]);
    return (
        <div class="app-slider">
            <input
                ref={ref}
                type="range"
                min={String(min)}
                max={String(max)}
                defaultValue={String(v)}
                onInput={(e) => setVal(Number(e.currentTarget.value))}
                onChange={(e) => onCommit(Number(e.currentTarget.value))}
            />
            <span>{String(val)}</span>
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
                <polygon
                    class="app-graph-area"
                    points={`0,${H} ${poly} ${W},${H}`}
                />
                <polyline
                    points={poly}
                    fill="none"
                    stroke="var(--accent)"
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

/** Equalizer: one vertical slider per band; every drag sends the complete
 * band array (on_setting_changed receives the whole new value). */
// memo: App re-renders on every battery tick; skip when the widget object
// (identity) and the stable onSetting callback are unchanged.
const EqualizerView = memo(function EqualizerView({
    w,
    onSetting,
}: {
    w: DecodedWidget;
    onSetting: Props["onSetting"];
}) {
    const bands = w.equalizer?.bands ?? [];
    const box = useRef<HTMLDivElement>(null);
    const inputs = useRef<(HTMLInputElement | null)[]>([]);
    const [live, setLive] = useState(bands);
    const sig = bands.map((b) => Math.round(b.value)).join(",");
    useEffect(() => {
        if (box.current?.contains(document.activeElement)) return;
        setLive((prev) =>
            prev.length === bands.length &&
            prev.every((b, i) => Math.round(b.value) === Math.round(bands[i].value))
                ? prev
                : bands,
        );
        // Uncontrolled thumbs: follow genuine external changes only, never
        // while the user holds a band.
        bands.forEach((b, i) => {
            const el = inputs.current[i];
            if (el) el.value = String(b.value);
        });
    }, [sig]);
    const setBand = (i: number, v: number): void => {
        const next = live.map((b, j) => (j === i ? { ...b, value: v } : b));
        setLive(next);
        onSetting(w, v, next);
    };
    if (!bands.length) return <small class="app-muted">no bands</small>;
    return (
        <div ref={box} class="app-eq">
            {live.map((b, i) => (
                <div key={i} class="app-eq-band">
                    <span class="app-eq-value">
                        {b.value > 0 ? `+${b.value}` : String(b.value)}
                    </span>
                    <input
                        ref={(el) => {
                            inputs.current[i] = el;
                        }}
                        type="range"
                        min={String(b.min)}
                        max={String(b.max)}
                        defaultValue={String(b.value)}
                        style={{
                            "--eq-fill": String(
                                Math.min(
                                    1,
                                    Math.max(
                                        0,
                                        (b.value - b.min) / (b.max - b.min)
                                    )
                                )
                            ),
                        }}
                        onInput={(e) => setBand(i, Number(e.currentTarget.value))}
                    />
                    <span class="app-eq-name">{b.name}</span>
                </div>
            ))}
        </div>
    );
});

/** Segmented control (small dropdowns). Renders horizontally; if any option
 * label would overflow its half-width card, flags the widget wide so it
 * snaps to the full grid row. */
/** Segmented control (small dropdowns): items share the card width. The
 * card's CSS (min-width: min-content + flex-wrap on the board) snaps it to
 * the full row when the labels don't fit at half width — no measurement. */
function SegmentedControl({
    options,
    value,
    onPick,
}: {
    options: string[];
    value: number;
    onPick: (i: number) => void;
}) {
    return (
        <div class="app-seg" role="radiogroup">
            {options.map((opt, i) => (
                <div
                    key={i}
                    class={
                        "app-seg-item" +
                        (Number(value ?? 0) === i ? " active" : "")
                    }
                    role="radio"
                    aria-checked={Number(value ?? 0) === i}
                    onClick={() => onPick(i)}
                >
                    {opt}
                </div>
            ))}
        </div>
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
                    onClick={() => onSetting(w, 1)}
                >
                    {w.title}
                </div>
            );
        case WidgetType.Boolean:
            return (
                <label class="app-switch">
                    <input
                        type="checkbox"
                        checked={!!Number(w.value)}
                        onChange={(e) =>
                            onSetting(w, e.currentTarget.checked ? 1 : 0)
                        }
                    />
                    <span class="app-switch-pill" aria-hidden="true" />
                    <span class="app-switch-label">
                        {Number(w.value) ? "On" : "Off"}
                    </span>
                </label>
            );
        case WidgetType.Int:
            return (
                <EditableField
                    type="number"
                    value={Number(w.value ?? 0)}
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
                    onCommit={(v) => onSetting(w, v)}
                />
            );
        }
        case WidgetType.String:
            return (
                <EditableField
                    type="text"
                    value={String(w.value ?? "")}
                    onCommit={(t) => onSetting(w, t)}
                />
            );
        case WidgetType.Dropdown: {
            const options = w.options ?? [];
            // Small option sets read better as a segmented control.
            if (options.length > 0 && options.length <= 5) {
                return (
                    <SegmentedControl
                        options={options}
                        value={Number(w.value ?? 0)}
                        onPick={(i) => onSetting(w, i)}
                    />
                );
            }
            return (
                <select
                    value={Number(w.value ?? 0)}
                    onChange={(e) => onSetting(w, Number(e.currentTarget.value))}
                >
                    {options.map((opt, i) => (
                        <option key={i} value={i}>
                            {opt}
                        </option>
                    ))}
                </select>
            );
        }
        case WidgetType.Graph:
            return <GraphView g={w.graph ?? { x_axis_name: "", y_axis_name: "", values: [] }} />;
        case WidgetType.Equalizer:
            return <EqualizerView w={w} onSetting={onSetting} />;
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
    const battIcons = useBattIcons(deviceType);
    const battLabels: Record<string, string> = {
        main: "case",
        left: "left bud",
        right: "right bud",
    };

    return (
        <>
            <div class="app-dash-head">
                <DeviceIcon deviceType={deviceType} class="app-dash-icon" />
                <div class="app-dash-title">
                    <b>{name}</b>
                    {fw && <small>firmware {fw}</small>}
                </div>
                {batteries.map((b) => {
                    const slot = b.k.replace("battery-", "");
                    return (
                        <Battery
                            key={b.k}
                            label={battLabels[slot] ?? slot}
                            pct={b.v}
                            icon={battIcons[slot]}
                            flip={slot === "left"}
                        />
                    );
                })}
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
                        <div
                            key={w.name}
                            class="app-widget"
                            data-type={WidgetType[w.type]?.toLowerCase()}
                            inert={w.disabled || undefined}
                        >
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
