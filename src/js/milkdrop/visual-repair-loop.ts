/**
 * Closed-loop visual evaluation, typed visual judgment seam, bounded iterative
 * repair loop, and LearningLoopEpisode persistence (#1674 / LL-01).
 *
 * Runs deterministically on a fixed 60 Hz clock with synthetic demo audio so
 * offline benchmarks and automated recovery tests are strictly reproducible.
 */

import { analyzeRgbaFrames } from 'flash-guard';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { analyzePresetDataflow } from 'milkdrop-toolchain/src/preset-dataflow.ts';
import type { MilkdropCompiledPreset } from 'milkdrop-toolchain/src/types.ts';
import { decisionQuestionVersion } from '../core/decision-model.ts';
import {
  type EpisodeAnnotation,
  type EpisodeStore,
  LEARNING_LOOP_SCHEMA_VERSION,
  type LearningLoopEpisode,
  newEpisodeId,
  newSessionId,
} from '../core/services/learning-loop-store.ts';
import {
  synthesizedPresetToMilkSource,
  synthesizeEELPreset,
} from './ai-preset-synthesizer.ts';
import type {
  MilkdropFrameState,
  MilkdropShapeVisual,
  MilkdropWaveVisual,
} from './renderer-types.ts';
import { createMilkdropSignalTracker } from './runtime-signals.ts';
import { createMilkdropVM } from './vm.ts';

export const MAX_VISUAL_REPAIR_ITERATIONS = 3 as const;
export const MAX_REPAIR_SOURCE_CHARS = 32_000 as const;
export const DEFAULT_VISUAL_SCORE_THRESHOLD = 60 as const;

const CAPTURE_FPS = 60;
const CAPTURE_FRAME_INDICES = [60, 120, 180] as const; // t = 1.0s, 2.0s, 3.0s
const FLASH_SAMPLE_STRIDE = 4; // 15 Hz sampling for flash-guard
const BUFFER_SIZE = 64;
const SPECTRUM_BINS = 128;

export type CapturedRgbaFrame = {
  timeSec: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
};

export type VisualEvaluationReport = {
  frameCount: number;
  frameTimesSec: number[];
  /** Normalized mean relative luminance in [0, 1]. */
  luminanceMean: number;
  /** Normalized luminance standard deviation in [0, 1]. */
  luminanceStdDev: number;
  /** Mean frame-to-frame changed pixel ratio in [0, 1]. */
  motionEstimate: number;
  /** Flash transitions detected by packages/flash-guard. */
  flashCount: number;
  nearBlack: boolean;
  blownOut: boolean;
  frozen: boolean;
  /** Composite 0..100 visual soundness score. */
  visualScore: number;
  failures: string[];
};

export type VisualJudgmentScores = {
  composition: number;
  motion_fluidity: number;
  artifact_absence: number;
};

export type VisualJudgment = {
  disposition: 'accepted' | 'review';
  scores: VisualJudgmentScores;
  questionVersion: string;
  provider: string;
  model: string;
  rationale: string;
};

export type VisualRepairAttempt = {
  iteration: number;
  compileErrorCount: number;
  compileErrors: string[];
  dataflowWarnings: string[];
  visualReport: VisualEvaluationReport | null;
  judgment: VisualJudgment | null;
  appliedRepairs: string[];
};

export type ClosedLoopRepairResult = {
  initialSource: string;
  finalSource: string;
  accepted: boolean;
  repaired: boolean;
  usedFallback: boolean;
  iterations: number;
  attempts: VisualRepairAttempt[];
  finalVisualReport: VisualEvaluationReport;
  finalJudgment: VisualJudgment;
  diff: string;
  episodeId: string | null;
};

export type VisualRepairCallback = (context: {
  prompt: string;
  source: string;
  iteration: number;
  diagnostics: string[];
  dataflowWarnings: string[];
  visualReport: VisualEvaluationReport | null;
}) =>
  | Promise<{ source: string; applied: string[] }>
  | { source: string; applied: string[] };

export type VisualJudgeCallback = (context: {
  prompt: string;
  report: VisualEvaluationReport;
}) => Promise<VisualJudgment> | VisualJudgment;

