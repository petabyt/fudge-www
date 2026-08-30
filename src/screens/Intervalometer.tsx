import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

interface Props {
    onCustomCommand: (args: string[]) => void;
}

/** Built-in intervalometer screen: timed remote capture driven entirely
 * host-side. Shutter/focus go to the module as PAK_CMD_* custom commands
 * ("shutter-down"/"shutter-up"/"focus-down"/"focus-up"), the same strings
 * the Android app's built-in screen sends - no module widgets involved. */

const HOLD_MS = 250;

function pulse(command: (args: string[]) => void, name: string): void {
    command([`${name}-down`]);
    setTimeout(() => command([`${name}-up`]), HOLD_MS);
}

export function Intervalometer({ onCustomCommand }: Props) {
    const [shots, setShots] = useState(10);
    const [seconds, setSeconds] = useState(5);
    const [running, setRunning] = useState(false);
    const [captured, setCaptured] = useState(0);

    const shotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const runningRef = useRef(false);
    runningRef.current = running;

    const stopLoop = (): void => {
        if (shotTimer.current) clearTimeout(shotTimer.current);
        if (holdTimer.current) clearTimeout(holdTimer.current);
        shotTimer.current = null;
        holdTimer.current = null;
        runningRef.current = false;
        setRunning(false);
    };

    // Session teardown unmounts us; make sure no timers outlive the screen.
    useEffect(() => stopLoop, []);

    const shoot = (k: number): void => {
        if (!runningRef.current) return;
        pulse(onCustomCommand, "shutter");
        setCaptured(k);
        if (k < Math.max(1, shots)) {
            shotTimer.current = setTimeout(
                () => shoot(k + 1),
                Math.max(1, seconds) * 1000
            );
        } else {
            stopLoop();
        }
    };

    const startLoop = (): void => {
        setCaptured(0);
        setRunning(true);
        runningRef.current = true;
        shoot(1);
    };

    const hold = (name: string, down: boolean): void => {
        onCustomCommand([`${name}-${down ? "down" : "up"}`]);
    };

    const status = running
        ? captured > 0
            ? `captured #${captured}/${shots}`
            : "capturing"
        : "Not started";

    return (
        <div class="app-interval">
            <div class="app-interval-panel">
                <h3>Intervalometer</h3>
                <label class="app-interval-field">
                    <span>How many shots to take</span>
                    <input
                        type="number"
                        min={1}
                        step={1}
                        value={shots}
                        disabled={running}
                        onInput={(e) =>
                            setShots(
                                Math.max(1, parseInt((e.target as HTMLInputElement).value, 10) || 1)
                            )
                        }
                    />
                </label>
                <label class="app-interval-field">
                    <span>Seconds between each shot</span>
                    <input
                        type="number"
                        min={1}
                        step={1}
                        value={seconds}
                        disabled={running}
                        onInput={(e) =>
                            setSeconds(
                                Math.max(1, parseInt((e.target as HTMLInputElement).value, 10) || 1)
                            )
                        }
                    />
                </label>
                <div class={`app-interval-status${running ? " active" : ""}`}>
                    {status}
                </div>
                <div class="app-btn app-interval-toggle" onClick={running ? stopLoop : startLoop}>
                    {running ? "Stop interval" : "Start interval"}
                </div>
            </div>
            <div class="app-interval-panel app-interval-capture">
                <div
                    class="app-btn app-shutter-btn"
                    onPointerDown={() => {
                        if (!running) hold("shutter", true);
                    }}
                    onPointerUp={() => hold("shutter", false)}
                    onPointerLeave={(e: PointerEvent) => {
                        if (e.buttons) hold("shutter", false);
                    }}
                >
                    Shutter
                </div>
                <div
                    class="app-btn app-focus-btn"
                    onPointerDown={() => hold("focus", true)}
                    onPointerUp={() => hold("focus", false)}
                    onPointerLeave={(e: PointerEvent) => {
                        if (e.buttons) hold("focus", false);
                    }}
                >
                    Focus
                </div>
            </div>
        </div>
    );
}
