/** Capability probe for the browser APIs the connect flows depend on.
 * Pure main-thread checks — no side effects, safe to call anywhere. */

export interface ApiStatus {
    /** crossOriginIsolated (COOP/COEP) — the SAB-backed bridge. */
    isolated: boolean;
    /** Web Bluetooth (BLE grants). */
    hasBle: boolean;
    /** Web Serial (classic/SPP grants). */
    hasSerial: boolean;
    /** Web USB (USB-transport options). */
    hasUsb: boolean;
    /** Secure context — radio APIs only exist in one. */
    secure: boolean;
}

export function browserApiStatus(): ApiStatus {
    return {
        isolated:
            typeof SharedArrayBuffer !== "undefined" &&
            !!(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated,
        hasBle: !!(navigator as { bluetooth?: unknown }).bluetooth,
        hasSerial: !!(navigator as { serial?: unknown }).serial,
        hasUsb: !!(navigator as { usb?: unknown }).usb,
        secure: !!(
            typeof isSecureContext !== "undefined" && isSecureContext
        ),
    };
}

/** The chrome:// flags users may need to flip, per missing API. chrome://
 * pages can't be linked from the web — render as copyable text. */
export const API_FLAG_HINTS: Record<string, string> = {
    hasSerial: "chrome://flags/#enable-experimental-web-platform-features",
    hasBle: "chrome://flags/#enable-web-bluetooth",
    hasUsb: "chrome://flags/#enable-experimental-web-platform-features",
};

export type RadioKind = "ble" | "classic" | "usb" | "wifi";

/** Connecting-screen hint when a connect failure traces back to missing
 * browser APIs rather than the device/module. */
export interface ApiHint {
    /** isolated: crossOriginIsolated missing (bridge dead).
     *  insecure: not a secure context (APIs absent by definition).
     *  apis: secure context but radios missing/disabled. */
    reason: "isolated" | "insecure" | "apis";
    /** Radios the target needs that are unavailable. */
    radios: RadioKind[];
}