export type ClosedLoopRepairOptions = {
  prompt: string;
  source: string;
  presetId?: string;
  maxIterations?: number;
  visualThreshold?: number;
  maxSourceChars?: number;
  episodeStore?: EpisodeStore;
  sessionId?: string;
  repair?: VisualRepairCallback;
  judge?: VisualJudgeCallback;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function fillSyntheticDemoAudio(
  timeSec: number,
  spectrum: Uint8Array,
  waveform: Uint8Array,
): void {
  const beatPhase = (timeSec * 2.0) % 1; // 120 BPM pulse
  const beatEnv = Math.exp(-beatPhase * 5.5);
  const swell = 0.5 + 0.5 * Math.sin(timeSec * 1.3);

  for (let i = 0; i < spectrum.length; i += 1) {
    const frac = i / spectrum.length;
    const bass = frac < 0.18 ? 0.55 + 0.45 * beatEnv : 0;
    const mid =
      frac >= 0.18 && frac < 0.55
        ? 0.35 + 0.4 * swell * (0.5 + 0.5 * Math.sin(timeSec * 3.1 + i * 0.25))
        : 0;
    const treb =
      frac >= 0.55
        ? 0.25 + 0.35 * (0.5 + 0.5 * Math.cos(timeSec * 5.7 + i * 0.4))
        : 0;
    spectrum[i] = Math.round(clamp01(bass + mid + treb) * 255);
  }

  for (let i = 0; i < waveform.length; i += 1) {
    const phase = (i / waveform.length) * Math.PI * 2;
    const sample =
      0.55 * Math.sin(phase * 2 + timeSec * 7.5) * (0.5 + 0.5 * beatEnv) +
      0.3 * Math.sin(phase * 5 - timeSec * 11.0) * swell +
      0.15 * Math.cos(phase * 9 + timeSec * 4.2);
    waveform[i] = Math.round(clamp01(0.5 + sample * 0.45) * 255);
  }
}

function blendPixel(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  px: number,
  py: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  additive: boolean,
): void {
  if (px < 0 || py < 0 || px >= width || py >= height) return;
  const a = clamp01(alpha);
  if (a <= 0.001) return;
  const idx = (py * width + px) * 4;
  const sr = clamp01(r) * 255;
  const sg = clamp01(g) * 255;
  const sb = clamp01(b) * 255;
  const dr = buf[idx] ?? 0;
  const dg = buf[idx + 1] ?? 0;
  const db = buf[idx + 2] ?? 0;
  if (additive) {
    buf[idx] = Math.min(255, Math.round(dr + sr * a));
    buf[idx + 1] = Math.min(255, Math.round(dg + sg * a));
    buf[idx + 2] = Math.min(255, Math.round(db + sb * a));
  } else {
    buf[idx] = Math.round(dr * (1 - a) + sr * a);
    buf[idx + 1] = Math.round(dg * (1 - a) + sg * a);
    buf[idx + 2] = Math.round(db * (1 - a) + sb * a);
  }
  buf[idx + 3] = 255;
}

function drawDisc(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  additive: boolean,
): void {
  const rad = Math.max(1, Math.round(radiusPx));
  const r2 = rad * rad;
  for (let dy = -rad; dy <= rad; dy += 1) {
    for (let dx = -rad; dx <= rad; dx += 1) {
      if (dx * dx + dy * dy <= r2) {
        blendPixel(
          buf,
          width,
          height,
          cx + dx,
          cy + dy,
          r,
          g,
          b,
          alpha,
          additive,
        );
      }
    }
  }
}

function drawLine(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  additive: boolean,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
  for (let s = 0; s <= steps; s += 1) {
    const t = s / steps;
    const px = Math.round(x0 + dx * t);
    const py = Math.round(y0 + dy * t);
    blendPixel(buf, width, height, px, py, r, g, b, alpha, additive);
  }
}

function drawWave(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  wave: MilkdropWaveVisual,
): void {
  const positions = wave.positions;
  const count = Math.floor(positions.length / 3);
  if (count === 0) return;
  const baseAlpha = clamp01(wave.alpha);
  if (baseAlpha <= 0.005) return;

  const stride = Math.max(1, Math.floor(count / 64));
  let prevX: number | null = null;
  let prevY: number | null = null;

  for (let i = 0; i < count; i += stride) {
    const vx = positions[i * 3] ?? 0;
    const vy = positions[i * 3 + 1] ?? 0;
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
    const px = Math.round((vx * 0.5 + 0.5) * (width - 1));
    const py = Math.round((0.5 - vy * 0.5) * (height - 1));

    const r = wave.colors ? (wave.colors[i * 4] ?? wave.color.r) : wave.color.r;
    const g = wave.colors
      ? (wave.colors[i * 4 + 1] ?? wave.color.g)
      : wave.color.g;
    const b = wave.colors
      ? (wave.colors[i * 4 + 2] ?? wave.color.b)
      : wave.color.b;
    const a =
      wave.colors && wave.perPointAlpha
        ? clamp01(wave.colors[i * 4 + 3] ?? baseAlpha)
        : baseAlpha;

    if (wave.drawMode === 'dots' || prevX === null || prevY === null) {
      drawDisc(buf, width, height, px, py, 1, r, g, b, a, wave.additive);
    } else {
      drawLine(
        buf,
        width,
        height,
        prevX,
        prevY,
        px,
        py,
        r,
        g,
        b,
        a,
        wave.additive,
      );
    }
    prevX = px;
    prevY = py;
  }
}

function drawShape(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  shape: MilkdropShapeVisual,
): void {
  const cx = Math.round((shape.x * 0.5 + 0.5) * (width - 1));
  const cy = Math.round((0.5 - shape.y * 0.5) * (height - 1));
  const radPx = Math.max(1, shape.radius * width * 0.35);
  const alpha = clamp01(shape.color.a ?? 1);
  if (alpha <= 0.005) return;
  drawDisc(
    buf,
    width,
    height,
    cx,
    cy,
    radPx,
    shape.color.r,
    shape.color.g,
    shape.color.b,
    alpha,
    shape.additive,
  );
}

function stepFeedbackBuffer(
  prev: Uint8ClampedArray,
  next: Uint8ClampedArray,
  width: number,
  height: number,
  frame: MilkdropFrameState,
): { collapsed: boolean } {
  const vars = frame.variables;
  const decay = clamp01(vars.decay ?? vars.fdecay ?? 0.98);
  const zoomRaw = Number.isFinite(vars.zoom) ? vars.zoom : 1;
  const rot = Number.isFinite(vars.rot) ? vars.rot : 0;
  const dx = Number.isFinite(vars.dx) ? vars.dx : 0;
  const dy = Number.isFinite(vars.dy) ? vars.dy : 0;
  const cx = Number.isFinite(vars.cx) ? vars.cx : 0.5;
  const cy = Number.isFinite(vars.cy) ? vars.cy : 0.5;

  // A zeroed zoom or zeroed decay collapses the feedback plane.
  const collapsed = zoomRaw <= 0.05 || decay <= 0.01;
  const bgR = Math.round(clamp01(frame.background.r) * 255);
  const bgG = Math.round(clamp01(frame.background.g) * 255);
  const bgB = Math.round(clamp01(frame.background.b) * 255);

  if (collapsed) {
    for (let i = 0; i < next.length; i += 4) {
      next[i] = bgR;
      next[i + 1] = bgG;
      next[i + 2] = bgB;
      next[i + 3] = 255;
    }
    return { collapsed: true };
  }

  const invZoom = 1 / Math.max(0.1, zoomRaw);
  const cosR = Math.cos(-rot);
  const sinR = Math.sin(-rot);

  for (let py = 0; py < height; py += 1) {
    const ny = py / (height - 1) - cy;
    for (let px = 0; px < width; px += 1) {
      const nx = px / (width - 1) - cx;
      const rx = (nx * cosR - ny * sinR) * invZoom + cx - dx;
      const ry = (nx * sinR + ny * cosR) * invZoom + cy - dy;
      const sx = Math.round(rx * (width - 1));
      const sy = Math.round(ry * (height - 1));
      const dst = (py * width + px) * 4;
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        const src = (sy * width + sx) * 4;
        next[dst] = Math.round((prev[src] ?? 0) * decay);
        next[dst + 1] = Math.round((prev[src + 1] ?? 0) * decay);
        next[dst + 2] = Math.round((prev[src + 2] ?? 0) * decay);
        next[dst + 3] = 255;
      } else {
        next[dst] = bgR;
        next[dst + 1] = bgG;
        next[dst + 2] = bgB;
        next[dst + 3] = 255;
      }
    }
  }
  return { collapsed: false };
}

