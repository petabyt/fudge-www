import { h } from "preact";
import { PakScreen } from "../backend/libpak.js";
import { Dashboard } from "./Dashboard";
import { Intervalometer } from "./Intervalometer";
import type { DecodedWidget } from "../components/types";

const NAV = [
    { id: PakScreen.DASHBOARD, label: "Dashboard" },
    { id: PakScreen.FILE_GALLERY, label: "Gallery" },
    { id: PakScreen.GEOTAGGING, label: "Geotagging" },
    { id: PakScreen.LIVEVIEW, label: "Liveview" },
    { id: PakScreen.LIVE_FEED, label: "Live feed" },
    { id: PakScreen.INTERVALOMETER, label: "Intervalometer" },
] as const;

interface Props {
    company?: string;
    deviceType?: string;
    props: Map<string, string>;
    widgets: DecodedWidget[];
    logs: string[];
    screens: number[];
    activeScreen: number;
    onSelectScreen: (screen: number) => void;
    onSetting: (w: DecodedWidget, value: number | string) => void;
    onCommand: (line: string) => void;
    onCustomCommand: (args: string[]) => void;
    onDisconnect: () => void;
}

export function Session({
    screens,
    activeScreen,
    onSelectScreen,
    ...dash
}: Props) {
    const items = NAV.filter((n) => screens.includes(n.id));
    return (
        <div class="app-session">
            {items.length > 0 && (
                <nav class="app-screen-nav" aria-label="Device screens">
                    {items.map((n) => (
                        <div
                            key={n.id}
                            class={
                                "app-screen-nav-item" +
                                (n.id === activeScreen ? " active" : "")
                            }
                            onClick={() => onSelectScreen(n.id)}
                        >
                            {n.label}
                        </div>
                    ))}
                </nav>
            )}
            <div class="app-screen">
                {activeScreen === PakScreen.DASHBOARD ? (
                    <div class="app-dash">
                        <Dashboard {...dash} />
                    </div>
                ) : activeScreen === PakScreen.INTERVALOMETER ? (
                    <div class="app-dash">
                        <Intervalometer onCustomCommand={dash.onCustomCommand} />
                    </div>
                ) : (
                    <div class="app-screen-placeholder">
                        <p class="app-muted">Not supported yet.</p>
                    </div>
                )}
            </div>
        </div>
    );
}
