import { h } from "preact";
import { PakScreen } from "../backend/libpak.js";
import { Dashboard } from "./Dashboard";
import { Intervalometer } from "./Intervalometer";
import type { DecodedWidget } from "../components/types";

interface Props {
    company?: string;
    deviceType?: string;
    props: Map<string, string>;
    widgets: DecodedWidget[];
    logs: string[];
    activeScreen: number;
    onSetting: (w: DecodedWidget, value: number | string) => void;
    onCommand: (line: string) => void;
    onCustomCommand: (args: string[]) => void;
}

export function Session({
    activeScreen,
    ...dash
}: Props) {
    return (
        <div class="app-session">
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