/**
 * Deterministically renders fixed-clock frames at t = 1.0s, 2.0s, 3.0s plus
 * flash-timeline samples under the synthetic demo audio scenario.
 */
export function renderPresetVisualFrames(compiled: MilkdropCompiledPreset): {
  capturedFrames: CapturedRgbaFrame[];
  flashFrames: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    timestampMs: number;
  }[];
  hadCollapsedFeedback: boolean;
} {
  const width = BUFFER_SIZE;
  const height = BUFFER_SIZE;
  const vm = createMilkdropVM(compiled);
  const tracker = createMilkdropSignalTracker();
  const spectrum = new Uint8Array(SPECTRUM_BINS);
  const waveform = new Uint8Array(SPECTRUM_BINS);

  let prev = new Uint8ClampedArray(width * height * 4);
  let curr = new Uint8ClampedArray(width * height * 4);
  for (let i = 3; i < prev.length; i += 4) prev[i] = 255;

  const capturedFrames: CapturedRgbaFrame[] = [];
  const flashFrames: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    timestampMs: number;
  }[] = [];
  let hadCollapsedFeedback = false;

  const totalFrames = CAPTURE_FRAME_INDICES[CAPTURE_FRAME_INDICES.length - 1];
  const captureSet = new Set<number>(CAPTURE_FRAME_INDICES);

  for (let frameIdx = 1; frameIdx <= totalFrames; frameIdx += 1) {
    const timeSec = frameIdx / CAPTURE_FPS;
    fillSyntheticDemoAudio(timeSec, spectrum, waveform);
    const signals = tracker.update({
      time: timeSec,
      deltaMs: 1000 / CAPTURE_FPS,
      analyser: null,
      frequencyData: spectrum,
      waveformData: waveform,
    });
    const frameState = vm.step(signals);
    const { collapsed } = stepFeedbackBuffer(
      prev,
      curr,
      width,
      height,
      frameState,
    );
    if (collapsed) hadCollapsedFeedback = true;

    // When decay=0 and zoom=0 simultaneously, the MilkDrop feedback plane
    // collapses to a degenerate zero-scale black frame; only draw foreground
    // geometry when the transform is non-degenerate.
    const zoomRaw = Number.isFinite(frameState.variables.zoom)
      ? frameState.variables.zoom
      : 1;
    const decayRaw = clamp01(
      frameState.variables.decay ?? frameState.variables.fdecay ?? 0.98,
    );
    if (!(zoomRaw <= 0.05 && decayRaw <= 0.01)) {
      drawWave(curr, width, height, frameState.mainWave);
      for (const cw of frameState.customWaves) {
        drawWave(curr, width, height, cw);
      }
      for (const shape of frameState.shapes) {
        drawShape(curr, width, height, shape);
      }
      for (const border of frameState.borders) {
        if (border.size > 0.001 && border.alpha > 0.01) {
          const t = Math.max(1, Math.round(border.size * width * 0.2));
          for (let px = 0; px < width; px += 1) {
            for (let b = 0; b < t; b += 1) {
              blendPixel(
                curr,
                width,
                height,
                px,
                b,
                border.color.r,
                border.color.g,
                border.color.b,
                border.alpha,
                false,
              );
              blendPixel(
                curr,
                width,
                height,
                px,
                height - 1 - b,
                border.color.r,
                border.color.g,
                border.color.b,
                border.alpha,
                false,
              );
            }
          }
        }
      }
    }

    if (captureSet.has(frameIdx)) {
      capturedFrames.push({
        timeSec,
        width,
        height,
        rgba: new Uint8ClampedArray(curr),
      });
    }
    if (frameIdx % FLASH_SAMPLE_STRIDE === 0) {
      flashFrames.push({
        rgba: new Uint8ClampedArray(curr),
        width,
        height,
        timestampMs: Math.round(timeSec * 1000),
      });
    }

    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return { capturedFrames, flashFrames, hadCollapsedFeedback };
}

