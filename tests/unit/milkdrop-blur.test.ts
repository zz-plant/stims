import { expect, test } from 'bun:test';
import {
  BLUR_EDGE_DARKEN_DEFAULT,
  BLUR_HORIZONTAL_TAPS,
  BLUR_VERTICAL_TAPS,
  resolveBlurEdgeDarken,
  resolveBlurStoreRange,
} from '../../src/js/milkdrop/feedback-blur.ts';

test('the blur kernels keep a flat picture as bright as it was', () => {
  for (const taps of [BLUR_HORIZONTAL_TAPS, BLUR_VERTICAL_TAPS]) {
    const oneSide = taps.reduce((sum, { weight }) => sum + weight, 0);
    expect(oneSide).toBeCloseTo(0.5, 10);
  }
});

test('the taps sit where MilkDrop reads them', () => {
  // d1 to d4 and d1V, d2V in Butterchurn's blur shaders.
  expect(BLUR_HORIZONTAL_TAPS.map(({ offset }) => offset)).toEqual([
    (2 * 3.8) / 7.8,
    2 + (2 * 2.9) / 6.4,
    4 + (2 * 1.2) / (1.9 + 1.2),
    6 + (2 * 0.3) / 1,
  ]);
  expect(BLUR_VERTICAL_TAPS[0].offset).toBeCloseTo((2 * 6.4) / 14.2, 10);
  expect(BLUR_VERTICAL_TAPS[1].offset).toBeCloseTo(2 + 2 / 4.1, 10);
});

test("each level is stored so that the shader's range gives the color back", () => {
  const ranges = [
    { scale: 0.8, bias: 0.1 },
    { scale: 0.5, bias: 0.2 },
    { scale: 0.2, bias: 0.3 },
  ];
  const color = 0.37;
  let stored = color;
  ranges.forEach((range, level) => {
    const store = resolveBlurStoreRange(ranges, level);
    stored = stored * store.scale + store.bias;
    expect(stored * range.scale + range.bias).toBeCloseTo(color, 10);
  });
});

test('edges darken by a quarter unless the preset says otherwise', () => {
  expect(resolveBlurEdgeDarken(undefined)).toBe(BLUR_EDGE_DARKEN_DEFAULT);
  expect(resolveBlurEdgeDarken({ blur1_edge_darken: Number.NaN })).toBe(0.25);
  expect(resolveBlurEdgeDarken({ blur1_edge_darken: 0 })).toBe(0);
});
