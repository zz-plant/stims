import { expect, test } from 'bun:test';
import { blendPresetsArithmetic } from 'milkdrop-toolchain/src/preset-arithmetic.ts';
import {
  PRESET_A,
  PRESET_B,
} from '../../packages/milkdrop-toolchain/tests/preset-arithmetic-fixtures.ts';
import { createMilkdropSignalTracker } from '../../src/js/milkdrop/runtime-signals.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

test('remaps overlapping q1-q8 registers without semantic corruption in the VM', () => {
  const result = blendPresetsArithmetic({
    base: {
      id: 'geiss-tunnel',
      title: 'Tunnel Base',
      author: 'Geiss',
      source: PRESET_A,
    },
    style: {
      id: 'rovastar-bio',
      title: 'Bioluminescent Style',
      author: 'Rovastar',
      source: PRESET_B,
    },
  });

  for (const reg of ['q1', 'q2', 'q3', 'q4']) {
    const target = result.remapping.mapping[reg];
    expect(target).toBeDefined();
    expect(target).not.toBe(reg);
    expect(target).not.toBe('q10');
  }

  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  expect(errors).toEqual([]);

  const vm = createMilkdropVM(result.compiled, undefined, {
    frameDeadlineMs: Number.POSITIVE_INFINITY,
  });
  const tracker = createMilkdropSignalTracker();
  const signals = tracker.update({
    time: 0.016,
    deltaMs: 16.67,
    analyser: null,
    frequencyData: new Uint8Array(64),
    waveformData: new Uint8Array(64),
  });
  const frame = vm.step(signals);

  expect(frame.variables.zoom).toBeCloseTo(1.06, 4);
  expect(frame.variables.rot).toBeCloseTo(0.08, 4);
  expect(frame.variables.q10).toBeCloseTo(7, 4);
  expect(frame.variables.wave_r).toBeCloseTo(0.35, 4);
  expect(frame.variables.wave_g).toBeCloseTo(0.7, 4);
});
