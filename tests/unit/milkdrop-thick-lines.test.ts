import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

const firstFrame = (lines: string[]) =>
  createMilkdropVM(
    compileMilkdropPresetSource(lines.join('\n'), { id: 'thick-lines' }),
  ).step(makeSignals());

test('the main wave is two pixels wide when bWaveThick is on, one when it is off', () => {
  expect(firstFrame(['bWaveThick=1']).mainWave.thickness).toBe(2);
  expect(firstFrame(['bWaveThick=0']).mainWave.thickness).toBe(1);
  expect(firstFrame(['fDecay=0.98']).mainWave.thickness).toBe(1);
});

test('a custom wave is two pixels wide when bDrawThick is on, one when it is off', () => {
  const thickness = (field: string) =>
    firstFrame(['wavecode_0_enabled=1', field]).customWaves[0]?.thickness;
  expect(thickness('wavecode_0_bDrawThick=1')).toBe(2);
  expect(thickness('wavecode_0_bDrawThick=0')).toBe(1);
  expect(thickness('wavecode_0_thick=5')).toBe(5);
});
