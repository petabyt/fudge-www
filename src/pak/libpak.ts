/** Enums/constants mirrored from libpak's public C API
 * (libpak/include/*.h). Deliberately dependency-free so both src/pak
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
}

/** enum PakScreen (libpak/include/runtime.h) — subset the demo drives. */
export const PakScreen = {
    NONE: 0,
    CONNECT: 1,
    DASHBOARD: 101,
} as const;

/** enum PakDeviceStateFilter (libpak/include/bluetooth.h) */
export const PakDeviceFilter = {
    BONDED: 1,
    CONNECTED: 2,
} as const;

/** enum PakTransport (libpak/include/runtime.h) */
export const PakTransport = {
    BLUETOOTH: 1,
    USB: 2,
    WIFI_AP: 3,
    USB_DEVICE_MODE: 4,
    HOST_WIFI_AP: 5,
    LOCAL_NETWORK_UDP: 6,
    INTERNET: 7,
} as const;
