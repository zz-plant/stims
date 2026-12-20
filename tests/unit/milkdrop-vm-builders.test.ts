import { describe, expect, test } from 'bun:test';
import {
  buildBorders,
  shapeVisualFromLocals,
} from '../../src/js/milkdrop/vm/shape-border-builder.ts';
import { getCustomWaveSampleLimit } from '../../src/js/milkdrop/vm/wave-builder.ts';
import { makeSignals as makeVmSignals } from '../fixtures/milkdrop-vm-fixtures.ts';

function makeSignals(aspect = 1) {
  return makeVmSignals({
    time: 1,
    frame: 10,
    aspect,
  });
}

describe('milkdrop vm shape, border, and wave builders', () => {
  test('shapeVisualFromLocals preserves screen-covering radii and clamps degenerate geometry', () => {
    const huge = shapeVisualFromLocals(
      'shape_1',
      { rad: 3.97, sides: 4, x: 0.5, y: 0.5, a: 0.8, a2: 0 },
      makeSignals(1),
    );
    // Preserves MilkDrop screen-covering radii (no artificial 0.9 ceiling).
    expect(huge.radius).toBeCloseTo(3.97, 5);
    expect(huge.sides).toBe(4);
    // Always emits secondaryColor even when a2=0 so center-to-rim fade works.
    expect(huge.secondaryColor).toEqual({ r: 0, g: 0, b: 0, a: 0 });

    const tiny = shapeVisualFromLocals(
      'shape_2',
      { rad: 0, sides: 1, tex_zoom: 0, additive: 0.6, thickoutline: 1 },
      makeSignals(1),
    );
    expect(tiny.radius).toBe(0.002);
    expect(tiny.sides).toBe(3);
    expect(tiny.textureZoom).toBe(0.0001);
    expect(tiny.additive).toBe(true);
    expect(tiny.thickOutline).toBe(true);
  });

  test('buildBorders suppresses undeclared transparent borders and keeps declared or visible ones', () => {
    const undeclaredTransparent = buildBorders(
      { ob_size: 0.01, ob_a: 0, ib_size: 0.01, ib_a: 0 },
      new Set(),
    );
    expect(undeclaredTransparent).toHaveLength(0);

    const declaredTransparent = buildBorders(
      { ob_size: 0.02, ob_a: 0, ib_size: 0.01, ib_a: 0 },
      new Set(['outer']),
    );
    expect(declaredTransparent).toHaveLength(1);
    expect(declaredTransparent[0]?.key).toBe('outer');

    const clamped = buildBorders(
      {
        ob_size: 0.9,
        ob_a: 2.0,
        ob_border: 1,
        ib_size: 0.05,
        ib_a: 0.5,
      },
      new Set(),
    );
    expect(clamped).toHaveLength(2);
    expect(clamped[0]?.size).toBe(0.3);
    expect(clamped[0]?.alpha).toBe(1);
    expect(clamped[0]?.styled).toBe(true);
    expect(clamped[1]?.key).toBe('inner');
    expect(clamped[1]?.size).toBe(0.05);
  });

  test('getCustomWaveSampleLimit scales monotonically with detailScale', () => {
    const low = getCustomWaveSampleLimit(0.5);
    const standard = getCustomWaveSampleLimit(1.0);
    const high = getCustomWaveSampleLimit(1.5);

    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThanOrEqual(standard);
    expect(standard).toBeLessThanOrEqual(high);
  });
});
