/**
 * The single owner of the stage's CSS brightness filter.
 *
 * Three things want to dim the stage, for unrelated reasons: the WCAG flash
 * governor clamps it reactively when content strobes, the visitor sets a
 * comfort ceiling they expect to hold, and the live stage utilities can cut
 * the picture to black entirely (the D blackout). All three used to be
 * expressible only as `stage.style.filter = 'brightness(...)'`, which is one
 * slot — and the governor writes it on a rAF loop, so anything else written
 * the same way would be overwritten within a frame and appear to do nothing.
 *
 * So the property has an owner. Callers set their own channel; this composes
 * them and writes once. Multiplying is the right composition for the
 * meanings involved: the governor's clamp is "at most this much of what you
 * asked for", the ceiling is what was asked for, and the blackout is zero —
 * no other channel can talk the stage back up while it is engaged.
 */

export type StageLuminanceChannel =
  | 'governor'
  | 'ceiling'
  | 'presentation'
  | 'sensory';

/**
 * The flash-safe calm view: a fixed contrast/brightness transform that maps
 * every RGB input into a luminance band narrower than the WCAG 0.1 flash
 * delta (0.285–0.355 for contrast 0.05 + brightness 1.2), so a strobe cannot
 * flash while the picture stays readable instead of going near-black.
 */
export const FLASH_CALM_CONTRAST = 0.05;
export const FLASH_CALM_BRIGHTNESS = 1.2;
/** Governor scales below this switch from dimming to the calm view. */
export const FLASH_CALM_ENTER_SCALE = 0.25;
/** Hysteresis: the calm view releases only once the solve is back above this. */
export const FLASH_CALM_EXIT_SCALE = 0.35;

type Channels = {
  governor: number;
  ceiling: number;
  presentation: number;
  sensory: number;
  calm: boolean;
};

const channelsByStage = new WeakMap<HTMLElement, Channels>();

/**
 * Whether the flash governor is dimming any stage right now. Published so the
 * stage can say so: a picture that darkens with no explanation reads as a
 * rendering fault, and the protection is only trusted if it is visible.
 */
let governorDimming = false;
let flashCalmView = false;
const dimmingListeners = new Set<() => void>();

export function isFlashGovernorDimming(): boolean {
  return governorDimming;
}

/** Whether the stage is showing the flash-safe contrast-compressed view. */
export function isFlashCalmView(): boolean {
  return flashCalmView;
}

export function subscribeToFlashGovernorDimming(listener: () => void) {
  dimmingListeners.add(listener);
  return () => {
    dimmingListeners.delete(listener);
  };
}

function channelsFor(stage: HTMLElement): Channels {
  let channels = channelsByStage.get(stage);
  if (!channels) {
    channels = {
      governor: 1,
      ceiling: 1,
      presentation: 1,
      sensory: 1,
      calm: false,
    };
    channelsByStage.set(stage, channels);
  }
  return channels;
}

/** Whether this stage is currently in the flash-safe calm view. */
export function isStageFlashCalm(stage: HTMLElement): boolean {
  return channelsByStage.get(stage)?.calm === true;
}

/**
 * The composed scale currently applied to a stage.
 *
 * Reads without creating: a stage nobody has written to has no filter, and
 * an accessor that registered one would populate this map for every element
 * it is merely asked about. The flash governor calls this per frame to learn
 * what the viewer is actually looking at, so it must stay a pure read.
 *
 * `only` composes a subset instead: a recording carries the governor and the
 * blackout but not the ceiling (see stage-presentation.ts).
 */
export function stageLuminanceScale(
  stage: HTMLElement,
  only?: readonly StageLuminanceChannel[],
): number {
  const channels = channelsByStage.get(stage);
  if (!channels) return 1;
  if (!only) {
    return (
      channels.governor *
      channels.ceiling *
      channels.presentation *
      channels.sensory
    );
  }
  let scale = 1;
  for (const channel of only) scale *= channels[channel];
  return scale;
}

function publishDimming(next: boolean) {
  if (next !== governorDimming) {
    governorDimming = next;
    for (const listener of dimmingListeners) listener();
  }
}

function applyStageFilter(stage: HTMLElement, channels: Channels) {
  if (channels.calm) {
    const brightness =
      FLASH_CALM_BRIGHTNESS *
      channels.ceiling *
      channels.presentation *
      channels.sensory;
    stage.style.filter = `contrast(${FLASH_CALM_CONTRAST}) brightness(${brightness.toFixed(3)})`;
    return;
  }
  const composed =
    channels.governor *
    channels.ceiling *
    channels.presentation *
    channels.sensory;
  // Clearing rather than writing brightness(1) keeps the stage off the
  // filter path entirely in the overwhelmingly common case where neither
  // channel is engaged — a filter, even an identity one, forces a
  // compositing layer the renderer does not otherwise need.
  stage.style.filter =
    composed >= 0.999 ? '' : `brightness(${composed.toFixed(3)})`;
}

export function setStageFlashCalm(stage: HTMLElement, active: boolean): void {
  const channels = channelsFor(stage);
  if (channels.calm === active) return;
  channels.calm = active;
  flashCalmView = active;
  publishDimming(active || channels.governor < 0.999);
  applyStageFilter(stage, channels);
}

export function setStageLuminanceChannel(
  stage: HTMLElement,
  channel: StageLuminanceChannel,
  scale: number,
): void {
  const channels = channelsFor(stage);
  const next = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 1;
  if (channels[channel] === next) return;
  channels[channel] = next;
  if (channel === 'governor') {
    publishDimming(next < 0.999 || channels.calm);
  }
  applyStageFilter(stage, channels);
}

/** Test seam: forget a stage's channels between cases. */
export function resetStageLuminance(stage: HTMLElement): void {
  channelsByStage.delete(stage);
  stage.style.filter = '';
  if (governorDimming || flashCalmView) {
    governorDimming = false;
    flashCalmView = false;
    for (const listener of dimmingListeners) listener();
  }
}
