/**
 * Perceptual metrics (#1791) against synthetic fixtures whose true values
 * are known. Each fixture isolates one property, so a metric that moves for
 * the wrong reason fails here before it is ever run on a real scene.
 */
import { describe, expect, test } from 'bun:test';
import {
  abruptness,
  audioDependence,
  chromaticVolatility,
  edgeDensity,
  estimateFlow,
  flowMetrics,
  luminanceChangeRate,
  luminanceSpread,
  type MetricResult,
  meanLuminance,
  measureSequence,
  PERCEPTUAL_DIMENSIONS,
  type PerceptualCapture,
  persistence,
  recurrence,
  rmsContrast,
  spatialFineness,
  spectralEntropy,
  symmetry,
  toAnalysisSequence,
} from '../../src/js/core/perceptual-metrics.ts';

const SIZE = 128;

function linearToByte(c: number): number {
  const v = Math.min(1, Math.max(0, c));
  const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

/** A capture whose pixel at (x, y) and time t (seconds) is `rgb`, 0..1 sRGB. */
function capture(
  frames: number,
  fps: number,
  rgb: (x: number, y: number, t: number) => [number, number, number],
): PerceptualCapture {
  const deltaMs = 1000 / fps;
  const out: Uint8ClampedArray[] = [];
  for (let f = 0; f < frames; f += 1) {
    const t = (f * deltaMs) / 1000;
    const frame = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const [r, g, b] = rgb(x, y, t);
        const i = (y * SIZE + x) * 4;
        frame[i] = Math.round(r * 255);
        frame[i + 1] = Math.round(g * 255);
        frame[i + 2] = Math.round(b * 255);
        frame[i + 3] = 255;
      }
    }
    out.push(frame);
  }
  return { width: SIZE, height: SIZE, deltaMs, frames: out };
}

const grey = (v: number): [number, number, number] => [v, v, v];

/** Deterministic hash noise in 0..1. */
function noise(x: number, y: number, seed = 0): number {
  let h = Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(x, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35) ^ Math.imul(y, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 13), 0x165667b1);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** A smooth two-axis texture, so block matching has no aperture problem. */
function texture(x: number, y: number): number {
  return (
    0.5 +
    0.2 * Math.sin((2 * Math.PI * x) / 37) +
    0.2 * Math.sin((2 * Math.PI * y) / 29 + 0.7) +
    0.05 * Math.sin((2 * Math.PI * (x + y)) / 13)
  );
}

const value = (result: MetricResult): number => {
  if (result.status !== 'measured') {
    throw new Error(`expected a measurement, got unknown: ${result.reason}`);
  }
  return result.value;
};

const isUnknown = (result: MetricResult) => result.status === 'unknown';

const still = toAnalysisSequence(capture(30, 30, () => grey(0.5)));
/** Drifts right at 0.1 frame widths per second. */
const DRIFT_SPEED = 0.1;
const drift = toAnalysisSequence(
  capture(60, 30, (x, y, t) => grey(texture(x - DRIFT_SPEED * SIZE * t, y))),
);

describe('an empty capture', () => {
  test('is refused rather than measured', () => {
    expect(() =>
      toAnalysisSequence({
        width: SIZE,
        height: SIZE,
        deltaMs: 33,
        frames: [],
      }),
    ).toThrow('at least one frame');
  });
});

describe('a still grey frame', () => {
  test('measures zero change and zero edges, and leaves the rest unknown', () => {
    expect(value(meanLuminance(still))).toBeCloseTo(0.214, 2);
    expect(value(luminanceChangeRate(still))).toBe(0);
    expect(value(chromaticVolatility(still))).toBe(0);
    expect(value(edgeDensity(still))).toBe(0);
    expect(value(rmsContrast(still))).toBe(0);
    expect(value(luminanceSpread(still))).toBe(0);
    // No structure: these have nothing to measure, which is not 0.
    expect(isUnknown(spatialFineness(still))).toBe(true);
    expect(isUnknown(symmetry(still))).toBe(true);
    expect(isUnknown(spectralEntropy(still))).toBe(true);
    expect(isUnknown(abruptness(still))).toBe(true);
    expect(isUnknown(persistence(still))).toBe(true);
    expect(isUnknown(recurrence(still))).toBe(true);
    const flow = flowMetrics(estimateFlow(still));
    expect(isUnknown(flow.flowMagnitude)).toBe(true);
    expect(isUnknown(flow.flowCoherence)).toBe(true);
  });

  test('every unknown carries a reason', () => {
    for (const dimension of PERCEPTUAL_DIMENSIONS) {
      const result = measureSequence(still)[dimension];
      if (result.status === 'unknown') {
        expect(result.reason.length).toBeGreaterThan(10);
      }
    }
  });
});

