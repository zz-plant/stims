import { expect, test } from 'bun:test';
import { computeHueCorner } from '../../src/js/milkdrop/hue-shader.ts';

test("hue_shader is MilkDrop's pale tint, different in each corner", () => {
  const corners = [0, 1, 2, 3].map((corner) => computeHueCorner(corner, 12));
  for (const corner of corners) {
    expect(Math.max(...corner)).toBeCloseTo(1, 10);
    expect(Math.min(...corner)).toBeGreaterThan(0.6);
  }
  expect(new Set(corners.map(String)).size).toBe(4);
  // It drifts: the same corner has another color some seconds on.
  expect(computeHueCorner(0, 20)).not.toEqual(corners[0]);
});