function frameLuminanceStats(frame: CapturedRgbaFrame): {
  mean: number;
  stdDev: number;
} {
  const pixelCount = frame.width * frame.height;
  if (pixelCount === 0) return { mean: 0, stdDev: 0 };
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < frame.rgba.length; i += 4) {
    const r = (frame.rgba[i] ?? 0) / 255;
    const g = (frame.rgba[i + 1] ?? 0) / 255;
    const b = (frame.rgba[i + 2] ?? 0) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / pixelCount;
  const variance = Math.max(0, sumSq / pixelCount - mean * mean);
  return { mean, stdDev: Math.sqrt(variance) };
}

function changedPixelRatio(
  a: CapturedRgbaFrame,
  b: CapturedRgbaFrame,
  threshold = 6,
): number {
  const pixelCount = Math.min(a.width * a.height, b.width * b.height);
  if (pixelCount === 0) return 0;
  let changed = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const diff =
      Math.abs((a.rgba[i] ?? 0) - (b.rgba[i] ?? 0)) +
      Math.abs((a.rgba[i + 1] ?? 0) - (b.rgba[i + 1] ?? 0)) +
      Math.abs((a.rgba[i + 2] ?? 0) - (b.rgba[i + 2] ?? 0));
    if (diff > threshold) changed += 1;
  }
  return changed / pixelCount;
}

/**
 * Evaluates a compiled preset headlessly on the fixed clock and computes
 * objective luminance, contrast, motion, and flash-guard metrics.
 */
