/**
 * The flash-safe calm view: a fixed contrast-compressed presentation for
 * content whose governor solve would otherwise dim the stage to near-black.
 *
 * CSS `contrast(k)` with k < 1 pulls every sRGB channel toward 0.5 and
 * `brightness(b)` positions the resulting band. At contrast 0.05 and
 * brightness 1.2 every RGB input lands between relative luminance 0.285 and
 * 0.355 — a maximum swing of 0.070, below the 0.1 WCAG general-flash delta —
 * and every channel sits at 0.57–0.63 sRGB, so `R-G-B` can never be positive
 * and a saturated red flash is impossible. The picture stays readable
 * (mean luminance ~0.32) instead of fading to black.
 *
 * These are the constants the Stims stage switches to below
 * {@link FLASH_CALM_ENTER_SCALE} and releases at {@link FLASH_CALM_EXIT_SCALE}.
 */

export const FLASH_CALM_CONTRAST = 0.05;
export const FLASH_CALM_BRIGHTNESS = 1.2;
/** Governor brightness scale below which the calm view replaces dimming. */
export const FLASH_CALM_ENTER_SCALE = 0.25;
/** Hysteresis: the calm view releases only once the solve is back above this. */
export const FLASH_CALM_EXIT_SCALE = 0.35;

/**
 * The CSS `filter` value for the calm view, composed with an optional
 * brightness multiplier (0–1) from the caller's own presentation channels.
 * A blackout (0) still cuts the stage to black.
 */
export function flashCalmFilter(luminance = 1): string {
  const multiplier = Number.isFinite(luminance)
    ? Math.min(1, Math.max(0, luminance))
    : 1;
  return `contrast(${FLASH_CALM_CONTRAST}) brightness(${(FLASH_CALM_BRIGHTNESS * multiplier).toFixed(3)})`;
}
