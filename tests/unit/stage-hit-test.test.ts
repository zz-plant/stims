import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  hitTestStage,
  layoutFromFrameState,
  type StageLayout,
} from '../../src/js/milkdrop/stage-hit-test.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

// A 200 x 100 canvas: a horizontal wave a quarter of the way down, and the
// warp centre at the right-hand third.
const LAYOUT: StageLayout = {
  waves: [
    {
      slot: 2,
      points: Float32Array.from([0.1, 0.25, 0.9, 0.25]),
      dots: false,
    },
  ],
  centre: { u: 0.7, v: 0.6 },
};

describe('hitTestStage', () => {
  test('a click on the line lands on the wave, a click beside it misses', () => {
    expect(hitTestStage(LAYOUT, 100, 25, 200, 100)).toMatchObject({
      kind: 'wave',
      slot: 2,
    });
    // 10 px below the line is within reach; 20 px is not.
    expect(hitTestStage(LAYOUT, 100, 35, 200, 100)?.kind).toBe('wave');
    expect(hitTestStage(LAYOUT, 100, 45, 200, 100)).toBeNull();
    // Past the wave's end, measured to the end point.
    expect(hitTestStage(LAYOUT, 199, 25, 200, 100)).toBeNull();
  });

  test('a click near the warp centre lands on it', () => {
    expect(hitTestStage(LAYOUT, 140, 60, 200, 100)).toMatchObject({
      kind: 'centre',
      distance: 0,
    });
    expect(hitTestStage(LAYOUT, 155, 60, 200, 100)?.kind).toBe('centre');
    expect(hitTestStage(LAYOUT, 165, 60, 200, 100)).toBeNull();
  });

  test('the nearer of a wave and the centre wins', () => {
    const crossing: StageLayout = { ...LAYOUT, centre: { u: 0.5, v: 0.3 } };
    // 5 px from the line, 0 px from the centre.
    expect(hitTestStage(crossing, 100, 30, 200, 100)?.kind).toBe('centre');
    // On the line, 5 px from the centre.
    expect(hitTestStage(crossing, 100, 25, 200, 100)?.kind).toBe('wave');
  });

  test('a dotted wave is hit at its dots, not between them', () => {
    const dots: StageLayout = {
      waves: [{ ...LAYOUT.waves[0], dots: true }],
      centre: { u: -1, v: -1 },
    };
    expect(hitTestStage(dots, 20, 25, 200, 100)?.kind).toBe('wave');
    expect(hitTestStage(dots, 100, 25, 200, 100)).toBeNull();
  });

  test('no layout, no hit', () => {
    expect(hitTestStage(null, 0, 0, 10, 10)).toBeNull();
  });
});

describe('layoutFromFrameState', () => {
  // Wave 1 (the file's second) draws a flat line across at y = 0.75, which
  // is a quarter of the way down: custom-wave y runs up. The warp centre is
  // moved off the middle.
  const SOURCE = [
    '[preset00]',
    'cx=0.2',
    'cy=0.9',
    'wavecode_1_enabled=1',
    'wavecode_1_samples=64',
    'wavecode_1_a=1',
    'wave_1_per_point1=x = 0.1 + 0.8*sample;',
    'wave_1_per_point2=y = 0.75;',
  ].join('\n');

  const frameFor = (aspect: number) => {
    const vm = createMilkdropVM(
      compileMilkdropPresetSource(SOURCE, { id: 'hit-test' }),
    );
    return vm.step(makeSignals({ aspect }));
  };

  for (const aspect of [1, 16 / 9, 9 / 16]) {
    test(`maps the wave and centre to stage space at aspect ${aspect.toFixed(2)}`, () => {
      const layout = layoutFromFrameState(frameFor(aspect));
      expect(layout?.waves).toHaveLength(1);
      const wave = layout?.waves[0];
      expect(wave?.slot).toBe(1);
      const points = wave?.points ?? new Float32Array(0);
      expect(points[0]).toBeCloseTo(0.1, 4);
      expect(points[1]).toBeCloseTo(0.25, 4);
      expect(points[points.length - 2]).toBeCloseTo(0.9, 4);
      expect(points[points.length - 1]).toBeCloseTo(0.25, 4);
      expect(layout?.centre.u).toBeCloseTo(0.2, 6);
      expect(layout?.centre.v).toBeCloseTo(0.9, 6);
    });
  }

  test('leaves out a wave too faint to see, and a GPU-drawn one', () => {
    const frame = frameFor(1);
    const [wave] = frame.customWaves;
    wave.alpha = 0;
    expect(layoutFromFrameState(frame)?.waves).toHaveLength(0);
    wave.alpha = 1;
    wave.proceduralBacked = true;
    expect(layoutFromFrameState(frame)?.waves).toHaveLength(0);
  });

  test('no frame yet, no layout', () => {
    expect(layoutFromFrameState(null)).toBeNull();
  });
});
