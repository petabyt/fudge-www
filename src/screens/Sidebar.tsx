import { h, Fragment } from "preact";
import devicesIcon from "@material-symbols/svg-400/sharp/devices_other.svg?raw";
import extensionIcon from "@material-symbols/svg-400/sharp/extension.svg?raw";
import infoIcon from "@material-symbols/svg-400/sharp/info.svg?raw";
import dashboardIcon from "@material-symbols/svg-400/sharp/dashboard.svg?raw";
import galleryIcon from "@material-symbols/svg-400/sharp/photo_library.svg?raw";
import geotagIcon from "@material-symbols/svg-400/sharp/location_on.svg?raw";
import liveviewIcon from "@material-symbols/svg-400/sharp/camera.svg?raw";
import liveFeedIcon from "@material-symbols/svg-400/sharp/stream.svg?raw";
import intervalIcon from "@material-symbols/svg-400/sharp/timer.svg?raw";
import disconnectIcon from "@material-symbols/svg-400/sharp/link_off.svg?raw";
import { PakScreen } from "../backend/libpak.js";

/** Sidebar items for the non-connected app screens. */
const APP_ITEMS = [
    { id: "target", label: "Connect", icon: devicesIcon },
    { id: "modules", label: "Modules", icon: extensionIcon },
    { id: "about", label: "About", icon: infoIcon },
] as const;

/** The module's registered screens (the former in-page screen nav). */
const SCREEN_ITEMS = [
    { id: PakScreen.DASHBOARD, label: "Dashboard", icon: dashboardIcon },
    { id: PakScreen.FILE_GALLERY, label: "Gallery", icon: galleryIcon },
    { id: PakScreen.GEOTAGGING, label: "Geotagging", icon: geotagIcon },
    { id: PakScreen.LIVEVIEW, label: "Liveview", icon: liveviewIcon },
    { id: PakScreen.LIVE_FEED, label: "Live feed", icon: liveFeedIcon },
    { id: PakScreen.INTERVALOMETER, label: "Intervalometer", icon: intervalIcon },
] as const;

export type AppScreen = (typeof APP_ITEMS)[number]["id"];

interface Props {
    /** "app": site navigation; "session": the connected module's screens. */
    mode: "app" | "session";
    /** App mode: which item is active. */
    active?: string;
    onNavigate: (screen: AppScreen) => void;
    /** Session mode: module's supported screens + the active one. */
    screens?: number[];
    activeScreen?: number;
    onSelectScreen?: (screen: number) => void;
    onDisconnect?: () => void;
}

export function Sidebar({
    mode,
    active,
    onNavigate,
    screens,
    activeScreen,
    onSelectScreen,
    onDisconnect,
}: Props) {
    return (
        <aside class="app-side" aria-label="App navigation">
            <a class="app-side-brand" href="/">Fudge</a>
            {mode === "app" ? (
                APP_ITEMS.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        class={"app-side-item" + (active === item.id ? " active" : "")}
                        aria-current={active === item.id ? "page" : undefined}
                        title={item.label}
                        onClick={() => onNavigate(item.id)}
                    >
                        <span class="app-side-icon" dangerouslySetInnerHTML={{ __html: item.icon }} />
                        <span class="app-side-label">{item.label}</span>
                    </button>
                ))
            ) : (
                <>
                    {SCREEN_ITEMS.filter((n) => screens?.includes(n.id)).map((n) => (
                        <button
                            key={n.id}
                            type="button"
                            class={
                                "app-side-item" +
                                (n.id === activeScreen ? " active" : "")
                            }
                            aria-current={n.id === activeScreen ? "page" : undefined}
                            title={n.label}
                            onClick={() => onSelectScreen?.(n.id)}
                        >
                            <span class="app-side-icon" dangerouslySetInnerHTML={{ __html: n.icon }} />
                            <span class="app-side-label">{n.label}</span>
                        </button>
                    ))}
                    {onDisconnect && (
                        <>
                            <div class="app-side-spacer" />
                            <button
                                type="button"
                                class="app-side-item app-side-exit"
                                title="Disconnect"
                                onClick={() => onDisconnect()}
                            >
                                <span class="app-side-icon" dangerouslySetInnerHTML={{ __html: disconnectIcon }} />
                                <span class="app-side-label">Disconnect</span>
                            </button>
                        </>
                    )}
                </>
            )}
        </aside>
    );
}