export function evaluatePresetVisuals(
  compiled: MilkdropCompiledPreset,
): VisualEvaluationReport {
  const { capturedFrames, flashFrames, hadCollapsedFeedback } =
    renderPresetVisualFrames(compiled);

  if (capturedFrames.length === 0) {
    return {
      frameCount: 0,
      frameTimesSec: [],
      luminanceMean: 0,
      luminanceStdDev: 0,
      motionEstimate: 0,
      flashCount: 0,
      nearBlack: true,
      blownOut: false,
      frozen: true,
      visualScore: 0,
      failures: ['no frames rendered'],
    };
  }

  const stats = capturedFrames.map(frameLuminanceStats);
  const luminanceMean =
    stats.reduce((sum, s) => sum + s.mean, 0) / stats.length;
  const luminanceStdDev =
    stats.reduce((sum, s) => sum + s.stdDev, 0) / stats.length;

  let motionEstimate = 0;
  if (capturedFrames.length >= 2) {
    let deltaSum = 0;
    for (let i = 1; i < capturedFrames.length; i += 1) {
      const prevFrame = capturedFrames[i - 1];
      const nextFrame = capturedFrames[i];
      if (prevFrame && nextFrame) {
        deltaSum += changedPixelRatio(prevFrame, nextFrame);
      }
    }
    motionEstimate = deltaSum / (capturedFrames.length - 1);
  }

  const flashAnalysis = analyzeRgbaFrames(
    flashFrames.map((f) => f.rgba),
    {
      width: BUFFER_SIZE,
      height: BUFFER_SIZE,
      deltaMs: (1000 * FLASH_SAMPLE_STRIDE) / CAPTURE_FPS,
    },
  );
  const flashCount = flashAnalysis.totalFlashes;
  const exceedsFlashThreshold = flashAnalysis.exceedsThreshold;

  const nearBlack = luminanceMean < 0.05;
  const blownOut = luminanceMean > 0.95;
  const frozen = motionEstimate < 0.005;

  const failures: string[] = [];
  if (nearBlack) {
    failures.push(
      `canvas remained near-black (luminanceMean=${luminanceMean.toFixed(4)}): decay may be clearing buffer too rapidly or zoom is zero`,
    );
  }
  if (blownOut) {
    failures.push(
      `canvas blown out (luminanceMean=${luminanceMean.toFixed(4)}): decay or brightness is saturating highlights`,
    );
  }
  if (frozen) {
    failures.push(
      `canvas frozen (motionEstimate=${motionEstimate.toFixed(4)}): warp/zoom/rot/wave equations show negligible frame-to-frame motion`,
    );
  }
  if (hadCollapsedFeedback && !nearBlack) {
    failures.push(
      'feedback plane collapsed (decay=0 or zoom=0 detected during stepping)',
    );
  }
  if (exceedsFlashThreshold) {
    failures.push(
      `excessive flash rate detected by flash-guard (peakFlashesPerSecond=${flashAnalysis.peakFlashesPerSecond.toFixed(1)}, total=${flashCount})`,
    );
  }

  // Composite 0..100 score:
  // - Luminance health: up to 35 pts
  // - Contrast richness (stdDev): up to 25 pts
  // - Motion fluidity: up to 30 pts
  // - Flash safety: up to 10 pts
  const lumScore =
    nearBlack || blownOut
      ? 0
      : 35 * (1 - Math.abs(luminanceMean - 0.35) / 0.65);
  const contrastScore = Math.min(25, (luminanceStdDev / 0.12) * 25);
  const motionScore = frozen ? 0 : Math.min(30, (motionEstimate / 0.12) * 30);
  const flashScore = !exceedsFlashThreshold
    ? 10
    : Math.max(0, 10 - (flashAnalysis.peakFlashesPerSecond - 3) * 3);
  const visualScore =
    Math.round(
      Math.max(
        0,
        Math.min(100, lumScore + contrastScore + motionScore + flashScore),
      ) * 100,
    ) / 100;

  return {
    frameCount: capturedFrames.length,
    frameTimesSec: capturedFrames.map((f) => f.timeSec),
    luminanceMean,
    luminanceStdDev,
    motionEstimate,
    flashCount,
    nearBlack,
    blownOut,
    frozen,
    visualScore,
    failures,
  };
}

/**
 * Typed visual judgment seam aligned with `capture-review` in decision-model.ts.
 */
export function judgePresetVisuals(
  _prompt: string,
  report: VisualEvaluationReport,
  threshold: number = DEFAULT_VISUAL_SCORE_THRESHOLD,
): VisualJudgment {
  const composition = clamp01(
    report.nearBlack || report.blownOut
      ? 0.05
      : 0.45 + Math.min(0.55, report.luminanceStdDev / 0.14),
  );
  const motion_fluidity = clamp01(
    report.frozen ? 0.05 : Math.min(1, report.motionEstimate / 0.1),
  );
  const hasFlashFailure = report.failures.some((f) =>
    f.includes('flash-guard'),
  );
  const artifact_absence = clamp01(
    report.blownOut ? 0.1 : hasFlashFailure ? 0.3 : 0.95,
  );

  const accepted =
    report.visualScore >= threshold &&
    !report.nearBlack &&
    !report.blownOut &&
    !report.frozen &&
    !hasFlashFailure;

  return {
    disposition: accepted ? 'accepted' : 'review',
    scores: {
      composition: Math.round(composition * 1000) / 1000,
      motion_fluidity: Math.round(motion_fluidity * 1000) / 1000,
      artifact_absence: Math.round(artifact_absence * 1000) / 1000,
    },
    questionVersion: decisionQuestionVersion('capture-review'),
    provider: 'deterministic-visual-judge',
    model: 'fixed-clock-v1',
    rationale: accepted
      ? `Accepted (score ${report.visualScore.toFixed(1)}, lum ${report.luminanceMean.toFixed(3)}, motion ${report.motionEstimate.toFixed(3)}, flashes ${report.flashCount}).`
      : `Review required: ${report.failures.join('; ') || `score ${report.visualScore.toFixed(1)} below threshold ${threshold}`}.`,
  };
}

