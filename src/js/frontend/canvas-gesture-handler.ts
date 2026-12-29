export type GestureKind = 'pinch' | 'twist' | 'pan' | 'brush' | null;

export interface PointerPoint {
  id: number;
  x: number;
  y: number;
}

export interface GestureState {
  kind: GestureKind;
  zoomDelta: number;
  rotDelta: number;
  dx: number;
  dy: number;
  velocityX: number;
  velocityY: number;
  angularVelocity: number;
}

export interface GestureBounds {
  zoom: [number, number];
  rot: [number, number];
  dx: [number, number];
  dy: [number, number];
}

const DEFAULT_BOUNDS: GestureBounds = {
  zoom: [0.8, 1.2],
  rot: [-0.2, 0.2],
  dx: [-0.5, 0.5],
  dy: [-0.5, 0.5],
};

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

export function createGestureState(): GestureState {
  return {
    kind: null,
    zoomDelta: 0,
    rotDelta: 0,
    dx: 0,
    dy: 0,
    velocityX: 0,
    velocityY: 0,
    angularVelocity: 0,
  };
}

export function distance(a: PointerPoint, b: PointerPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function angle(a: PointerPoint, b: PointerPoint) {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

export interface TwoPointerGesture {
  kind: 'pinch' | 'twist';
  scale: number;
  rotation: number;
}

export function classifyTwoPointer(
  prev: { dist: number; ang: number } | null,
  curr: { dist: number; ang: number },
): TwoPointerGesture | null {
  if (!prev) return null;
  const scale = curr.dist / Math.max(1e-6, prev.dist);
  const rotation = curr.ang - prev.ang;
  if (Math.abs(rotation) > 0.05) return { kind: 'twist', scale, rotation };
  return { kind: 'pinch', scale, rotation };
}

export function applyPinch(
  state: GestureState,
  scale: number,
  bounds: GestureBounds = DEFAULT_BOUNDS,
) {
  const delta = (scale - 1) * 0.5;
  state.zoomDelta = clamp(
    state.zoomDelta + delta,
    bounds.zoom[0] - 1,
    bounds.zoom[1] - 1,
  );
  state.kind = 'pinch';
}

export function applyTwist(
  state: GestureState,
  rotation: number,
  bounds: GestureBounds = DEFAULT_BOUNDS,
) {
  const delta = rotation * 0.5;
  state.rotDelta = clamp(state.rotDelta + delta, bounds.rot[0], bounds.rot[1]);
  state.angularVelocity = state.rotDelta;
  state.kind = 'twist';
}

export function applyPan(
  state: GestureState,
  dx: number,
  dy: number,
  bounds: GestureBounds = DEFAULT_BOUNDS,
) {
  state.dx = clamp(state.dx + dx * 0.01, bounds.dx[0], bounds.dx[1]);
  state.dy = clamp(state.dy + dy * 0.01, bounds.dy[0], bounds.dy[1]);
  state.velocityX = dx * 0.01;
  state.velocityY = dy * 0.01;
  state.kind = 'pan';
}

export function stepInertia(state: GestureState, damping = 0.9) {
  state.velocityX *= damping;
  state.velocityY *= damping;
  state.angularVelocity *= damping;
  if (Math.abs(state.velocityX) < 1e-4) state.velocityX = 0;
  if (Math.abs(state.velocityY) < 1e-4) state.velocityY = 0;
  if (Math.abs(state.angularVelocity) < 1e-4) state.angularVelocity = 0;
}

export function resetGesture(state: GestureState) {
  state.kind = null;
  state.zoomDelta = 0;
  state.rotDelta = 0;
  state.dx = 0;
  state.dy = 0;
  state.velocityX = 0;
  state.velocityY = 0;
  state.angularVelocity = 0;
}

/**
 * What a brush stroke ties its quadrant to. Each is a per-pixel effect,
 * because only per-pixel code knows where on screen it runs (`x`, `y`).
 * A colour cycle is not here: per-pixel code can only move the picture
 * (zoom, rot, warp, dx, dy, sx, sy, cx, cy), never tint it, so colouring
 * one quadrant needs warp or composite shader code instead.
 */
export type BrushCoupling = 'bass' | 'ripple' | 'freeze';

/**
 * A per-pixel equation (the body of a `per_pixel_N=` line) that applies
 * `coupling` inside one screen quadrant and leaves the rest alone.
 *
 * Every write is a top-level assignment. An assignment nested inside
 * `if(...)` compiles, but the stage only builds its per-pixel warp mesh
 * for top-level writes, so the nested form did nothing on screen.
 */
export function brushEel(
  quadrant: 'tl' | 'tr' | 'bl' | 'br',
  coupling: BrushCoupling,
): string {
  const mask = quadrantCondition(quadrant);
  switch (coupling) {
    case 'bass':
      return `zoom = zoom + 0.08 * bass_att * ${mask};`;
    case 'ripple':
      return `warp = warp + 0.3 * bass_att * ${mask};`;
    case 'freeze':
      // Hold the quadrant still: no zoom, spin, ripple, drift or stretch.
      return [
        `zoom = if(${mask}, 1, zoom);`,
        `rot = if(${mask}, 0, rot);`,
        `warp = if(${mask}, 0, warp);`,
        `dx = if(${mask}, 0, dx);`,
        `dy = if(${mask}, 0, dy);`,
        `sx = if(${mask}, 1, sx);`,
        `sy = if(${mask}, 1, sy);`,
      ].join(' ');
  }
}

/** 1 inside the quadrant, else 0. MilkDrop's per-pixel y runs 0 at the top
 * to 1 at the bottom. The centre lines belong to no quadrant. */
function quadrantCondition(q: 'tl' | 'tr' | 'bl' | 'br'): string {
  switch (q) {
    case 'tl':
      return 'above(0.5 - x, 0) * above(0.5 - y, 0)';
    case 'tr':
      return 'above(x - 0.5, 0) * above(0.5 - y, 0)';
    case 'bl':
      return 'above(0.5 - x, 0) * above(y - 0.5, 0)';
    case 'br':
      return 'above(x - 0.5, 0) * above(y - 0.5, 0)';
  }
}

export function toEelDelta(state: GestureState): string[] {
  const lines: string[] = [];
  if (state.zoomDelta !== 0)
    lines.push(`zoom = zoom + ${state.zoomDelta.toFixed(3)};`);
  if (state.rotDelta !== 0)
    lines.push(`rot = rot + ${state.rotDelta.toFixed(3)};`);
  if (state.dx !== 0) lines.push(`dx = dx + ${state.dx.toFixed(3)};`);
  if (state.dy !== 0) lines.push(`dy = dy + ${state.dy.toFixed(3)};`);
  return lines;
}
