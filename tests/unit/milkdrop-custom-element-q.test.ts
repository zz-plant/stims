import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

/**
 * q1..q32 carry values from the preset's equations into its custom waves and
 * shapes. Each of those gets its own copy: MilkDrop loads it from the preset
 * before every run, and what the wave or shape writes stays in it.
 */
function stepFrames(lines: string[], frames = 2) {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(lines.join('\n'), { id: 'element-q' }),
  );
  let frame = vm.step(makeSignals());
  for (let index = 1; index < frames; index += 1) {
    frame = vm.step(makeSignals());
  }
  return frame;
}

const SHAPE = ['shapecode_0_enabled=1', 'shapecode_0_rad=0.1'];
const WAVE = [
  'wavecode_0_enabled=1',
  'wavecode_0_samples=64',
  'wavecode_0_scaling=0',
  'wavecode_0_a=1',
];

describe('q registers in custom waves and shapes', () => {
  test('a shape that zeroes a q in its init still reads the value the preset set', () => {
    const { shapes } = stepFrames([
      ...SHAPE,
      'per_frame_init_1=q1 = 0.4;',
      'shape_0_init1=q1 = 0;',
      'shape_0_per_frame1=rad = q1;',
    ]);
    expect(shapes[0]?.radius).toBeCloseTo(0.4, 6);
  });

  test('zeroing a q in a shape leaves it alone for the preset and other shapes', () => {
    const { shapes } = stepFrames([
      ...SHAPE,
      'shapecode_1_enabled=1',
      'per_frame_init_1=q1 = 0.4;',
      'shape_0_init1=q1 = 0;',
      'shape_0_per_frame1=q1 = 0.05;',
      'shape_0_per_frame2=rad = q1;',
      'shape_1_per_frame1=rad = q1;',
    ]);
    expect(shapes[0]?.radius).toBeCloseTo(0.05, 6);
    expect(shapes[1]?.radius).toBeCloseTo(0.4, 6);
  });

  test('every instance of a shape starts from the value the preset set', () => {
    const { shapes } = stepFrames([
      ...SHAPE,
      'shapecode_0_num_inst=3',
      'per_frame_1=q1 = 0.2;',
      'shape_0_per_frame1=q1 = q1 * 2;',
      'shape_0_per_frame2=rad = q1;',
    ]);
    expect(shapes).toHaveLength(3);
    for (const shape of shapes) expect(shape.radius).toBeCloseTo(0.4, 6);
  });

  test('a wave reads the preset q per frame and its own q per point', () => {
    const { customWaves } = stepFrames([
      ...WAVE,
      'per_frame_init_1=q1 = 0.5;',
      'wave_0_init1=q1 = 0;',
      'wave_0_init2=q2 = 0;',
      'wave_0_per_frame1=q2 = q1 + 0.25;',
      'wave_0_per_point1=x = q2;',
      'wave_0_per_point2=y = 0.5;',
    ]);
    const x = customWaves[0]?.positions[0] ?? Number.NaN;
    const { customWaves: direct } = stepFrames([
      ...WAVE,
      'wave_0_per_point1=x = 0.75;',
      'wave_0_per_point2=y = 0.5;',
    ]);
    expect(x).toBeCloseTo(direct[0]?.positions[0] ?? Number.NaN, 6);
    expect(x).toBeGreaterThan(0.1);
  });
});