function nextPerFrameIndex(source: string): number {
  let maxIndex = 0;
  for (const match of source.matchAll(/^per_frame_(\d+)\s*=/gmu)) {
    const idx = Number(match[1]);
    if (Number.isFinite(idx) && idx > maxIndex) maxIndex = idx;
  }
  return maxIndex + 1;
}

/**
 * Applies bounded, targeted repair hypotheses to a `.milk` preset based on
 * compiler diagnostics, dataflow warnings, and visual failure modes.
 */
export function repairPresetSource(
  source: string,
  diagnostics: string[],
  dataflowWarnings: string[],
  visualReport: VisualEvaluationReport | null,
): { source: string; applied: string[] } {
  const applied: string[] = [];
  let next = source.trim();
  if (!next.startsWith('[preset00]')) {
    next = `[preset00]\n${next}`;
    applied.push('add [preset00] header');
  }

  const failures: string[] = [];
  if (visualReport) {
    failures.push(...visualReport.failures);
  }
  failures.push(...diagnostics);
  failures.push(...dataflowWarnings);

  if (failures.length === 0) {
    return { source: `${next}\n`, applied };
  }

  // 1. Repair zero/collapsed decay in header fields and per-frame equations.
  if (/\bfDecay\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
    next = next.replace(/\bfDecay\s*=\s*0(?:\.0+)?(?![.\d])/giu, 'fDecay=0.95');
    applied.push('raise fDecay from 0 to 0.95');
  }
  if (/\bdecay\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
    next = next.replace(
      /\bdecay\s*=\s*0(?:\.0+)?(?![.\d])(\s*;?)/giu,
      'decay = 0.95$1',
    );
    applied.push('raise decay from 0 to 0.95');
  }

  // 2. Repair zero/collapsed zoom in header fields and per-frame equations.
  if (/\bzoom\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
    next = next.replace(
      /\bzoom\s*=\s*0(?:\.0+)?(?![.\d])(\s*;?)/giu,
      'zoom = 1.02 + 0.025 * bass_att$1',
    );
    applied.push('restore zoom from 0 to audio-reactive 1.02');
  }
  if (/\bfZoom\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
    next = next.replace(/\bfZoom\s*=\s*0(?:\.0+)?(?![.\d])/giu, 'fZoom=1.02');
    applied.push('restore fZoom from 0 to 1.02');
  }

  // 3. Repair near-black canvas: ensure visible wave alpha, color, and glow.
  if (visualReport?.nearBlack) {
    if (/\bfWaveAlpha\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
      next = next.replace(
        /\bfWaveAlpha\s*=\s*0(?:\.0+)?(?![.\d])/giu,
        'fWaveAlpha=0.45',
      );
      applied.push('raise fWaveAlpha from 0 to 0.72');
    }
    if (/\bwave_a\s*=\s*0(?:\.0+)?(?![.\d])/iu.test(next)) {
      next = next.replace(
        /\bwave_a\s*=\s*0(?:\.0+)?(?![.\d])(\s*;?)/giu,
        'wave_a = 0.45$1',
      );
      applied.push('raise wave_a from 0 to 0.72');
    }
    let idx = nextPerFrameIndex(next);
    next = `${next}\nper_frame_${idx}=wave_a = 0.45; wave_r = 0.55 + 0.2 * sin(time * 0.7 + bass * 0.2);`;
    idx += 1;
    next = `${next}\nper_frame_${idx}=wave_g = 0.50 + 0.2 * sin(time * 0.6 + mid * 0.2); wave_b = 0.65 + 0.15 * cos(time * 0.5 + treb * 0.2);`;
    applied.push('inject visible audio-reactive wave color and alpha');
  }

  // 4. Repair blown-out highlights.
  if (visualReport?.blownOut) {
    if (/\bfDecay\s*=\s*[0-9.]+/iu.test(next)) {
      next = next.replace(/\bfDecay\s*=\s*[0-9.]+/giu, 'fDecay=0.90');
    } else {
      next = `${next}\nfDecay=0.90`;
    }
    const idx = nextPerFrameIndex(next);
    next = `${next}\nper_frame_${idx}=decay = 0.90; wave_a = 0.55;`;
    applied.push('dampen decay and wave_a to resolve blown-out highlights');
  }

  // 5. Repair frozen frame or static motion.
  if (visualReport?.frozen || failures.some((f) => /frozen|static/i.test(f))) {
    const idx = nextPerFrameIndex(next);
    next = `${next}\nper_frame_${idx}=rot = 0.015 * sin(time * 0.8); zoom = 1.015 + 0.015 * bass_att; dx = 0.005 * cos(time);`;
    applied.push('inject audio-reactive rot, zoom, and dx motion');
  }

  // 6. Repair excessive flash rate detected by flash-guard.
  if (visualReport?.failures.some((f) => f.includes('flash-guard'))) {
    const idx = nextPerFrameIndex(next);
    next = `${next}\nper_frame_${idx}=decay = 0.97; wave_a = min(wave_a, 0.25); rot = rot * 0.3;`;
    applied.push('dampen wave_a and rot to satisfy flash-guard threshold');
  }

  return { source: `${next}\n`, applied };
}

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildLineDiff(before: string, after: string): string {
  if (before === after) return '';
  const beforeLines = before.trimEnd().split(/\r?\n/u);
  const afterLines = after.trimEnd().split(/\r?\n/u);
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const diff: string[] = ['--- before.milk', '+++ after.milk'];
  for (const line of beforeLines) {
    if (!afterSet.has(line)) diff.push(`-${line}`);
  }
  for (const line of afterLines) {
    if (!beforeSet.has(line)) diff.push(`+${line}`);
  }
  return diff.join('\n');
}

