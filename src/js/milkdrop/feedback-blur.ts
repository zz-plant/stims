/**
 * MilkDrop's blur textures, as numbers both backends share.
 *
 * `GetBlur1`, `GetBlur2` and `GetBlur3` read one picture blurred three times,
 * each level starting from the one before. MilkDrop blurs the warped previous
 * frame before it draws the new waves and shapes, so the comp shader reads
 * this frame's blur and the warp shader reads the last frame's.
 *
 * The kernel, sizes and offsets are MilkDrop 2's, as Butterchurn 2.6.7 carries
 * them (`blurHorizontal.js`, `blurVertical.js`). Eight weights a side are read
 * as pairs or fours, each with one tap between texels where the linear filter
 * mixes them.
 */
const W = [4, 3.8, 3.5, 2.9, 1.9, 1.2, 0.7, 0.3] as const;

export type MilkdropBlurTap = {
  /** Distance either side of the pixel, in texels of the texture being read. */
  offset: number;
  weight: number;
};

const normalize = (taps: MilkdropBlurTap[]): readonly MilkdropBlurTap[] => {
  const sum = 2 * taps.reduce((total, tap) => total + tap.weight, 0);
  return taps.map(({ offset, weight }) => ({ offset, weight: weight / sum }));
};

export const BLUR_HORIZONTAL_TAPS = normalize(
  [0, 2, 4, 6].map((first) => {
    const weight = W[first] + W[first + 1];
    return { offset: first + (2 * W[first + 1]) / weight, weight };
  }),
);

export const BLUR_VERTICAL_TAPS = normalize(
  [0, 4].map((first) => {
    const weight = W[first] + W[first + 1] + W[first + 2] + W[first + 3];
    return {
      offset: first / 2 + (2 * (W[first + 2] + W[first + 3])) / weight,
      weight,
    };
  }),
);

/** Size of each level's two targets, as a share of the frame. */
export const BLUR_LEVEL_SIZES = [
  { horizontal: 0.5, vertical: 0.25 },
  { horizontal: 0.125, vertical: 0.125 },
  { horizontal: 0.0625, vertical: 0.0625 },
] as const;

/** MilkDrop never makes a blur target smaller than this. */
const BLUR_MIN_SIZE = 16;

export const blurTargetSize = (frameSize: number, share: number) =>
  Math.max(BLUR_MIN_SIZE, Math.round(frameSize * share));

export type MilkdropBlurRange = { scale: number; bias: number };

/**
 * How each level is stored. A shader reads a level as `stored * scale + bias`,
 * so the blur stores `(color - bias) / scale`, stretched over the preset's own
 * range and clamped to 0..1. Levels 2 and 3 start from a level that is already
 * stretched, so theirs is relative to it.
 */
export function resolveBlurStoreRange(
  ranges: readonly MilkdropBlurRange[],
  level: number,
): MilkdropBlurRange {
  const own = ranges[level];
  const source = level > 0 ? ranges[level - 1] : { scale: 1, bias: 0 };
  return {
    scale: source.scale / own.scale,
    bias: (source.bias - own.bias) / own.scale,
  };
}

/** MilkDrop's `b1ed`: how far the first level darkens toward the edges. */
export const BLUR_EDGE_DARKEN_DEFAULT = 0.25;

/** Share of the frame's short distance to an edge over which it fades. */
export const BLUR_EDGE_DARKEN_SLOPE = 5;

export function resolveBlurEdgeDarken(
  variables: Readonly<Record<string, number>> | undefined,
): number {
  const value = variables?.blur1_edge_darken;
  return value !== undefined && Number.isFinite(value)
    ? value
    : BLUR_EDGE_DARKEN_DEFAULT;
}
