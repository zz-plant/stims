import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  customWaveSound,
  fillCustomWaveSamples,
} from '../../src/js/milkdrop/vm/custom-wave-samples.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

const tone = (cycles: number, height: number) =>
  Uint8Array.from({ length: 1024 }, (_, index) =>
    Math.round(128 + height * Math.sin((2 * Math.PI * cycles * index) / 1024)),
  );

function samplesOf(
  waveformData: Uint8Array,
  request: Partial<Parameters<typeof fillCustomWaveSamples>[1]> = {},
  channels: { waveformDataL?: Uint8Array; waveformDataR?: Uint8Array } = {},
) {
  const full = {
    span: 512,
    count: 512,
    sep: 0,
    useSpectrum: false,
    scaling: 1,
    waveScale: 1,
    smoothing: 0,
    ...request,
  };
  const value1 = new Float32Array(full.count);
  const value2 = new Float32Array(full.count);
  fillCustomWaveSamples(
    customWaveSound(makeSignals({ waveformData, ...channels }))(
      full.useSpectrum,
    ),
    full,
    value1,
    value2,
  );
  return { value1, value2 };
}

const largest = (values: Float32Array) =>
  values.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);

// The factors are MilkDrop's: 0.004 on a waveform around zero, 0.15 on the
// magnitudes of its transform, each times the wave's scaling and wave_scale.
describe('what a custom wave reads as value1 and value2', () => {
  test('a full-height waveform swings half a screen, times both scales', () => {
    const wave = tone(4, 127);
    expect(largest(samplesOf(wave).value1)).toBeCloseTo(0.508, 2);
    expect(
      largest(samplesOf(wave, { scaling: 0.5, waveScale: 3 }).value1),
    ).toBeCloseTo(0.762, 2);
  });

  test('a tone peaks at its own place in the spectrum', () => {
    const { value1 } = samplesOf(tone(100, 64), { useSpectrum: true });
    const peak = value1.indexOf(largest(value1));
    expect(peak).toBe(100);
    // Half the samples times the height, lifted by -0.02 ln(1 - 100/512).
    expect(value1[100]).toBeCloseTo(512 * 64 * 0.02 * 0.2171 * 0.15, 0);
    expect(value1[300]).toBeLessThan((value1[100] as number) / 100);
  });

  test('left and right go to value1 and value2', () => {
    const { value1, value2 } = samplesOf(
      tone(4, 100),
      {},
      { waveformDataL: tone(4, 100), waveformDataR: tone(4, 10) },
    );
    expect(largest(value1)).toBeCloseTo(0.4, 2);
    expect(largest(value2)).toBeCloseTo(0.04, 2);
  });

  test('smoothing flattens a fast waveform and spares a slow one', () => {
    const fast = tone(128, 100);
    const slow = tone(1, 100);
    const smoothing = 0.8;
    expect(largest(samplesOf(fast, { smoothing }).value1)).toBeLessThan(0.05);
    expect(largest(samplesOf(slow, { smoothing }).value1)).toBeGreaterThan(0.3);
  });

  test('silence reads as nothing', () => {
    const silence = new Uint8Array(1024).fill(128);
    expect(largest(samplesOf(silence).value1)).toBe(0);
    expect(largest(samplesOf(silence, { useSpectrum: true }).value1)).toBe(0);
  });
});

test('a wave with no code of its own plots left against right from the middle', () => {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(
      'wavecode_0_enabled=1\nwavecode_0_samples=512\nwavecode_0_smoothing=0',
      { id: 'plain-wave' },
    ),
  );
  const left = new Uint8Array(1024).fill(178);
  const right = new Uint8Array(1024).fill(103);
  const positions = vm.step(
    makeSignals({
      waveformData: left,
      waveformDataL: left,
      waveformDataR: right,
      aspect: 1,
    }),
  ).customWaves[0]?.positions;
  expect(positions?.[0]).toBeCloseTo(50 * 0.004 * 2, 6);
  expect(positions?.[1]).toBeCloseTo(-25 * 0.004 * 2, 6);
});
