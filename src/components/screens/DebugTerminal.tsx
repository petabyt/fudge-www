import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

interface Props {
    logs: string[];
    onSend: (line: string) => void;
    onClose: () => void;
}

/** Floating debug terminal: the same log feed as the connecting screen plus
 * an input whose lines go to the module's on_custom_command. */
export function DebugTerminal({ logs, onSend, onClose }: Props) {
    const [line, setLine] = useState("");
    const logBoxRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        logBoxRef.current?.scrollTo(0, logBoxRef.current.scrollHeight);
    }, [logs]);
    useEffect(() => inputRef.current?.focus(), []);

    const submit = (): void => {
        if (!line.trim()) return;
        onSend(line);
        setLine("");
    };

    return (
        <div class="app-modal-backdrop" onClick={onClose}>
            <div
                class="app-modal app-terminal"
                role="dialog"
                aria-modal="true"
                aria-label="Debug terminal"
                onClick={(e) => e.stopPropagation()}
            >
                <div
                    class="app-console"
                    ref={logBoxRef}
                >
                    {logs.map((l, i) => (
                        <div key={i}>{l}</div>
                    ))}
                    {!logs.length && <span class="app-muted">— no output yet —</span>}
                </div>
                <div class="app-term-row">
                    <input
                        ref={inputRef}
                        type="text"
                        placeholder="command args… (module's on_custom_command)"
                        spellcheck={false}
                        value={line}
                        onInput={(e) => setLine(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") submit();
                            if (e.key === "Escape") onClose();
                        }}
                    />
                    <div class="app-btn" onClick={submit}>Run</div>
                    <div class="app-btn" onClick={onClose}>Close</div>
                </div>
            </div>
        </div>
    );
}
