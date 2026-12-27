import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import {
  resetAccessibilityPreferenceState,
  setAccessibilityPreference,
} from '../../src/js/core/accessibility-preferences.ts';
import {
  measureSequence,
  type PerceptualCapture,
  rmsContrast,
  toAnalysisSequence,
} from '../../src/js/core/perceptual-metrics.ts';
import {
  calculateBreathingLFO,
  DEFAULT_BREATHING_LFO_AMPLITUDE,
  getEffectiveMotionScale,
  resetSensoryTranslationServiceStateForTests,
  setSensoryMoodKnobs,
} from '../../src/js/core/services/sensory-translation.ts';
import {
  resetStageLuminance,
  stageLuminanceScale,
} from '../../src/js/core/services/stage-luminance.ts';
import { useStageSensoryBrightness } from '../../src/js/frontend/hooks/use-flash-safety.ts';
import {
  applyBreathingExpansion,
  applyMotionDampening,
} from '../../src/js/milkdrop/runtime/motion-dampener.ts';
import type { MilkdropFrameState } from '../../src/js/milkdrop/types.ts';
import {
  type RenderedWorkspace,
  renderWorkspace,
} from '../frontend-harness.tsx';

const SIZE = 96;
const FPS = 30;
const FRAMES = 60;

function texture(x: number, y: number): number {
  return (
    0.5 +
    0.2 * Math.sin((2 * Math.PI * x) / 37) +
    0.2 * Math.sin((2 * Math.PI * y) / 29 + 0.7) +
    0.05 * Math.sin((2 * Math.PI * (x + y)) / 13)
  );
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Mounts the production stage-brightness hook through the workspace harness,
 * the same way the workspace does. The stage element it returns is the one the
 * hook writes `style.filter` on, so the measurement below reads the brightness
 * the app actually applies rather than a value copied from the dial.
 */
function StageProbe({
  stageRef,
}: {
  stageRef: { current: HTMLDivElement | null };
}) {
  useStageSensoryBrightness(stageRef);
  return createElement('div', { ref: stageRef });
}

/**
 * The raw per-frame transform a moving preset hands the runtime: a slowly
 * rotating, panning and zooming view. `applyMotionDampening` is what turns
 * these controls into the dampened ones the renderer receives.
 */
function movingFrameState(t: number): MilkdropFrameState {
  return {
    warpField: null,
    variables: { zoom: 1, rot: 0, dx: 0, dy: 0 },
    gpuGeometry: {},
    post: {
      warp: 0,
      shaderControls: {
        zoom: 1.25,
        rotation: 0.9 * t,
        offsetX: 0.22 * Math.sin(2 * Math.PI * 0.4 * t),
        offsetY: 0.16 * Math.cos(2 * Math.PI * 0.4 * t),
        warpScale: 0,
      },
    },
  } as unknown as MilkdropFrameState;
}

/**
 * The brightness the workspace harness's stage filter applies to the presented
 * canvas. `stage-luminance` clears the filter at identity instead of writing
 * `brightness(1)`.
 */
function appliedStageBrightness(stage: HTMLElement): number {
  const filter = stage.style.filter;
  if (!filter) return 1;
  const match = /brightness\(([0-9.]+)\)/.exec(filter);
  if (!match) {
    throw new Error(`unexpected stage filter: ${filter}`);
  }
  return Number(match[1]);
}

/**
 * Renders the moving synthetic scene the way the player does for a frame:
 * the frame state passes through the production motion dampener with the
 * production effective motion scale, and the pixels are presented through the
 * stage's actual CSS brightness filter.
 */
function renderThroughProduction(
  stage: HTMLElement,
  rawFrameState: (t: number) => MilkdropFrameState,
): PerceptualCapture {
  const deltaMs = 1000 / FPS;
  const brightness = appliedStageBrightness(stage);
  const frames: Uint8ClampedArray[] = [];
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const t = (frame * deltaMs) / 1000;
    const frameState = applyMotionDampening(
      rawFrameState(t),
      getEffectiveMotionScale(),
    );
    const controls = frameState.post.shaderControls;
    const zoom = controls.zoom;
    const rotation = controls.rotation;
    const offsetX = controls.offsetX;
    const offsetY = controls.offsetY;
    const cos = Math.cos(-rotation);
    const sin = Math.sin(-rotation);
    const pixels = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const centeredX = (x + 0.5) / SIZE - 0.5;
        const centeredY = (y + 0.5) / SIZE - 0.5;
        const rotatedX = centeredX * cos - centeredY * sin;
        const rotatedY = centeredX * sin + centeredY * cos;
        const sampleX = (rotatedX / zoom + 0.5 + offsetX) * SIZE;
        const sampleY = (rotatedY / zoom + 0.5 + offsetY) * SIZE;
        const value = clamp01(texture(sampleX, sampleY) * brightness);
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
  let rendered: RenderedWorkspace | null = null;
  let stage: HTMLDivElement | null = null;

  beforeEach(() => {
    localStorage.clear();
    resetAccessibilityPreferenceState();
    setAccessibilityPreference({ motionScale: 1 });
    resetSensoryTranslationServiceStateForTests({ overloadCeiling: 1 });
    const stageRef = { current: null as HTMLDivElement | null };
    rendered = renderWorkspace(createElement(StageProbe, { stageRef }));
    stage = stageRef.current;
  });

  afterEach(() => {
    rendered?.dispose();
    rendered = null;
    if (stage) resetStageLuminance(stage);
    stage = null;
    resetSensoryTranslationServiceStateForTests();
    resetAccessibilityPreferenceState();
    localStorage.clear();
  });

  test('lowering the overload ceiling reduces optical flow and contrast variance through the workspace stage', () => {
    const activeStage = stage as HTMLDivElement;
    const full = toAnalysisSequence(
      renderThroughProduction(activeStage, movingFrameState),
    );

    setSensoryMoodKnobs({ overloadCeiling: 0.5 });

    // The production stage-brightness pipeline must have applied the dial's
    // ceiling to the stage element before anything is measured.
    expect(activeStage.style.filter).toBe('brightness(0.650)');
    expect(stageLuminanceScale(activeStage)).toBeCloseTo(0.65, 3);
    expect(appliedStageBrightness(activeStage)).toBeCloseTo(0.65, 3);
    // The production motion path must be carrying the dial's dampener.
    expect(getEffectiveMotionScale()).toBeCloseTo(0.5, 6);

    const reduced = toAnalysisSequence(
      renderThroughProduction(activeStage, movingFrameState),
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
