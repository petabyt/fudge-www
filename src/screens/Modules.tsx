import { h } from "preact";
import type { PakModuleManifest } from "../backend/manifest";

/** Read-only catalogue of the compile-time module manifests: what each
 * module drives and who wrote it. */
export function Modules({ manifests }: { manifests: PakModuleManifest[] }) {
    return (
        <div class="app-modules">
            <h1>Modules</h1>
            <p class="app-muted">
                Modules are bundled into the web app as Webassembly or Javascript blobs.
            </p>
            {manifests.map((m) => (
                <div key={m.id} class="app-module">
                    <b>{m.name}</b>
                    <p class="app-module-desc">{m.description}</p>
                    <p class="app-module-meta">
                        by {m.author || "unknown"}
                        {m.version !== undefined && ` · v${m.version}`}
                    </p>
                </div>
            ))}
        </div>
    );
}
