/**
 * The verdicts behind `lab:preset-test`: from small copies of a preset's
 * frames, with music and in silence, decide whether it draws a picture and
 * whether the music changes that picture.
 *
 * Kept apart from the browser harness (test-every-preset.ts) so the rules
 * run in unit tests against frames whose answer is known.
 */

/** Size of the reduced frames, the size frame-stats.ts judges previews at. */
export const GRID_COLS = 96;
export const GRID_ROWS = 54;
const CELLS = GRID_COLS * GRID_ROWS;

/** RGB bytes, GRID_COLS x GRID_ROWS, row by row. */
export type GridFrame = Uint8Array;

/** A cell has visibly changed when a channel moves this far, of 255. */
const VISIBLE_STEP = 12;
/** A picture is up when at least this share of the sampled frames has one. */
export const DRAWS_MIN_SHARE = 0.5;
/** Share of the picture the music must change to count as a slight reaction. */
export const SLIGHT_MIN_AREA = 0.02;
/** And as a clear one. Side by side, less than this is easy to miss. */
export const CLEAR_MIN_AREA = 0.1;

export type FrameLook = 'picture' | 'black' | 'flat';

/** The rule preview captures are judged by (badFrameReason, frame-stats.ts). */
export function lookOf(frame: GridFrame): FrameLook {
  let sum = 0;
  let sumSq = 0;
  let max = 0;
  for (let i = 0; i < frame.length; i += 3) {
    const luma = lumaAt(frame, i);
    sum += luma;
    sumSq += luma * luma;
    if (luma > max) max = luma;
  }
  const mean = sum / CELLS;
  if (max < 32 || mean < 0.4) return 'black';
  if (Math.sqrt(Math.max(0, sumSq / CELLS - mean * mean)) < 2.5) return 'flat';
  return 'picture';
}

function lumaAt(frame: GridFrame, i: number): number {
  return (
    0.299 * (frame[i] ?? 0) +
    0.587 * (frame[i + 1] ?? 0) +
    0.114 * (frame[i + 2] ?? 0)
  );
}

/** Share of cells that differ visibly between two frames, 0 to 1. */
export function changedArea(a: GridFrame, b: GridFrame): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) >= VISIBLE_STEP ||
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) >= VISIBLE_STEP ||
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) >= VISIBLE_STEP
    ) {
      changed += 1;
    }
  }
  return changed / CELLS;
}

/** Mean absolute channel difference between two frames, 0 to 255. */
export function meanChange(a: GridFrame, b: GridFrame): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return sum / Math.max(1, a.length);
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

export interface PresetTestInput {
  /** Frames with music playing, and the same moments in silence. */
  music: readonly GridFrame[];
  silence: readonly GridFrame[];
}

export interface PresetTestResult {
  /** Share of the music frames with a picture up, 0 to 1. */
  drawnShare: number;
  drawnShareSilent: number;
  /** What the music frames without a picture mostly were. */
  blank: 'black' | 'flat' | null;
  /** Mean share of the picture that the music visibly changes, 0 to 1. */
  soundArea: number;
  /** Mean change the music makes to a channel, 0 to 255. */
  soundChange: number;
  /** Mean change from one frame to the next with music, 0 to 255. */
  motion: number;
  draws: boolean;
  /** How much of a reaction there is; null with no picture to judge. */
  music: 'clear' | 'slight' | 'none' | null;
}

/**
 * Both passes run the same clock from the same start, so any difference
 * between them was caused by the sound.
 */
export function judgePreset(input: PresetTestInput): PresetTestResult {
  const { music, silence } = input;
  if (music.length === 0 || music.length !== silence.length) {
    throw new Error('Both passes need the same frames, at least one.');
  }
  const looks = music.map(lookOf);
  const share = (all: FrameLook[], look: FrameLook) =>
    all.filter((l) => l === look).length / all.length;
  const drawnShare = share(looks, 'picture');
  const black = share(looks, 'black');
  const flat = share(looks, 'flat');
  const soundArea = mean(
    music.map((frame, i) => changedArea(frame, silence[i] as GridFrame)),
  );
  const draws = drawnShare >= DRAWS_MIN_SHARE;
  return {
    drawnShare,
    drawnShareSilent: share(silence.map(lookOf), 'picture'),
    blank: drawnShare === 1 ? null : black >= flat ? 'black' : 'flat',
    soundArea,
    soundChange: mean(
      music.map((frame, i) => meanChange(frame, silence[i] as GridFrame)),
    ),
    motion: mean(
      music
        .slice(1)
        .map((frame, i) => meanChange(music[i] as GridFrame, frame)),
    ),
    draws,
    music: !draws
      ? null
      : soundArea >= CLEAR_MIN_AREA
        ? 'clear'
        : soundArea >= SLIGHT_MIN_AREA
          ? 'slight'
          : 'none',
  };
}
