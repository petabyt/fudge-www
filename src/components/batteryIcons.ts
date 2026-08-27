/** Android-style battery level icons (Material Symbols, sharp).
 * Statically imported: the dashboard always needs them once it renders,
 * so lazy chunking would only add flash-for-content. */

import batt0 from "@material-symbols/svg-400/sharp/battery_android_0.svg?raw";
import batt1 from "@material-symbols/svg-400/sharp/battery_android_1.svg?raw";
import batt2 from "@material-symbols/svg-400/sharp/battery_android_2.svg?raw";
import batt3 from "@material-symbols/svg-400/sharp/battery_android_3.svg?raw";
import batt4 from "@material-symbols/svg-400/sharp/battery_android_4.svg?raw";
import batt5 from "@material-symbols/svg-400/sharp/battery_android_5.svg?raw";
import batt6 from "@material-symbols/svg-400/sharp/battery_android_6.svg?raw";
import battFull from "@material-symbols/svg-400/sharp/battery_android_frame_full.svg?raw";

const LEVELS = [batt0, batt1, batt2, batt3, batt4, batt5, batt6];

/** Pick battery_android_N for the charge level; frame_full at 100%. */
export function batteryAndroidIcon(pct: number): string {
    if (pct >= 100) return battFull;
    const clamped = Math.max(0, Math.min(100, pct));
    // 7 discrete levels over 0..99; -eps keeps exact boundaries from
    // rounding up through float noise.
    const level = Math.ceil((clamped / 100) * 6 - 1e-9);
    return LEVELS[Math.max(0, Math.min(6, level))];
}
