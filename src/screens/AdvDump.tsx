import { h } from "preact";
import { useState } from "preact/hooks";
import { jqQuote } from "../backend/advdump";

interface Props {
    /** Display name of the granted device (used by the jq filter). */
    name: string;
    /** Parse/ingest error or paste-gate message from the last submission. */
    error: string | null;
    /** The device advertises a requiresBond service: the banner explains
     * the exit + OS-pairing dance (pairing in-browser aborts Chromium). */
    bondNotice: boolean;
    onSubmit: (text: string) => void;
    onExit: () => void;
    onSkip: () => void;
    onCancel: () => void;
}

/**
 * Linux/BlueZ fallback for targets with requiresFullMfgData: Chromium there
 * has no watchAdvertisements, so the user pastes BlueZ's cached advertisement
 * (via busctl) and the host ingests it as if it had been received over the
 * air. When the advertisement advertises a requiresBond service, the banner
 * explains the exit + OS-pairing dance: bonding while this page holds the
 * device blocks the pairing, and pairing in-browser aborts Chromium.
 */
export function AdvDump({
    name,
    error,
    bondNotice,
    onSubmit,
    onExit,
    onSkip,
    onCancel,
}: Props) {
    const [text, setText] = useState("");
    const cmd =
        `busctl call org.bluez / org.freedesktop.DBus.ObjectManager ` +
        `GetManagedObjects --json=pretty | jq -c '.data[0] | with_entries(select(` +
        `.value["org.bluez.Device1"].Name?.data? == ${jqQuote(name)}))'`;

    return (
        <>
            <h2>Manual advertisement capture</h2>
            {bondNotice ? (
                <div class="app-bond-notice">
                    <p>
                        <b>{name}</b> requires bonding. Chromium blocks bonding
                        while this page is open, so: exit the app, pair the
                        camera with the OS (e.g.{" "}
                        <code>bluetoothctl pair</code> or your system Bluetooth
                        settings), then reopen the app, reconnect and paste the
                        dump below. If the camera is already bonded, paste the
                        dump and continue.
                    </p>
                    <div class="app-actions">
                        <div class="app-btn accent-red" onClick={onExit}>
                            Exit to /app
                        </div>
                    </div>
                </div>
            ) : null}
            <p>
                Chrome for Linux doesn't{" "}
                <a
                    href="https://github.com/WebBluetoothCG/web-bluetooth/blob/main/implementation-status.md"
                    target="_blank"
                    rel="noreferrer"
                >
                    support watchAdvertisements
                </a>
                , which is required to connect to this specific device. If you
                are comfortable, you can run this command and paste the output
                here. It will grab the cached BlueZ advertisement over dbus and
                allow this app to connect.
            </p>
            <pre class="app-cmd">{cmd}</pre>
            <small class="app-muted">
                Run it while the camera is freshly in pairing mode - the pairing
                token may rotate between sessions, and the camera must not be
                connected (BlueZ drops advertisement data then). Requires jq;
                the full unfiltered output works too.
            </small>
            <textarea
                class="app-dump-input"
                spellcheck={false}
                placeholder="paste busctl output here"
                value={text}
                onInput={(e) => setText(e.currentTarget.value)}
            />
            {error ? <p class="app-error">Error: {error}</p> : null}
            <div class="app-actions">
                <div
                    class="app-btn accent-blue"
                    aria-disabled={text.trim() ? undefined : "true"}
                    onClick={text.trim() ? () => onSubmit(text) : undefined}
                >
                    Connect
                </div>
                <div class="app-btn" onClick={onSkip}>
                    Continue without dump
                </div>
                <div class="app-btn accent-red" onClick={onCancel}>
                    Cancel
                </div>
            </div>
        </>
    );
}