describe('motion', () => {
  test('a uniform drift reads at its true speed, coherent and without rotation', () => {
    const flow = flowMetrics(estimateFlow(drift));
    expect(value(flow.flowMagnitude)).toBeGreaterThan(DRIFT_SPEED * 0.75);
    expect(value(flow.flowMagnitude)).toBeLessThan(DRIFT_SPEED * 1.25);
    expect(value(flow.flowCoherence)).toBeGreaterThan(0.9);
    expect(Math.abs(value(flow.flowRotation))).toBeLessThan(0.2);
  });

  test('a drift that reverses direction is still coherent at every instant', () => {
    // Out one second, back the next: the blocks always move together, so
    // reversing over time must not read as incoherent motion.
    const there = (t: number) => (t <= 1 ? t : 2 - t);
    const swing = toAnalysisSequence(
      capture(60, 30, (x, y, t) =>
        grey(texture(x - DRIFT_SPEED * SIZE * there(t), y)),
      ),
    );
    const flow = flowMetrics(estimateFlow(swing));
    expect(value(flow.flowMagnitude)).toBeGreaterThan(DRIFT_SPEED * 0.6);
    expect(value(flow.flowCoherence)).toBeGreaterThan(0.9);
  });

  test('a still texture is tracked and reads as still, with no direction', () => {
    const held = toAnalysisSequence(
      capture(30, 30, (x, y) => grey(texture(x, y))),
    );
    const flow = flowMetrics(estimateFlow(held));
    expect(value(flow.flowMagnitude)).toBeLessThan(0.002);
    expect(isUnknown(flow.flowCoherence)).toBe(true);
    expect(isUnknown(flow.flowRotation)).toBe(true);
  });

  test('a turning pattern reads as clockwise rotation with little net drift', () => {
    const omega = 0.6;
    const turning = toAnalysisSequence(
      capture(45, 30, (x, y, t) => {
        const dx = x - SIZE / 2;
        const dy = y - SIZE / 2;
        const angle = Math.atan2(dy, dx) - omega * t;
        const r = Math.hypot(dx, dy);
        return grey(0.5 + 0.25 * Math.sin(5 * angle) + 0.2 * Math.sin(r / 5));
      }),
    );
    const flow = flowMetrics(estimateFlow(turning));
    expect(value(flow.flowRotation)).toBeGreaterThan(0.5);
    expect(value(flow.flowCoherence)).toBeLessThan(0.3);
  });
});

describe('luminance and colour over time', () => {
  test('a 10 Hz full-field flicker changes fast with a single dominant rhythm', () => {
    const flicker = toAnalysisSequence(
      capture(120, 60, (_x, _y, t) => grey(Math.floor(t * 20) % 2 ? 1 : 0)),
    );
    expect(value(luminanceChangeRate(flicker))).toBeGreaterThan(5);
    expect(value(spectralEntropy(flicker))).toBeLessThan(0.3);
  });

  test('frame-by-frame noise spreads its change over every rate and persists for no time', () => {
    const static_ = toAnalysisSequence(
      capture(64, 30, (x, y, t) =>
        grey(noise(x >> 1, y >> 1, Math.round(t * 30))),
      ),
    );
    expect(value(spectralEntropy(static_))).toBeGreaterThan(0.75);
    const lasting = persistence(static_);
    expect(value(lasting)).toBeLessThanOrEqual(2 / 30 + 1e-9);
    expect(lasting.status === 'measured' && lasting.bound).toBeUndefined();
  });

  test('a pattern that never changes outlasts the capture: a lower bound, not a value', () => {
    const held = toAnalysisSequence(
      capture(30, 30, (x, y) => grey(texture(x, y))),
    );
    const lasting = persistence(held);
    expect(lasting.status === 'measured' && lasting.bound).toBe('atLeast');
    expect(value(lasting)).toBeGreaterThanOrEqual(0.5);
  });

  test('a hue cycle at constant luminance moves colour, not luminance', () => {
    const hue = toAnalysisSequence(
      capture(60, 30, (_x, _y, t) => {
        const phase = 2 * Math.PI * 0.5 * t;
        const dr = 0.15 * Math.cos(phase);
        const db = 0.15 * Math.sin(phase);
        const dg = -(0.2126 * dr + 0.0722 * db) / 0.7152;
        return [
          linearToByte(0.3 + dr) / 255,
          linearToByte(0.3 + dg) / 255,
          linearToByte(0.3 + db) / 255,
        ];
      }),
    );
    const colour = value(chromaticVolatility(hue));
    const light = value(luminanceChangeRate(hue));
    expect(colour).toBeGreaterThan(0.2);
    expect(light).toBeLessThan(colour / 10);
  });

  test('one cut is abrupt; the same total change spread evenly is not', () => {
    const cut = toAnalysisSequence(
      capture(60, 30, (x, y, t) => grey(t < 1 ? texture(x, y) : texture(y, x))),
    );
    expect(value(abruptness(cut))).toBeGreaterThan(0.8);
    expect(value(abruptness(drift))).toBeLessThan(0.2);
  });

  test('a cycling pattern recurs; noise does not', () => {
    const cycling = toAnalysisSequence(
      capture(90, 30, (x, y, t) =>
        grey(texture(x + 20 * Math.sin(2 * Math.PI * t), y)),
      ),
    );
    expect(value(recurrence(cycling))).toBeGreaterThan(0.9);
    const random = toAnalysisSequence(
      capture(90, 30, (x, y, t) =>
        grey(noise(x >> 1, y >> 1, Math.round(t * 30))),
      ),
    );
    expect(value(recurrence(random))).toBeLessThan(0.2);
  });
});

