/**
 * The main wave draws from MilkDrop's two smoothed 512-point buffers. The
 * expected values below come from MilkDrop's own steps, as Butterchurn's
 * basicWaveform writes them, so they don't share code with what they check.
 */

import { describe, expect, test } from 'bun:test';
import type { MilkdropRuntimeSignals } from '../../src/js/milkdrop/types';
import { defaultSignalEnv } from '../../src/js/milkdrop/vm/frame-generation';
import { readMainWaveSamples } from '../../src/js/milkdrop/vm/main-wave-samples';

const SIZE = 1024;
const SMOOTHING = 0.6;

function bytes(seed: number) {
  return Uint8Array.from(
    { length: SIZE },
    (_, i) =>
      128 + Math.round(70 * Math.sin(i * 0.05 * seed) + 40 * Math.sin(i * 1.9)),
  );
}

/** AudioProcessor.updateAudio, then processWaveform, both divided by 128. */
function milkdropBuffer(data: Uint8Array, smoothing = SMOOTHING) {
  const halved: number[] = [];
  let last = 0;
  for (let i = 0, j = 0; i < SIZE; i += 2, j += 1) {
    const here = (data[i] as number) - 128;
    if (i === 0) last = here;
    halved[j] = 0.5 * (here + last);
    last = (data[i + 1] as number) - 128;
  }
  const out = [halved[0] as number];
  for (let i = 1; i < halved.length; i += 1) {
    out[i] =
      (halved[i] as number) * (1 - smoothing) +
      (out[i - 1] as number) * smoothing;
  }
  return out.map((value) => value / 128);
}

const leftBytes = bytes(1);
const rightBytes = bytes(1.7);
const L = milkdropBuffer(leftBytes);
const R = milkdropBuffer(rightBytes);
const signals: MilkdropRuntimeSignals = {
  ...defaultSignalEnv(),
  waveformDataL: leftBytes,
  waveformDataR: rightBytes,
};
const read = (mode: number) => readMainWaveSamples(signals, mode, SMOOTHING);

describe('readMainWaveSamples', () => {
  test('smooths each channel along its length', () => {
    const wave = read(2);
    for (const i of [0, 1, 7, 200, 511]) {
      expect(wave.primary(i / 511)).toBeCloseTo(R[i] as number, 5);
    }
  });

  test('modes 1, 2, 3 and 5 pair the right channel with the left 32 on', () => {
    for (const i of [0, 90, 255]) {
      expect(read(1).primary(i / 255)).toBeCloseTo(R[i] as number, 5);
      expect(read(1).secondary(i / 255)).toBeCloseTo(L[i + 32] as number, 5);
    }
    for (const mode of [2, 3, 5]) {
      const wave = read(mode);
      for (const i of [0, 90, 500]) {
        expect(wave.secondary(i / 511)).toBeCloseTo(
          L[(i + 32) % 512] as number,
          5,
        );
      }
    }
  });

  test('mode 5 also reads the left channel here and the right 32 on', () => {
    const wave = read(5);
    expect(wave.leftHere(90 / 511)).toBeCloseTo(L[90] as number, 5);
    expect(wave.rightAhead(500 / 511)).toBeCloseTo(R[20] as number, 5);
  });

  test('mode 4 is the left channel, pushed sideways by the right 25 on', () => {
    const wave = read(4);
    expect(wave.primary(90 / 511)).toBeCloseTo(L[90] as number, 5);
    expect(wave.secondary(90 / 511)).toBeCloseTo(R[115] as number, 5);
  });

  test('modes 6 and 7 draw the middle half of the buffer', () => {
    for (const i of [0, 100, 255]) {
      expect(read(6).primary(i / 255)).toBeCloseTo(L[128 + i] as number, 5);
      expect(read(7).primary(i / 255)).toBeCloseTo(L[128 + i] as number, 5);
      expect(read(7).secondary(i / 255)).toBeCloseTo(R[128 + i] as number, 5);
    }
  });

  test('the circle closes where it opens', () => {
    const { primary } = read(0);
    expect(primary(1)).toBeCloseTo(primary(0), 5);
    expect(primary(0.5)).toBeCloseTo(R[127 + 128] as number, 5);
  });

  test('a mono signal feeds both channels', () => {
    const mono = readMainWaveSamples(
      { ...defaultSignalEnv(), waveformData: leftBytes },
      2,
      SMOOTHING,
    );
    expect(mono.primary(0.5)).toBeCloseTo(
      ((L[255] as number) + (L[256] as number)) / 2,
      5,
    );
    expect(mono.secondary(0)).toBeCloseTo(L[32] as number, 5);
  });
});
