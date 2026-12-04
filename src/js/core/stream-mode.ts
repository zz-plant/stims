/**
 * Stream mode — `?stream=1`: the picture for an OBS browser source.
 *
 * A streamer wants Stims behind or over their camera with nothing of the app
 * in the frame, running for hours without anyone touching it, and showing
 * nothing that flashes at the people watching. A room display (`?room=1`,
 * core/room-mode.ts) already does the first two: no controls, title cards
 * or cursor, a keyboard that changes nothing, autoplay with slow blends,
 * drawing that continues while the window is unfocused, and Reduce flashing
 * on. A stream link is a room link plus one rule:
 *
 *  - Only presets the flash audit measured at 'none' or 'low' are shown
 *    (sensory-profile `isSafeForStream`). Autoplay draws from that set, and
 *    a `?preset=`, a remembered preset or an embed command that names any
 *    other preset is replaced with one from it.
 *
 * Reduce flashing stays on underneath (it is a room behaviour), so the
 * runtime flash governor still damps anything the offline audit missed.
 * Nothing is saved, as with a room link.
 *
 * What it does not do: the canvas is opaque, because a MilkDrop frame paints
 * every pixel. Over a camera, use the browser source's Screen blend mode,
 * which drops the black (docs/OBS.md).
 */
import { parseURLParams } from './url-params.ts';

let cached: boolean | null = null;

/**
 * Read once per page load and cached: the selection guard and autoplay ask,
 * and the answer cannot change without a navigation.
 */
export function isStreamModeRequested(): boolean {
  if (cached !== null) return cached;
  if (typeof window === 'undefined') {
    // Headless tools have no URL and never cache, so a test that later
    // stubs a window still sees its own location.
    return false;
  }
  try {
    cached = parseURLParams().stream;
  } catch {
    cached = false;
  }
  return cached;
}

/** Test seam: forget the cached URL read. */
export function resetStreamModeForTests() {
  cached = null;
}