describe('space', () => {
  test('a mirrored pattern is symmetric; noise is not', () => {
    const mirrored = toAnalysisSequence(
      capture(1, 30, (x, y) =>
        grey(noise(Math.min(x, SIZE - 1 - x) >> 1, y >> 1)),
      ),
    );
    const random = toAnalysisSequence(
      capture(1, 30, (x, y) => grey(noise(x >> 1, y >> 1, 3))),
    );
    expect(value(symmetry(mirrored))).toBeGreaterThan(0.9);
    expect(value(symmetry(random))).toBeLessThan(0.2);
  });

  test('fine texture reads finer than broad soft shapes', () => {
    const fine = toAnalysisSequence(
      capture(1, 30, (x, y) => grey((x >> 1) % 2 === (y >> 1) % 2 ? 0.8 : 0.2)),
    );
    const broad = toAnalysisSequence(
      capture(1, 30, (x, y) =>
        grey(
          0.5 +
            0.4 *
              Math.sin((2 * Math.PI * x) / SIZE) *
              Math.cos((2 * Math.PI * y) / SIZE),
        ),
      ),
    );
    expect(value(spatialFineness(fine))).toBeGreaterThan(0.8);
    expect(value(spatialFineness(broad))).toBeLessThan(0.45);
    expect(value(edgeDensity(fine))).toBeGreaterThan(value(edgeDensity(broad)));
  });

  test('detail and speed are independent dimensions, not one scale', () => {
    // Fine texture moving slowly, and broad shapes moving fast: neither is
    // "more" overall, and no single number should say otherwise.
    const detailedSlow = toAnalysisSequence(
      capture(45, 30, (x, y, t) => {
        const u = x - 0.05 * SIZE * t;
        return grey(
          0.5 +
            0.2 * Math.sin((2 * Math.PI * u) / 12) +
            0.2 * Math.sin((2 * Math.PI * y) / 14 + 0.4),
        );
      }),
    );
    const broadFast = toAnalysisSequence(
      capture(45, 30, (x, y, t) => {
        const u = x - 0.5 * SIZE * t;
        return grey(
          0.5 +
            0.2 * Math.sin((2 * Math.PI * u) / 128) +
            0.2 * Math.sin((2 * Math.PI * y) / 106 + 0.4),
        );
      }),
    );
    expect(value(edgeDensity(detailedSlow))).toBeGreaterThan(
      value(edgeDensity(broadFast)),
    );
    expect(value(spatialFineness(detailedSlow))).toBeGreaterThan(
      value(spatialFineness(broadFast)),
    );
    const slow = flowMetrics(estimateFlow(detailedSlow)).flowMagnitude;
    const fast = flowMetrics(estimateFlow(broadFast)).flowMagnitude;
    expect(value(fast)).toBeGreaterThan(value(slow) * 4);
  });
});

describe('audio dependence', () => {
  test('needs a paired silent capture', () => {
    expect(isUnknown(audioDependence(drift, null))).toBe(true);
  });

  test('reads 0 when audio changes nothing and 1 when only audio moves the scene', () => {
    expect(value(audioDependence(drift, drift))).toBe(0);
    const heldTexture = toAnalysisSequence(
      capture(60, 30, (x, y) => grey(texture(x, y))),
    );
    expect(value(audioDependence(drift, heldTexture))).toBe(1);
  });
});

describe('repeatability', () => {
  test('the same frames always measure the same', () => {
    expect(measureSequence(drift)).toEqual(measureSequence(drift));
  });

  test('two captures differing only in sensor noise agree closely', () => {
    const noisy = (seed: number) =>
      toAnalysisSequence(
        capture(60, 30, (x, y, t) =>
          grey(
            texture(x - DRIFT_SPEED * SIZE * t, y) +
              0.02 * (noise(x, y, seed + Math.round(t * 30)) - 0.5),
          ),
        ),
      );
    const a = measureSequence(noisy(1));
    const b = measureSequence(noisy(2));
    for (const dimension of [
      'meanLuminance',
      'rmsContrast',
      'luminanceChangeRate',
      'flowMagnitude',
      'flowCoherence',
      'symmetry',
    ] as const) {
      const delta = Math.abs(value(a[dimension]) - value(b[dimension]));
      expect(delta).toBeLessThan(0.02);
    }
  });
});