/**
 * Runs the bounded closed-loop visual repair pipeline (max 3 iterations):
 * compile -> dataflow -> fixed-clock headless render -> visual judgment ->
 * targeted repair -> fallback to deterministic synthesizer -> episode store log.
 */
export async function runClosedLoopVisualRepair(
  options: ClosedLoopRepairOptions,
): Promise<ClosedLoopRepairResult> {
  const maxIterations = Math.max(
    1,
    Math.min(
      MAX_VISUAL_REPAIR_ITERATIONS,
      options.maxIterations ?? MAX_VISUAL_REPAIR_ITERATIONS,
    ),
  );
  const threshold = options.visualThreshold ?? DEFAULT_VISUAL_SCORE_THRESHOLD;
  const maxSourceChars = options.maxSourceChars ?? MAX_REPAIR_SOURCE_CHARS;
  const presetId = options.presetId ?? 'visual-repair-candidate';

  const initialSource = options.source;
  let currentSource = initialSource;
  const attempts: VisualRepairAttempt[] = [];
  let accepted = false;
  let lastVisualReport: VisualEvaluationReport | null = null;
  let lastJudgment: VisualJudgment | null = null;

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    const compiled = compileMilkdropPresetSource(currentSource, {
      id: `${presetId}-iter-${iteration}`,
      title: `Repair: ${options.prompt.slice(0, 60)}`,
      origin: 'generated',
    });
    const compileErrors = compiled.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) =>
        d.line === undefined ? d.message : `line ${d.line}: ${d.message}`,
      );

    let dataflowWarnings: string[] = [];
    let visualReport: VisualEvaluationReport | null = null;
    let judgment: VisualJudgment | null = null;

    if (compileErrors.length === 0) {
      try {
        const flow = analyzePresetDataflow(compiled.ir);
        if (flow.variables.size === 0) {
          dataflowWarnings = ['no per-frame equation writes detected'];
        }
      } catch {
        dataflowWarnings = [];
      }

      visualReport = evaluatePresetVisuals(compiled);
      judgment = options.judge
        ? await options.judge({ prompt: options.prompt, report: visualReport })
        : judgePresetVisuals(options.prompt, visualReport, threshold);
      lastVisualReport = visualReport;
      lastJudgment = judgment;

      if (
        judgment.disposition === 'accepted' &&
        visualReport.visualScore >= threshold
      ) {
        attempts.push({
          iteration,
          compileErrorCount: 0,
          compileErrors: [],
          dataflowWarnings,
          visualReport,
          judgment,
          appliedRepairs: [],
        });
        accepted = true;
        break;
      }
    }

    const repairOutcome = options.repair
      ? await options.repair({
          prompt: options.prompt,
          source: currentSource,
          iteration,
          diagnostics: compileErrors,
          dataflowWarnings,
          visualReport,
        })
      : repairPresetSource(
          currentSource,
          compileErrors,
          dataflowWarnings,
          visualReport,
        );

    attempts.push({
      iteration,
      compileErrorCount: compileErrors.length,
      compileErrors,
      dataflowWarnings,
      visualReport,
      judgment,
      appliedRepairs: repairOutcome.applied,
    });

    if (
      repairOutcome.source.length <= maxSourceChars &&
      repairOutcome.source !== currentSource
    ) {
      currentSource = repairOutcome.source;
    }
  }

  // Final verification pass if the last iteration modified currentSource.
  if (!accepted) {
    const compiledFinal = compileMilkdropPresetSource(currentSource, {
      id: `${presetId}-verify`,
      title: `Repair verify: ${options.prompt.slice(0, 60)}`,
      origin: 'generated',
    });
    const finalErrors = compiledFinal.diagnostics.filter(
      (d) => d.severity === 'error',
    );
    if (finalErrors.length === 0) {
      const report = evaluatePresetVisuals(compiledFinal);
      const judgment = options.judge
        ? await options.judge({ prompt: options.prompt, report })
        : judgePresetVisuals(options.prompt, report, threshold);
      lastVisualReport = report;
      lastJudgment = judgment;
      if (
        judgment.disposition === 'accepted' &&
        report.visualScore >= threshold
      ) {
        accepted = true;
      }
    }
  }

  // Hard upper bound fallback: fall back cleanly to deterministic template
  // synthesizer and verify rendered frames (Rule #2 & Rule #3).
  let usedFallback = false;
  if (!accepted) {
    usedFallback = true;
    const synthesized = synthesizeEELPreset({ prompt: options.prompt });
    currentSource = synthesizedPresetToMilkSource(synthesized);
    const compiledFallback = compileMilkdropPresetSource(currentSource, {
      id: `${presetId}-fallback`,
      title: `Fallback: ${options.prompt.slice(0, 60)}`,
      origin: 'generated',
    });
    lastVisualReport = evaluatePresetVisuals(compiledFallback);
    lastJudgment = options.judge
      ? await options.judge({
          prompt: options.prompt,
          report: lastVisualReport,
        })
      : judgePresetVisuals(options.prompt, lastVisualReport, threshold);
    accepted = lastJudgment.disposition === 'accepted';
  }

  const finalVisualReport = lastVisualReport ?? {
    frameCount: 0,
    frameTimesSec: [],
    luminanceMean: 0,
    luminanceStdDev: 0,
    motionEstimate: 0,
    flashCount: 0,
    nearBlack: true,
    blownOut: false,
    frozen: true,
    visualScore: 0,
    failures: ['no frames evaluated'],
  };
  const finalJudgment =
    lastJudgment ??
    judgePresetVisuals(options.prompt, finalVisualReport, threshold);
  const diff = buildLineDiff(initialSource, currentSource);
  const repaired = currentSource !== initialSource;

  let episodeId: string | null = null;
  if (options.episodeStore) {
    episodeId = newEpisodeId();
    const now = new Date().toISOString();
    const annotations: EpisodeAnnotation[] = attempts.flatMap((attempt) =>
      attempt.appliedRepairs.map((label) => ({
        label: `iter-${attempt.iteration}: ${label}`,
        source: 'instrument' as const,
      })),
    );
    if (usedFallback) {
      annotations.push({
        label: 'fallback: ai-preset-synthesizer',
        source: 'instrument',
      });
    }

    const episode: LearningLoopEpisode = {
      schemaVersion: LEARNING_LOOP_SCHEMA_VERSION,
      id: episodeId,
      loop: 'visual-repair',
      createdAt: now,
      sessionId: options.sessionId ?? newSessionId(),
      intent: {
        request: options.prompt,
        annotations,
      },
      source: {
        beforeHash: stableShortHash(initialSource),
        afterHash: stableShortHash(currentSource),
        sourceRefs: [presetId],
        proposedDiff: diff,
      },
      evidence: {
        artifactIds: finalVisualReport.frameTimesSec.map(
          (t) => `${presetId}@t=${t.toFixed(1)}s`,
        ),
        backend: 'unknown',
        viewport: `${BUFFER_SIZE}x${BUFFER_SIZE}`,
        audioScenario: 'demo-pulse',
      },
      modelReceipt: {
        provider: finalJudgment.provider,
        model: finalJudgment.model,
        questionVersion: finalJudgment.questionVersion,
        inputHash: stableShortHash(`${options.prompt}\n${currentSource}`),
        disposition: finalJudgment.disposition,
      },
      outcomes: [
        {
          kind: accepted ? 'accepted' : 'rejected',
          at: now,
          reason: finalJudgment.rationale,
        },
      ],
      ownership: {
        origin: 'local',
        retainedConsent: true,
      },
      reference: {
        kind: 'description',
        description: options.prompt,
      },
    };
    await options.episodeStore.put(episode);
  }

  return {
    initialSource,
    finalSource: currentSource,
    accepted,
    repaired,
    usedFallback,
    iterations: attempts.length,
    attempts,
    finalVisualReport,
    finalJudgment,
    diff,
    episodeId,
  };
}
