/**
 * What a click on the stage lands on, for the canvas inspector (#1680): a
 * custom wave the last frame drew there, or the warp centre (`cx`, `cy`).
 *
 * The runtime turns its last frame into a {@link StageLayout} only when the
 * inspector asks, on a click, so playback pays nothing for it. Points are in
 * stage space: [0,1] across and [0,1] down, the way a click's offset over the
 * canvas reads once divided by the canvas size.
 */

import type { MilkdropFrameState } from './renderer-types.ts';

export type DrawnCustomWave = {
  /** The wave's number in the file: `wavecode_0_…` is 0. */
  slot: number;
  /** x, y pairs in stage space. */
  points: Float32Array;
  dots: boolean;
};

export type StageLayout = {
  waves: DrawnCustomWave[];
  /** The warp centre in stage space: MilkDrop's cx and cy, y down. */
  centre: { u: number; v: number };
};

export type StageHit =
  | { kind: 'wave'; slot: number; distance: number }
  | { kind: 'centre'; distance: number };

/** How near, in CSS pixels, a click must land to count as on a wave. */
export const WAVE_HIT_RADIUS = 12;
/** The centre is a point no one can see, so it gets a wider target. */
export const CENTRE_HIT_RADIUS = 20;
/** Below this alpha a wave draws nothing a viewer could click on. */
const INVISIBLE_ALPHA = 0.01;

/**
 * The custom waves `frameState` drew, by slot, and its warp centre. A wave
 * the GPU drew from its own program (WebGPU's procedural path) has no points
 * on the CPU, so it is left out; so is a wave too faint to see.
 */
export function layoutFromFrameState(
  frameState: MilkdropFrameState | null,
): StageLayout | null {
  if (!frameState) return null;
  const aspect = frameState.signals.aspect ?? 1;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  // The VM's custom-wave scene units (wave-builder.ts): x in [0,1] spans
  // 2 * max(1, aspect) across, y in [0,1] spans 2 * max(1, 1/aspect) up.
  const spanX = 2 * Math.max(1, safeAspect);
  const spanY = 2 * Math.max(1, 1 / safeAspect);
  const waves: DrawnCustomWave[] = [];
  for (const wave of frameState.customWaves) {
    if (wave.slot === undefined || wave.proceduralBacked) continue;
    if (!wave.perPointAlpha && wave.alpha < INVISIBLE_ALPHA) continue;
    const count = Math.floor(wave.positions.length / 3);
    if (count === 0) continue;
    const points = new Float32Array(count * 2);
    for (let index = 0; index < count; index += 1) {
      points[index * 2] = (wave.positions[index * 3] ?? 0) / spanX + 0.5;
      points[index * 2 + 1] =
        0.5 - (wave.positions[index * 3 + 1] ?? 0) / spanY;
    }
    waves.push({ slot: wave.slot, points, dots: wave.drawMode === 'dots' });
  }
  const cx = frameState.variables.cx;
  const cy = frameState.variables.cy;
  return {
    waves,
    centre: {
      u: Number.isFinite(cx) ? cx : 0.5,
      v: Number.isFinite(cy) ? cy : 0.5,
    },
  };
}

/** Squared distance from (px, py) to the segment (ax, ay)–(bx, by). */
function segmentDistanceSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq > 0
      ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSq))
      : 0;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

/** Pixel distance from a click to the nearest part of `wave`. */
function waveDistance(
  wave: DrawnCustomWave,
  px: number,
  py: number,
  width: number,
  height: number,
) {
  const { points } = wave;
  const count = points.length / 2;
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < count; index += 1) {
    const ax = (points[index * 2] ?? 0) * width;
    const ay = (points[index * 2 + 1] ?? 0) * height;
    if (wave.dots || count === 1 || index === count - 1) {
      best = Math.min(best, (px - ax) ** 2 + (py - ay) ** 2);
      continue;
    }
    const bx = (points[index * 2 + 2] ?? 0) * width;
    const by = (points[index * 2 + 3] ?? 0) * height;
    best = Math.min(best, segmentDistanceSq(px, py, ax, ay, bx, by));
  }
  return Math.sqrt(best);
}

/**
 * The wave or centre nearest a click at (px, py) on a `width` x `height`
 * canvas, if one is within reach; null when the click lands on neither.
 */
export function hitTestStage(
  layout: StageLayout | null,
  px: number,
  py: number,
  width: number,
  height: number,
): StageHit | null {
  if (!layout) return null;
  let hit: StageHit | null = null;
  for (const wave of layout.waves) {
    const distance = waveDistance(wave, px, py, width, height);
    if (distance <= WAVE_HIT_RADIUS && (!hit || distance < hit.distance)) {
      hit = { kind: 'wave', slot: wave.slot, distance };
    }
  }
  const centreDistance = Math.hypot(
    px - layout.centre.u * width,
    py - layout.centre.v * height,
  );
  if (
    centreDistance <= CENTRE_HIT_RADIUS &&
    (!hit || centreDistance < hit.distance)
  ) {
    hit = { kind: 'centre', distance: centreDistance };
  }
  return hit;
}
