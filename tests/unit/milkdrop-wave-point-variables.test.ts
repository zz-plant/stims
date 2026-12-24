import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

/** The red of a wave's last point, after each of `frames` frames. */
function lastRedOf(lines: string[], frames: number) {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(
      [
        'wavecode_0_enabled=1',
        'wavecode_0_samples=10',
        'wavecode_0_r=0',
        ...lines,
      ].join('\n'),
      { id: 'point-variables' },
    ),
  );
  return Array.from({ length: frames }, () => {
    const colors = vm.step(makeSignals()).customWaves[0]?.colors;
    return Math.round((colors?.at(-4) ?? Number.NaN) * 1000) / 1000;
  });
}

test('a variable the points count up keeps counting in the next frame', () => {
  expect(
    lastRedOf(
      [
        'wave_0_init1=spark = 0;',
        'wave_0_per_point1=spark = spark + 0.01;',
        'wave_0_per_point2=r = spark;',
      ],
      3,
    ),
  ).toEqual([0.1, 0.2, 0.3]);
});

test('t registers and fields still start over every frame', () => {
  expect(
    lastRedOf(
      ['wave_0_per_point1=t1 = t1 + 0.01;', 'wave_0_per_point2=r = t1;'],
      3,
    ),
  ).toEqual([0.1, 0.1, 0.1]);
});

test('per-frame code still has the last word on a variable it sets', () => {
  expect(
    lastRedOf(
      [
        'wave_0_per_frame1=spark = 0.2;',
        'wave_0_per_point1=spark = spark + 0.01;',
        'wave_0_per_point2=r = spark;',
      ],
      2,
    ),
  ).toEqual([0.3, 0.3]);
});
