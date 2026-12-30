/**
 * Which presets autoplay and shuffle skip on a weak device.
 *
 * Every preset in Browse was timed at the lowest quality step the adaptive
 * controller goes down to. `src/data/preset-frame-cost.json` holds the
 * readings and the limits, and `bun run lab:cost-ingest` works out the list
 * this module reads, `src/data/weak-device-skips.json`. Only the list ships:
 * the readings are a few thousand numbers a visitor has no use for.
 *
 * Only the `low` device tier skips, and only in autoplay and shuffle. Browse
 * lists every preset, and one that somebody picks plays. A preset nobody has
 * timed is not on the list, so it stays in the pool.
 */
import skippedPresetIds from '../../data/weak-device-skips.json' with {
  type: 'json',
};
import { type DeviceTier, getDeviceTier } from './device-profile.ts';

const committedSkips: readonly string[] = skippedPresetIds;

let activeSkips = committedSkips;

/** Test seam: installs a list the gate reads instead of the committed one. */
export function installWeakDeviceSkipsForTests(ids: readonly string[]): void {
  activeSkips = ids;
}

/** Test seam: returns to the committed list. */
export function resetWeakDeviceSkips(): void {
  activeSkips = committedSkips;
}

/**
 * Whether autoplay and shuffle should skip this preset on the given device
 * tier.
 *
 * Shuffle and autoplay call this once per catalog entry, and reading the tier
 * re-reads the user agent, hardware and stored WebGPU tier. So the list is
 * checked first, and the tier read only for a preset on it: before that, a tap
 * on next spent ~35 ms of a 4x-throttled phone's main thread reading the tier
 * ~5,000 times.
 */
export function shouldSkipPresetForDeviceTier(
  presetId: string,
  tier?: DeviceTier,
): boolean {
  return activeSkips.includes(presetId) && (tier ?? getDeviceTier()) === 'low';
}
