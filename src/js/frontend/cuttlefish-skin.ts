/**
 * The cuttlefish's skin: a small, slowed-down copy of the preset on stage.
 *
 * A cuttlefish's skin plays patterns the way a preset does, and it can calm
 * them down. The mascot on the launch page shows that literally: its body is
 * filled with whatever the stage is drawing, but through a low-pass filter,
 * so the mascot itself can never strobe, whatever the preset does.
 *
 * ## Why it is always slowed down
 *
 * The flash governor (use-flash-safety.ts) dims the stage only while Reduce
 * flashing is on, and only after it has counted flashes. A second copy of a
 * strobing preset beside the headline would be a second flashing area the
 * visitor never asked for. So the skin never relies on the governor: each
 * pixel moves toward the stage's pixel by a first-order low-pass with time
 * constant `timeConstantMs`. A full-field strobe at any rate WCAG 2.3.1
 * counts (more than three flashes a second) comes out of that filter with a
 * swing well under the 10% a flash needs. The filter is checked against the
 * flash-guard analyzer in tests/unit/cuttlefish-skin.test.ts, on white, red,
 * fast, slow, short-duty and long-duty strobes.
 *
 * ## What else it carries from the stage
 *
 * - The stage's brightness: the governor, the visitor's brightness ceiling
 *   and a blackout dim the skin as they dim the stage
 *   (`readLiveStagePresentation`). It is brightest only when the visitor
 *   turns the stage up.
 * - Not the Y white flash: the mascot holds its last frame instead.
 * - Not a frozen stage's unreadable frames: Freeze visuals holds it too.
 *
 * ## Modes
 *
 * - `live`: the default, a dreamy but moving copy.
 * - `calm`: Reduce flashing is on; slower again, and the CSS softens it.
 * - `still`: reduced motion; repainted once a second with a long time
 *   constant, so the colours drift but the pattern does not travel.
 *
 * Painting happens inside the render loops' frame-drawn notification, the
 * one moment the stage canvas can be read (frame-drawn.ts), and only every
 * `paintIntervalMs`: at 8 paints a second the copy is one small GPU blit
 * every few frames.
 */

export type SkinMode = 'live' | 'calm' | 'still';

export type SkinTiming = {
  /** Least time between two paints. */
  paintIntervalMs: number;
  /** The low-pass filter's time constant. */
  timeConstantMs: number;
};

export const SKIN_TIMING: Readonly<Record<SkinMode, SkinTiming>> = {
  live: { paintIntervalMs: 125, timeConstantMs: 2000 },
  calm: { paintIntervalMs: 200, timeConstantMs: 3200 },
  still: { paintIntervalMs: 1000, timeConstantMs: 8000 },
};

/**
 * How far the skin zooms into the stage's centre. At 1 the whole stage is
 * squeezed into a few dozen pixels and its shapes vanish; at 2 they are big
 * enough to make out on the mascot.
 */
export const SKIN_ZOOM = 2;

export function resolveSkinMode({
  reduceFlashing,
  reducedMotion,
}: {
  reduceFlashing: boolean;
  reducedMotion: boolean;
}): SkinMode {
  if (reducedMotion) return 'still';
  return reduceFlashing ? 'calm' : 'live';
}

/**
 * How far one paint moves the skin toward the stage, for a first-order
 * low-pass sampled `elapsedMs` after the last paint. Capped at one interval's
 * worth, so a tab that was hidden for a minute does not jump to the new
 * picture in one paint.
 */
export function skinBlendAlpha(elapsedMs: number, timing: SkinTiming): number {
  const step = Math.min(Math.max(0, elapsedMs), timing.paintIntervalMs * 1.5);
  return 1 - Math.exp(-step / timing.timeConstantMs);
}

type Context2d = Pick<
  CanvasRenderingContext2D,
  'drawImage' | 'fillRect' | 'globalAlpha' | 'fillStyle'
>;

export type SkinPainter = {
  /** Call from a frame-drawn listener; paints when an interval has passed. */
  paint: (nowMs: number) => void;
};

/**
 * Paints the stage's frames into `skin` through the low-pass filter.
 *
 * `sample` is a scratch canvas the stage frame is first copied and dimmed
 * into, at the skin's size; `skin` is the one on screen. Both are opaque
 * (`alpha: false`) and start black, which is what the skin fades in from.
 */
export function createSkinPainter({
  skin,
  sample,
  getStageCanvas,
  readPresentation,
  getMode,
  isHeld,
}: {
  skin: HTMLCanvasElement;
  sample: HTMLCanvasElement;
  getStageCanvas: () => HTMLCanvasElement | null;
  /** The stage's brightness and whether the white flash is up. */
  readPresentation: () => { luminance: number; flash: boolean };
  getMode: () => SkinMode;
  /** Freeze visuals: the stage cannot be read, so the skin holds. */
  isHeld: () => boolean;
}): SkinPainter | null {
  const skinContext = skin.getContext('2d', {
    alpha: false,
  }) as Context2d | null;
  const sampleContext = sample.getContext('2d', {
    alpha: false,
  }) as Context2d | null;
  if (!skinContext || !sampleContext) return null;

  let lastPaintMs: number | null = null;

  const paint = (nowMs: number) => {
    const timing = SKIN_TIMING[getMode()];
    if (lastPaintMs !== null && nowMs - lastPaintMs < timing.paintIntervalMs) {
      return;
    }
    const elapsed =
      lastPaintMs === null ? timing.paintIntervalMs : nowMs - lastPaintMs;
    lastPaintMs = nowMs;

    const source = getStageCanvas();
    if (!source || isHeld()) return;
    const { luminance, flash } = readPresentation();
    // The white flash is the operator's, on the stage; the mascot is not
    // part of that stage and stays as it was.
    if (flash) return;

    const width = Math.max(1, skin.width);
    const height = Math.max(1, skin.height);
    if (sample.width !== width) sample.width = width;
    if (sample.height !== height) sample.height = height;

    // Centre crop to the skin's aspect, as the presented stage copy does.
    const sourceWidth = Math.max(1, source.width);
    const sourceHeight = Math.max(1, source.height);
    const scale =
      Math.max(width / sourceWidth, height / sourceHeight) * SKIN_ZOOM;
    const cropWidth = width / scale;
    const cropHeight = height / scale;
    sampleContext.globalAlpha = 1;
    sampleContext.drawImage(
      source,
      (sourceWidth - cropWidth) / 2,
      (sourceHeight - cropHeight) / 2,
      cropWidth,
      cropHeight,
      0,
      0,
      width,
      height,
    );
    const lit = Math.min(1, Math.max(0, luminance));
    if (lit < 0.999) {
      sampleContext.globalAlpha = 1 - lit;
      sampleContext.fillStyle = '#000000';
      sampleContext.fillRect(0, 0, width, height);
      sampleContext.globalAlpha = 1;
    }

    // The low-pass step: source-over at alpha a is y += a * (x - y).
    skinContext.globalAlpha = skinBlendAlpha(elapsed, timing);
    skinContext.drawImage(sample, 0, 0);
    skinContext.globalAlpha = 1;
  };

  return { paint };
}
