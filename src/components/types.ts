/** Presentation helpers for the connection screens. The actual enums and the
 * widget shape live in src/backend (libpak.js / structs.js); this file only adds
 * UI wording. */

import { PakTransport } from "../backend/libpak.js";

export type { DecodedWidget } from "../backend/structs.js";

const NOUNS: Record<string, string> = {
    earbuds: "pair of earbuds",
    headphones: "pair of headphones",
    "smart-glasses": "pair of smart glasses",
};

/** Human phrase for a PAK_DEVICE_* type ("earbuds" -> "pair of earbuds"). */
export function deviceNoun(deviceType: string | undefined): string {
    if (!deviceType) return "device";
    return NOUNS[deviceType] ?? deviceType.replaceAll("-", " ");
}

const TRANSPORT_NAMES: Record<number, string> = {
    [PakTransport.BLUETOOTH]: "Bluetooth",
    [PakTransport.USB]: "USB",
    [PakTransport.WIFI_AP]: "Wi-Fi network",
    [PakTransport.USB_DEVICE_MODE]: "USB device mode",
    [PakTransport.HOST_WIFI_AP]: "Wi-Fi hotspot",
    [PakTransport.LOCAL_NETWORK_UDP]: "Local network",
    [PakTransport.INTERNET]: "Internet",
};

export function transportName(transport: number): string {
    return TRANSPORT_NAMES[transport] ?? `transport ${transport}`;
}
