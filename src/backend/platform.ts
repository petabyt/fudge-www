/** Desktop-Linux detection: Chrome's watchAdvertisements resolves but never
 * fires advertisementreceived on BlueZ, and bluetoothd crashes on multi-UUID
 * discovery filters — both quirks key off this. userAgentData.platform is
 * the reliable signal on Chromium; the UA fallback covers browsers without
 * it (Android also contains "Linux" in its UA and must be excluded). */
export function isLinuxPlatform(): boolean {
    return (
        (navigator as any).userAgentData?.platform === "Linux" ||
        (/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent))
    );
}
