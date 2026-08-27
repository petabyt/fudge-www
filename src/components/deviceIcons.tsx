import { h } from "preact";
import { useEffect, useState } from "preact/hooks";

/** Device-type icons, loaded lazily: only the SVGs actually rendered are
 * fetched (one tiny chunk each via import.meta.glob), so the demo bundle does
 * not carry all ~30 Material Symbols. Mapping mirrors PAK_DEVICE_* from
 * libpak/include/runtime.h. */

const FILE_BY_TYPE: Record<string, string> = {
    "professional-camera": "photo_camera",
    "action-camera": "videocam",
    dashcam: "camera_video",
    "generic-camera": "camera",
    lens: "dirty_lens",
    "wifi-sd-card": "sd_card",
    doorbell: "doorbell",
    "generic-home-device": "home",
    desk: "desk",
    "generic-furniture": "chair",
    "3d-printer": "print",
    headphones: "headphones",
    earbuds: "earbuds",
    speakers: "speaker_group",
    "generic-audio": "graphic_eq",
    "smart-glasses": "eyeglasses",
    "smart-tv": "tv",
    smartwatch: "watch",
    "generic-medical-wearable": "monitor_heart",
    "generic-exercise-machine": "fitness_center",
    "power-tool": "tools_power_drill",
    "game-controller": "gamepad",
    drone: "drone",
    "generic-remote-control": "settings_remote",
    scooter: "scooter",
    bicycle: "pedal_bike",
    "generic-rideable": "two_wheeler",
    "automotive-infotainment": "navigation",
    "automotive-diagnostic": "car_repair",
    "generic-automotive": "directions_car",
};

const FALLBACK_FILE = "devices_other";

// Lazy-load only the mapped icons - the package contains thousands of
// symbols, so neither an unrestricted wildcard nor a computed pattern works
// here (Vite needs a static pattern; this brace list must stay in sync with
// FILE_BY_TYPE above).
const loaders = import.meta.glob<string>(
    "/node_modules/@material-symbols/svg-400/sharp/{camera,camera_video,car_repair,chair,desk,devices_other,directions_car,dirty_lens,doorbell,drone,earbuds,eyeglasses,fitness_center,gamepad,graphic_eq,headphones,home,monitor_heart,navigation,pedal_bike,photo_camera,print,scooter,sd_card,settings_remote,speaker_group,tools_power_drill,tv,two_wheeler,videocam,watch}.svg",
    { query: "?raw", import: "default" }
) as Record<string, () => Promise<string>>;

// Key the loaders by file stem so we don't depend on how Vite shapes paths.
const byFile = new Map<string, () => Promise<string>>();
for (const [path, load] of Object.entries(loaders)) {
    byFile.set(
        path.replace(/^.*\//, "").replace(/\.svg$/, ""),
        load
    );
}

const cache = new Map<string, Promise<string>>();

/** Fetch the raw SVG markup for a device type (cached per icon file). */
export function loadDeviceIcon(deviceType: string | undefined): Promise<string> {
    const file = (deviceType && FILE_BY_TYPE[deviceType]) || FALLBACK_FILE;
    let p = cache.get(file);
    if (!p) {
        p = (byFile.get(file) ?? (() => Promise.resolve("")))();
        cache.set(file, p);
    }
    return p;
}

/** Async device icon; fetches just this type's SVG chunk on demand. */
export function DeviceIcon({
    deviceType,
    class: cls,
}: {
    deviceType?: string;
    class?: string;
}) {
    const [svg, setSvg] = useState("");
    useEffect(() => {
        let alive = true;
        setSvg("");
        void loadDeviceIcon(deviceType).then((s) => {
            if (alive) setSvg(s);
        });
        return () => {
            alive = false;
        };
    }, [deviceType]);
    return <span class={cls} dangerouslySetInnerHTML={{ __html: svg }} />;
}
