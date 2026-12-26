import { describe, expect, test } from 'bun:test';
import {
  measureSequence,
  type PerceptualCapture,
  rmsContrast,
  toAnalysisSequence,
} from '../../src/js/core/perceptual-metrics.ts';
import {
  calculateBreathingLFO,
  DEFAULT_BREATHING_LFO_AMPLITUDE,
  translateOverloadCeiling,
} from '../../src/js/core/services/sensory-translation.ts';
import { applyBreathingExpansion } from '../../src/js/milkdrop/runtime/motion-dampener.ts';

const SIZE = 96;
const FPS = 30;
const FRAMES = 60;
const DRIFT_SPEED = 0.1;

function texture(x: number, y: number): number {
  return (
    0.5 +
    0.2 * Math.sin((2 * Math.PI * x) / 37) +
    0.2 * Math.sin((2 * Math.PI * y) / 29 + 0.7) +
    0.05 * Math.sin((2 * Math.PI * (x + y)) / 13)
  );
}

function capture(brightness: number, motionScale: number): PerceptualCapture {
  const deltaMs = 1000 / FPS;
  const frames: Uint8ClampedArray[] = [];
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const t = (frame * deltaMs) / 1000;
    const pixels = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const value = Math.min(
          1,
          Math.max(
            0,
            texture(x - DRIFT_SPEED * SIZE * t * motionScale, y) * brightness,
          ),
        );
        const index = (y * SIZE + x) * 4;
        const byte = Math.round(value * 255);
        pixels[index] = byte;
        pixels[index + 1] = byte;
        pixels[index + 2] = byte;
        pixels[index + 3] = 255;
      }
    }
    frames.push(pixels);
  }
  return { width: SIZE, height: SIZE, deltaMs, frames };
}

function measured(result: {
  status: string;
  value?: number;
  reason?: string;
}): number {
  if (result.status !== 'measured' || typeof result.value !== 'number') {
    throw new Error(
      `expected measurement, got ${result.status}: ${result.reason}`,
    );
  }
  return result.value;
}

describe('sensory dial measurements (#1681)', () => {
  test('lowering the overload ceiling reduces optical flow and contrast variance', () => {
    const full = toAnalysisSequence(capture(1, 1));
    const overloaded = translateOverloadCeiling(0.5);
    const reduced = toAnalysisSequence(
      capture(overloaded.brightnessCeiling, overloaded.motionDampener),
    );
    const fullMetrics = measureSequence(full);
    const reducedMetrics = measureSequence(reduced);

    const fullFlow = measured(fullMetrics.flowMagnitude);
    const reducedFlow = measured(reducedMetrics.flowMagnitude);
    const fullContrast = measured(rmsContrast(full));
    const reducedContrast = measured(rmsContrast(reduced));

    expect(fullFlow).toBeGreaterThan(0.05);
    expect(reducedFlow).toBeLessThan(fullFlow * 0.75);
    expect(reducedContrast).toBeLessThan(fullContrast * 0.8);
  });

  test('breathing cadence produces a steady oscillation locked to the chosen period', () => {
    const sample = (cadence: number, seconds: number) => {
      const times: number[] = [];
      const values: number[] = [];
      for (let frame = 0; frame <= seconds * 60; frame += 1) {
        const t = frame / 60;
        times.push(t);
        values.push(calculateBreathingLFO(t, cadence));
      }
      const peaks: number[] = [];
      for (let index = 1; index < values.length - 1; index += 1) {
        if (
          (values[index] ?? 0) > (values[index - 1] ?? 0) &&
          (values[index] ?? 0) >= (values[index + 1] ?? 0) &&
          (values[index] ?? 0) > DEFAULT_BREATHING_LFO_AMPLITUDE * 0.9
        ) {
          peaks.push(times[index] ?? 0);
        }
      }
      return peaks;
    };

    for (const cadence of [4, 6, 8]) {
      const peaks = sample(cadence, cadence * 3 + 1);
      expect(peaks.length).toBeGreaterThanOrEqual(3);
      const intervals = peaks
        .slice(1)
        .map((peak, index) => peak - (peaks[index] ?? 0));
      for (const interval of intervals) {
        expect(Math.abs(interval - cadence)).toBeLessThan(0.05);
      }
      const observedFrequency =
        1 / (intervals.reduce((a, b) => a + b, 0) / intervals.length);
      expect(Math.abs(observedFrequency - 1 / cadence)).toBeLessThan(0.01);
    }
  });

  test('breathing expansion reaches the frame state zoom at its peaks', () => {
    const state = (zoom: number) =>
      ({
        variables: { zoom },
        warpField: null,
        gpuGeometry: {},
        post: { shaderControls: {} },
      }) as never;
    const inhale = applyBreathingExpansion(
      state(1),
      calculateBreathingLFO(1.5, 6),
    ) as unknown as { variables: { zoom: number } };
    const exhale = applyBreathingExpansion(
      state(1),
      calculateBreathingLFO(4.5, 6),
    ) as unknown as { variables: { zoom: number } };
    expect(inhale.variables.zoom).toBeCloseTo(1.02, 5);
    expect(exhale.variables.zoom).toBeCloseTo(0.98, 5);
  });
});
