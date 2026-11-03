/** Check what device APIs the browser offers — the connect flows and the
 * help panel both read from this. */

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

/** Flag to suggest per radio kind; wifi needs none (nothing to enable). */
export const API_FLAG_HINTS: Partial<Record<RadioKind, string>> = {
    ble: "chrome://flags/#enable-web-bluetooth",
    classic: "chrome://flags/#enable-experimental-web-platform-features",
    usb: "chrome://flags/#enable-experimental-web-platform-features",
};

export type RadioKind = "ble" | "classic" | "usb" | "wifi";

/** Connecting-screen hint when a connect failure traces back to missing
 * browser APIs rather than the device/module. */
export interface ApiHint {
    /** isolated: crossOriginIsolated missing (bridge dead).
     *  insecure: not a secure context (APIs absent by definition).
     *  apis: secure context but radios missing/switched off. */
    reason: "isolated" | "insecure" | "apis";
    /** Radios the target needs that are unavailable. */
    radios: RadioKind[];
    /** True when this hint came from a real failure message. The quick
     * check on other screens can only see whether an API exists, not
     * whether it's been switched off — a failure message knows, and wins
     * when the two disagree. */
    fromFailure: boolean;
}
