import { h } from "preact";

/** App credits and links — the old site nav/footer's app-relevant content. */
export function About() {
    return (
        <div class="app-about">
            <h1>About Fudge</h1>
            <p>
                Fudge connects to cameras, earbuds, and other gadgets right in
                your browser over Bluetooth, USB, and Wi-Fi.
            </p>
            <h2>Links</h2>
            <ul>
                <li>
                    <a href="https://github.com/petabyt/fantasyfudge">Source Code</a>
                </li>
                <li>
                    <a href="/supported/">Supported Devices</a>
                </li>
                <li>
                    <a href="/help/">Help</a>
                </li>
                <li>
                    <a href="/transparency/">Transparency</a>
                </li>
            </ul>
            <h2>Credits</h2>
            <p>
                &copy; 2023-2026 Fudge by <a href="https://danielc.dev/">Daniel Cook</a>,{" "}
                <a href="https://futo.org/">FUTO</a>.
            </p>
        </div>
    );
}
