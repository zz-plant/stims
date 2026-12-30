import { beforeEach, describe, expect, test } from 'bun:test';
import { GLIDE_CONTROLS } from '../../src/js/core/stage-link/protocol.ts';
import { ControlGlide } from '../../src/js/frontend/stage-link/control-glide.ts';

let now: number;
let step: (() => void) | null;
let fields: Record<string, number>;
let glide: ControlGlide;

/** Runs frames until `ms` have passed. */
function run(ms: number, onFrame = () => {}) {
  const until = now + ms;
  while (now < until) {
    now += 20;
    const next = step;
    step = null;
    next?.();
    onFrame();
  }
}

beforeEach(() => {
  now = 0;
  step = null;
  fields = { warp: 1, mesh_alpha: 0, zoom: 1 };
  glide = new ControlGlide({
    write: (field, value) => {
      fields[field] = value;
    },
    read: (field) => fields[field],
    now: () => now,
    requestFrame: (next) => {
      step = next;
      return 1;
    },
    cancelFrame: () => {
      step = null;
    },
  });
});

describe('gliding', () => {
  test('starts where the control is and lands where it was sent', () => {
    expect(glide.glide({ warp: 3 }, 2)).toEqual({ warp: 1 });
    run(1000);
    expect(fields.warp).toBeCloseTo(2, 1);
    run(1100);
    expect(fields.warp).toBe(3);
    expect(step).toBeNull();
  });

  test('a new glide picks up from mid-air', () => {
    glide.glide({ warp: 3 }, 2);
    run(1000);
    expect(glide.glide({ warp: 0.5 }, 1).warp).toBeCloseTo(2, 1);
  });

  test('a sway keeps going, slowly, and never leaves the range', () => {
    glide.glide({ tint_amount: 0.4 }, 1, { amount: 1, seconds: 4 });
    const { min, max } = GLIDE_CONTROLS.tint_amount;
    let turns = 0;
    let rising: boolean | null = null;
    let last = 0;
    run(12_000, () => {
      const value = fields.mesh_alpha ?? 0;
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(max);
      if (value !== last) {
        const up = value > last;
        if (rising !== null && up !== rising) turns += 1;
        rising = up;
      }
      last = value;
    });
    expect(turns).toBeLessThanOrEqual(6);
    expect(glide.swaying()).toEqual(['tint_amount']);
  });

  test('settling gives the preset its own values back and lets go', () => {
    glide.glide({ warp: 3 }, 1, { amount: 0.2, seconds: 4 });
    run(3000);
    glide.settle(1);
    run(1200);
    expect(fields.warp).toBe(1);
    expect(glide.positions()).toEqual({});
    expect(step).toBeNull();
  });

  test('another preset’s values are left alone', () => {
    glide.glide({ warp: 3 }, 5);
    run(500);
    glide.forget();
    fields.warp = 7;
    run(500);
    expect(fields.warp).toBe(7);
  });

  test('a scene brings back its controls and sends the others home', () => {
    glide.glide({ warp: 3 }, 1, { amount: 0.1, seconds: 8 });
    run(1200);
    const scene = glide.snapshot();
    glide.glide({ zoom: 1.1 }, 1);
    glide.glide({ warp: 0.5 }, 1, { amount: 0, seconds: 8 });
    run(1200);
    expect(glide.swaying()).toEqual([]);
    glide.restore(scene, 1);
    run(1200);
    expect(fields.zoom).toBe(1);
    expect(glide.positions().warp).toBe(3);
    expect(glide.swaying()).toEqual(['warp']);
  });
});
