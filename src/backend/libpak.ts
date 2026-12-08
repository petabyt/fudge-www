/** Enums/constants mirrored from libpak's public C API
 * (libpak/include/*.h). Deliberately dependency-free so both src/backend
 * internals and the UI bundle can share one definition. */

/** enum WidgetType (libpak/include/runtime.h) */
export enum WidgetType {
    Button = 0,
    Boolean,
    Int,
    Slider,
    String,
    Dropdown,
    Graph,
    Equalizer,
}

/** enum WidgetGroup (libpak/include/runtime.h) */
export enum WidgetGroup {
    Default = 0,
    Liveview = 1,
    Audio = 2,
}

/** enum PakScreen (libpak/include/runtime.h) */
export const PakScreen = {
    NONE: 0,
    CONNECT: 1,
    DASHBOARD: 101,
    FILE_GALLERY: 102,
    FILE_VIEWER: 103,
    GEOTAGGING: 104,
    LIVEVIEW: 105,
    LIVE_FEED: 106,
    INTERVALOMETER: 107,
} as const;

/** enum PakDeviceStateFilter (libpak/include/bluetooth.h) */
export const PakDeviceFilter = {
    BONDED: 1,
    CONNECTED: 2,
} as const;

/** enum PakTransport (libpak/include/manifest.h) */
export const PakTransport = {
    BLUETOOTH: 1,
    USB: 2,
    WIFI_AP: 3,
    USB_DEVICE_MODE: 4,
    HOST_WIFI_AP: 5,
    LOCAL_NETWORK_UDP: 6,
    INTERNET: 7,
} as const;
