/**
 * Pure perceptual metrics over a captured frame sequence (#1791).
 *
 * Each metric describes one property of what was on screen, in its own
 * units, and none is folded into another: there is deliberately no
 * composite "calm" or "comfort" score, because how a combination of these
 * feels differs between people and nothing here has been tested on anyone.
 * The metrics are instruments, validated against synthetic fixtures whose
 * true values are known (tests/unit/perceptual-metrics.test.ts).
 *
 * A metric that the frames can't support says so. A flat grey frame has an
 * edge density of 0, which is a measurement; it has no spatial frequency or
 * symmetry at all, which is `unknown` with a reason, never 0. Consumers must
 * keep that distinction (see perceptual-evidence.ts).
 *
 * Flash is not measured here. Flash classification belongs to `flash-guard`
 * so that the audit, the catalog filter and the live governor share one
 * definition; perceptual-evidence.ts records flash-guard's analysis beside
 * these metrics.
 *
 * Frames are reduced first to a small analysis grid (at most
 * ANALYSIS_GRID_WIDTH samples across) of WCAG relative luminance and a
 * simple opponent chroma pair. That keeps every metric cheap enough to run
 * on several hundred frames and makes the results independent of capture
 * resolution above the grid.
 */

/** RGBA, 8 bits per channel, rows top to bottom. */
export type PerceptualRgbaFrame = Uint8Array | Uint8ClampedArray;

export interface PerceptualCapture {
  width: number;
  height: number;
  /** Milliseconds between consecutive frames. */
  deltaMs: number;
  frames: readonly PerceptualRgbaFrame[];
}

/** One frame on the analysis grid. */
export interface AnalysisFrame {
  width: number;
  height: number;
  /** Relative luminance, 0..1. */
  luminance: Float32Array;
  /** Red-green opponent channel of linear RGB, -1..1. */
  chromaA: Float32Array;
  /** Yellow-blue opponent channel of linear RGB, -1..1. */
  chromaB: Float32Array;
}

export interface AnalysisSequence {
  frames: AnalysisFrame[];
  /** Seconds between consecutive frames. */
  dt: number;
}

export type MetricResult =
  | {
      status: 'measured';
      value: number;
      /**
       * Set when the true value is at least `value`: the property outlasted
       * the capture (persistence of a scene that never changed enough).
       */
      bound?: 'atLeast';
    }
  | { status: 'unknown'; reason: string };

export const ANALYSIS_GRID_WIDTH = 64;

/** Below this, a frame or block has no structure worth measuring. */
const FLAT_VARIANCE = 1e-6;
const TINY = 1e-9;

const measured = (value: number, bound?: 'atLeast'): MetricResult =>
  bound ? { status: 'measured', value, bound } : { status: 'measured', value };
const unknown = (reason: string): MetricResult => ({
  status: 'unknown',
  reason,
});

const SRGB_TO_LINEAR = (() => {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    table[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return table;
})();

/**
 * Box-downsample one RGBA frame onto the analysis grid. Luminance uses the
 * WCAG relative-luminance weights; chroma is a plain opponent pair of the
 * same linear RGB, enough to see hue and saturation change without
 * claiming to model colour appearance.
 */
export function toAnalysisFrame(
  rgba: PerceptualRgbaFrame,
  width: number,
  height: number,
  gridWidth = ANALYSIS_GRID_WIDTH,
): AnalysisFrame {
  if (rgba.length !== width * height * 4) {
    throw new Error(
      `Frame has ${rgba.length} bytes; ${width}x${height} RGBA needs ${width * height * 4}.`,
    );
  }
  const gw = Math.max(1, Math.min(gridWidth, width));
  const gh = Math.max(1, Math.round((gw * height) / width));
  const luminance = new Float32Array(gw * gh);
  const chromaA = new Float32Array(gw * gh);
  const chromaB = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy += 1) {
    const y0 = Math.floor((gy * height) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx += 1) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        let p = (y * width + x0) * 4;
        for (let x = x0; x < x1; x += 1) {
          r += SRGB_TO_LINEAR[rgba[p] ?? 0] ?? 0;
          g += SRGB_TO_LINEAR[rgba[p + 1] ?? 0] ?? 0;
          b += SRGB_TO_LINEAR[rgba[p + 2] ?? 0] ?? 0;
          n += 1;
          p += 4;
        }
      }
      r /= n;
      g /= n;
      b /= n;
      const i = gy * gw + gx;
      luminance[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      chromaA[i] = r - g;
      chromaB[i] = (r + g) / 2 - b;
    }
  }
  return { width: gw, height: gh, luminance, chromaA, chromaB };
}

export function toAnalysisSequence(
  capture: PerceptualCapture,
  gridWidth = ANALYSIS_GRID_WIDTH,
): AnalysisSequence {
  if (!(capture.deltaMs > 0)) {
    throw new Error('A capture needs a positive frame interval.');
  }
  // An empty capture has nothing to measure, and its flash analysis would
  // report "no flashing" without having seen a frame.
  if (capture.frames.length === 0) {
    throw new Error('A capture needs at least one frame.');
  }
  return {
    frames: capture.frames.map((frame) =>
      toAnalysisFrame(frame, capture.width, capture.height, gridWidth),
    ),
    dt: capture.deltaMs / 1000,
  };
}

function mean(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] ?? 0;
  return values.length > 0 ? sum / values.length : 0;
}

function variance(values: ArrayLike<number>): number {
  const m = mean(values);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const d = (values[i] ?? 0) - m;
    sum += d * d;
  }
  return values.length > 0 ? sum / values.length : 0;
}

function correlation(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const da = (a[i] ?? 0) - ma;
    const db = (b[i] ?? 0) - mb;
    ab += da * db;
    aa += da * da;
    bb += db * db;
  }
  return aa > TINY && bb > TINY ? ab / Math.sqrt(aa * bb) : Number.NaN;
}

function quantile(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) return 0;
  const position = (sorted.length - 1) * q;
  const lo = Math.floor(position);
  const hi = Math.ceil(position);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? 0;
  return a + (b - a) * (position - lo);
}

function needsFrames(seq: AnalysisSequence, count: number): string | null {
  return seq.frames.length >= count
    ? null
    : `Needs at least ${count} frames; the capture has ${seq.frames.length}.`;
}

// ---------------------------------------------------------------------------
// Luminance

/** Mean relative luminance over every sample of every frame, 0..1. */
export function meanLuminance(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  return measured(mean(seq.frames.map((frame) => mean(frame.luminance))));
}

/**
 * Spread of the luminance distribution: the 95th minus the 5th percentile
 * of all samples, 0..1. A dim scene with a few bright points has a small
 * spread; a high-contrast pattern a large one.
 */
export function luminanceSpread(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  const total = seq.frames.reduce((n, frame) => n + frame.luminance.length, 0);
  const all = new Float32Array(total);
  let offset = 0;
  for (const frame of seq.frames) {
    all.set(frame.luminance, offset);
    offset += frame.luminance.length;
  }
  all.sort();
  return measured(quantile(all, 0.95) - quantile(all, 0.05));
}

/**
 * RMS contrast: the standard deviation of luminance within a frame,
 * averaged over frames, 0..0.5.
 */
export function rmsContrast(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  return measured(
    mean(seq.frames.map((frame) => Math.sqrt(variance(frame.luminance)))),
  );
}

function meanAbsChange(
  a: Float32Array,
  b: Float32Array,
  c?: Float32Array,
  d?: Float32Array,
): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = (b[i] ?? 0) - (a[i] ?? 0);
    if (c && d) {
      const y = (d[i] ?? 0) - (c[i] ?? 0);
      sum += Math.sqrt(x * x + y * y);
    } else {
      sum += Math.abs(x);
    }
  }
  return a.length > 0 ? sum / a.length : 0;
}

/** Per-transition mean absolute luminance change, one value per frame pair. */
function luminanceChanges(seq: AnalysisSequence): number[] {
  const changes: number[] = [];
  for (let t = 1; t < seq.frames.length; t += 1) {
    const prev = seq.frames[t - 1] as AnalysisFrame;
    const next = seq.frames[t] as AnalysisFrame;
    changes.push(meanAbsChange(prev.luminance, next.luminance));
  }
  return changes;
}

/**
 * Temporal luminance derivative: mean absolute change per sample per
 * second. 0 for a still image.
 */
export function luminanceChangeRate(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 2);
  if (missing) return unknown(missing);
  return measured(mean(luminanceChanges(seq)) / seq.dt);
}

/**
 * Chromatic volatility: mean change of the opponent chroma pair per sample
 * per second. A hue cycle at constant luminance moves this and leaves
 * luminanceChangeRate near 0.
 */
export function chromaticVolatility(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 2);
  if (missing) return unknown(missing);
  let sum = 0;
  for (let t = 1; t < seq.frames.length; t += 1) {
    const prev = seq.frames[t - 1] as AnalysisFrame;
    const next = seq.frames[t] as AnalysisFrame;
    sum += meanAbsChange(
      prev.chromaA,
      next.chromaA,
      prev.chromaB,
      next.chromaB,
    );
  }
  return measured(sum / (seq.frames.length - 1) / seq.dt);
}

// ---------------------------------------------------------------------------
// Space

function boxDown(
  values: Float32Array,
  width: number,
  height: number,
  factor: number,
): { values: Float32Array; width: number; height: number } {
  const w = Math.max(1, Math.floor(width / factor));
  const h = Math.max(1, Math.floor(height / factor));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      let n = 0;
      for (let dy = 0; dy < factor; dy += 1) {
        for (let dx = 0; dx < factor; dx += 1) {
          const sx = x * factor + dx;
          const sy = y * factor + dy;
          if (sx < width && sy < height) {
            sum += values[sy * width + sx] ?? 0;
            n += 1;
          }
        }
      }
      out[y * w + x] = n > 0 ? sum / n : 0;
    }
  }
  return { values: out, width: w, height: h };
}

/**
 * Mean squared gradient, in luminance per grid sample of the full-resolution
 * grid (so a smooth ramp reads the same at every scale).
 */
function gradientEnergy(
  values: Float32Array,
  width: number,
  height: number,
  spacing: number,
): number {
  if (width < 2 || height < 2) return 0;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const v = values[y * width + x] ?? 0;
      const gx = ((values[y * width + x + 1] ?? 0) - v) / spacing;
      const gy = ((values[(y + 1) * width + x] ?? 0) - v) / spacing;
      sum += gx * gx + gy * gy;
      n += 1;
    }
  }
  return n > 0 ? sum / n : 0;
}

/** Threshold on luminance change between neighbouring samples for an edge. */
export const EDGE_THRESHOLD = 0.05;

/**
 * Edge density: the fraction of neighbouring-sample pairs whose luminance
 * differs by more than EDGE_THRESHOLD, averaged over frames, 0..1. A flat
 * frame measures 0.
 */
export function edgeDensity(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  let total = 0;
  for (const frame of seq.frames) {
    const { width, height, luminance } = frame;
    let edges = 0;
    let pairs = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const v = luminance[y * width + x] ?? 0;
        if (x + 1 < width) {
          pairs += 1;
          if (
            Math.abs((luminance[y * width + x + 1] ?? 0) - v) > EDGE_THRESHOLD
          )
            edges += 1;
        }
        if (y + 1 < height) {
          pairs += 1;
          if (
            Math.abs((luminance[(y + 1) * width + x] ?? 0) - v) > EDGE_THRESHOLD
          )
            edges += 1;
        }
      }
    }
    total += pairs > 0 ? edges / pairs : 0;
  }
  return measured(total / seq.frames.length);
}

const SPATIAL_SCALES = [1, 2, 4] as const;

/**
 * Spatial fineness: the share of gradient energy at the finest of three
 * scales (1, 2 and 4 grid samples), 0..1. Fine texture reads near 1, broad
 * soft shapes near 0, and structure spread evenly across scales near 1/3.
 * A frame with no structure has no spatial frequency: unknown, not 0.
 */
export function spatialFineness(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  const shares: number[] = [];
  for (const frame of seq.frames) {
    const energies = SPATIAL_SCALES.map((scale) => {
      const down =
        scale === 1
          ? {
              values: frame.luminance,
              width: frame.width,
              height: frame.height,
            }
          : boxDown(frame.luminance, frame.width, frame.height, scale);
      return gradientEnergy(down.values, down.width, down.height, scale);
    });
    const total = energies.reduce((a, b) => a + b, 0);
    if (total > FLAT_VARIANCE) shares.push((energies[0] ?? 0) / total);
  }
  if (shares.length === 0) {
    return unknown('No frame has spatial structure to measure.');
  }
  return measured(mean(shares));
}

function transformed(
  frame: AnalysisFrame,
  kind: 'mirrorX' | 'mirrorY' | 'rotate180',
): Float32Array {
  const { width, height, luminance } = frame;
  const out = new Float32Array(luminance.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = kind === 'mirrorY' ? x : width - 1 - x;
      const sy = kind === 'mirrorX' ? y : height - 1 - y;
      out[y * width + x] = luminance[sy * width + sx] ?? 0;
    }
  }
  return out;
}

export const SYMMETRY_KINDS = ['mirrorX', 'mirrorY', 'rotate180'] as const;
export type SymmetryKind = (typeof SYMMETRY_KINDS)[number];

/**
 * Symmetry: the strongest correlation, 0..1, between a frame and its
 * left-right mirror, top-bottom mirror or half-turn, averaged over frames.
 * Negative correlations count as 0. A flat frame has no pattern to be
 * symmetric: unknown.
 */
export function symmetry(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 1);
  if (missing) return unknown(missing);
  const scores: number[] = [];
  for (const frame of seq.frames) {
    if (variance(frame.luminance) <= FLAT_VARIANCE) continue;
    let best = 0;
    for (const kind of SYMMETRY_KINDS) {
      const r = correlation(frame.luminance, transformed(frame, kind));
      if (Number.isFinite(r)) best = Math.max(best, r);
    }
    scores.push(best);
  }
  if (scores.length === 0) {
    return unknown('No frame has a pattern to compare with its mirror.');
  }
  return measured(mean(scores));
}

// ---------------------------------------------------------------------------
// Motion

const FLOW_BLOCK = 8;
const FLOW_RADIUS = 6;
/** Frames are compared this far apart, so slow drift moves a measurable step. */
const FLOW_STRIDE_SECONDS = 0.1;

export interface FlowField {
  /** Mean speed, frame widths per second. */
  magnitude: number;
  /** |mean vector| / mean |vector|: 1 when everything moves together. */
  coherence: number;
  /**
   * Tangential share of motion about the frame centre, -1..1. Positive is
   * clockwise on screen.
   */
  rotation: number;
  /** Share of blocks with enough texture to track. */
  trackedShare: number;
}

function blockSad(
  a: Float32Array,
  b: Float32Array,
  width: number,
  bx: number,
  by: number,
  dx: number,
  dy: number,
): number {
  let sum = 0;
  for (let y = 0; y < FLOW_BLOCK; y += 1) {
    for (let x = 0; x < FLOW_BLOCK; x += 1) {
      sum += Math.abs(
        (a[(by + y) * width + bx + x] ?? 0) -
          (b[(by + y + dy) * width + bx + x + dx] ?? 0),
      );
    }
  }
  return sum;
}

/** Parabolic refinement of the best integer offset along one axis. */
function subSample(left: number, centre: number, right: number): number {
  const denominator = left - 2 * centre + right;
  if (!(denominator > TINY)) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denominator));
}

/**
 * Block-matching flow between frames FLOW_STRIDE_SECONDS apart, with
 * parabolic sub-sample refinement. Blocks without texture are skipped
 * rather than read as still. Null when too few blocks could be tracked.
 */
export function estimateFlow(seq: AnalysisSequence): FlowField | null {
  const stride = Math.max(1, Math.round(FLOW_STRIDE_SECONDS / seq.dt));
  if (seq.frames.length <= stride) return null;
  const first = seq.frames[0] as AnalysisFrame;
  const { width, height } = first;
  const margin = FLOW_RADIUS + 1;
  const blocks: Array<{ x: number; y: number }> = [];
  for (let y = margin; y + FLOW_BLOCK + margin <= height; y += FLOW_BLOCK) {
    for (let x = margin; x + FLOW_BLOCK + margin <= width; x += FLOW_BLOCK) {
      blocks.push({ x, y });
    }
  }
  if (blocks.length === 0) return null;
  const cx = width / 2;
  const cy = height / 2;
  let sumAligned = 0;
  let sumSpeed = 0;
  let sumTangential = 0;
  let sumRadialSpeed = 0;
  let tracked = 0;
  let considered = 0;
  for (let t = stride; t < seq.frames.length; t += stride) {
    const a = (seq.frames[t - stride] as AnalysisFrame).luminance;
    const b = (seq.frames[t] as AnalysisFrame).luminance;
    // Coherence is spatial: whether the blocks move together at one instant.
    // It is summed per frame pair, so a scene that reverses direction over
    // time still reads as coherent.
    let pairVx = 0;
    let pairVy = 0;
    for (const block of blocks) {
      considered += 1;
      let blockMean = 0;
      for (let y = 0; y < FLOW_BLOCK; y += 1) {
        for (let x = 0; x < FLOW_BLOCK; x += 1) {
          blockMean += a[(block.y + y) * width + block.x + x] ?? 0;
        }
      }
      blockMean /= FLOW_BLOCK * FLOW_BLOCK;
      let blockVar = 0;
      for (let y = 0; y < FLOW_BLOCK; y += 1) {
        for (let x = 0; x < FLOW_BLOCK; x += 1) {
          const d = (a[(block.y + y) * width + block.x + x] ?? 0) - blockMean;
          blockVar += d * d;
        }
      }
      if (blockVar / (FLOW_BLOCK * FLOW_BLOCK) <= 1e-4) continue;
      let best = Number.POSITIVE_INFINITY;
      let bestDx = 0;
      let bestDy = 0;
      for (let dy = -FLOW_RADIUS; dy <= FLOW_RADIUS; dy += 1) {
        for (let dx = -FLOW_RADIUS; dx <= FLOW_RADIUS; dx += 1) {
          const sad = blockSad(a, b, width, block.x, block.y, dx, dy);
          // Prefer the smaller offset on ties, so a still block reads still.
          if (
            sad < best - TINY ||
            (Math.abs(sad - best) <= TINY &&
              Math.abs(dx) + Math.abs(dy) < Math.abs(bestDx) + Math.abs(bestDy))
          ) {
            best = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      let vx = bestDx;
      let vy = bestDy;
      // An exact match needs no refinement; the parabola through an
      // asymmetric texture's neighbours would only add a bias.
      const exact = best <= TINY;
      if (!exact && Math.abs(bestDx) < FLOW_RADIUS) {
        vx += subSample(
          blockSad(a, b, width, block.x, block.y, bestDx - 1, bestDy),
          best,
          blockSad(a, b, width, block.x, block.y, bestDx + 1, bestDy),
        );
      }
      if (!exact && Math.abs(bestDy) < FLOW_RADIUS) {
        vy += subSample(
          blockSad(a, b, width, block.x, block.y, bestDx, bestDy - 1),
          best,
          blockSad(a, b, width, block.x, block.y, bestDx, bestDy + 1),
        );
      }
      tracked += 1;
      const speed = Math.hypot(vx, vy);
      pairVx += vx;
      pairVy += vy;
      sumSpeed += speed;
      const rx = block.x + FLOW_BLOCK / 2 - cx;
      const ry = block.y + FLOW_BLOCK / 2 - cy;
      const r = Math.hypot(rx, ry);
      if (r > TINY) {
        sumTangential += (rx * vy - ry * vx) / r;
        sumRadialSpeed += speed;
      }
    }
    sumAligned += Math.hypot(pairVx, pairVy);
  }
  if (considered === 0) return null;
  const trackedShare = tracked / considered;
  if (tracked === 0 || trackedShare < 0.25) return null;
  const secondsPerStep = stride * seq.dt;
  return {
    magnitude: sumSpeed / tracked / width / secondsPerStep,
    coherence: sumSpeed > TINY ? sumAligned / sumSpeed : 0,
    rotation: sumRadialSpeed > TINY ? sumTangential / sumRadialSpeed : 0,
    trackedShare,
  };
}

/** Below this speed (frame widths per second) direction is not meaningful. */
const STILL_SPEED = 0.002;

const UNTRACKED = 'Too little texture, or too few frames, to track motion.';
const DIRECTIONLESS = 'Nothing moves, so motion has no direction.';

/** The three motion metrics from one flow estimate. */
export function flowMetrics(flow: FlowField | null): {
  flowMagnitude: MetricResult;
  flowCoherence: MetricResult;
  flowRotation: MetricResult;
} {
  if (!flow) {
    return {
      flowMagnitude: unknown(UNTRACKED),
      flowCoherence: unknown(UNTRACKED),
      flowRotation: unknown(UNTRACKED),
    };
  }
  const still = flow.magnitude < STILL_SPEED;
  return {
    flowMagnitude: measured(flow.magnitude),
    flowCoherence: still ? unknown(DIRECTIONLESS) : measured(flow.coherence),
    flowRotation: still ? unknown(DIRECTIONLESS) : measured(flow.rotation),
  };
}

// ---------------------------------------------------------------------------
// Time

/** Lags shorter than this are continuity, not recurrence. */
const MIN_RECURRENCE_SECONDS = 0.25;

/**
 * Recurrence: how closely the scene returns to an earlier state, 0..1. For
 * each lag of at least MIN_RECURRENCE_SECONDS and at most half the capture,
 * the mean correlation between frames that far apart; the strongest lag
 * wins. A rotating or cycling pattern reads near 1, an evolving one lower.
 */
export function recurrence(seq: AnalysisSequence): MetricResult {
  const minLag = Math.max(1, Math.ceil(MIN_RECURRENCE_SECONDS / seq.dt));
  const maxLag = Math.floor(seq.frames.length / 2);
  if (maxLag < minLag) {
    return unknown(
      `Needs at least ${2 * minLag} frames to look for a return; the capture has ${seq.frames.length}.`,
    );
  }
  // Compare a bounded number of pairs per lag so long captures stay cheap.
  const pairStep = Math.max(1, Math.floor(seq.frames.length / 48));
  let best = Number.NEGATIVE_INFINITY;
  let any = false;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    let n = 0;
    for (let t = 0; t + lag < seq.frames.length; t += pairStep) {
      const r = correlation(
        (seq.frames[t] as AnalysisFrame).luminance,
        (seq.frames[t + lag] as AnalysisFrame).luminance,
      );
      if (Number.isFinite(r)) {
        sum += r;
        n += 1;
      }
    }
    if (n > 0) {
      any = true;
      best = Math.max(best, sum / n);
    }
  }
  if (!any) return unknown('No frame has a pattern to compare over time.');
  return measured(Math.max(0, best));
}

/**
 * Spectral entropy of the frame-mean luminance over time, 0..1: 0 for a
 * single steady rhythm, 1 for change spread evenly over every rate (noise).
 * A scene whose overall brightness never changes has no spectrum: unknown.
 */
export function spectralEntropy(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 8);
  if (missing) return unknown(missing);
  const series = seq.frames.map((frame) => mean(frame.luminance));
  const n = series.length;
  // Remove the mean and the linear trend, so a slow fade is not "power".
  const xMean = (n - 1) / 2;
  const yMean = mean(series);
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (i - xMean) * ((series[i] ?? 0) - yMean);
    sxx += (i - xMean) * (i - xMean);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const detrended = series.map((y, i) => y - yMean - slope * (i - xMean));
  const power: number[] = [];
  for (let k = 1; k <= Math.floor(n / 2); k += 1) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i += 1) {
      const angle = (2 * Math.PI * k * i) / n;
      re += (detrended[i] ?? 0) * Math.cos(angle);
      im -= (detrended[i] ?? 0) * Math.sin(angle);
    }
    power.push(re * re + im * im);
  }
  const total = power.reduce((a, b) => a + b, 0);
  if (!(total > 1e-8 * n * n) || power.length < 2) {
    return unknown('Overall brightness does not change over time.');
  }
  let entropy = 0;
  for (const p of power) {
    const share = p / total;
    if (share > 0) entropy -= share * Math.log(share);
  }
  return measured(entropy / Math.log(power.length));
}

/** The share of transitions counted as the biggest ones. */
const ABRUPT_TOP_SHARE = 0.05;

/**
 * Abruptness: how much of the scene's total change happens in its biggest
 * few transitions (the top 5%), rescaled so evenly spread change reads 0
 * and change concentrated in a single cut reads near 1. A scene that never
 * changes has nothing to be abrupt about: unknown.
 */
export function abruptness(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 3);
  if (missing) return unknown(missing);
  const changes = luminanceChanges(seq);
  const total = changes.reduce((a, b) => a + b, 0);
  if (!(total > 1e-6 * changes.length)) {
    return unknown('Nothing changes, so no change is abrupt.');
  }
  const k = Math.max(1, Math.ceil(changes.length * ABRUPT_TOP_SHARE));
  const top = [...changes]
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((a, b) => a + b, 0);
  const even = k / changes.length;
  if (even >= 1) return unknown('Too few frames to tell a cut from drift.');
  return measured(Math.max(0, (top / total - even) / (1 - even)));
}

/**
 * Persistence: seconds until the frame correlates less than 0.5 with
 * itself, averaged over starting frames. Patterns that hold for the whole
 * capture report the capture's length as a lower bound (`atLeast`).
 */
export function persistence(seq: AnalysisSequence): MetricResult {
  const missing = needsFrames(seq, 2);
  if (missing) return unknown(missing);
  const n = seq.frames.length;
  // Start only in the first half, so every start has at least half the
  // capture to run before it is cut off.
  const lastStart = Math.max(0, Math.floor((n - 1) / 2));
  const startStep = Math.max(1, Math.floor(n / 16));
  const lifetimes: number[] = [];
  let censored = false;
  for (let start = 0; start <= lastStart; start += startStep) {
    const origin = (seq.frames[start] as AnalysisFrame).luminance;
    if (variance(origin) <= FLAT_VARIANCE) continue;
    let lifetime: number | null = null;
    for (let t = start + 1; t < n; t += 1) {
      const r = correlation(origin, (seq.frames[t] as AnalysisFrame).luminance);
      if (!(r >= 0.5)) {
        lifetime = (t - start) * seq.dt;
        break;
      }
    }
    if (lifetime === null) {
      censored = true;
      lifetime = (n - 1 - start) * seq.dt;
    }
    lifetimes.push(lifetime);
  }
  if (lifetimes.length === 0) {
    return unknown('No frame has a pattern whose persistence could be timed.');
  }
  // A cut-off lifetime is a lower bound, so their mean is one too.
  return censored
    ? measured(mean(lifetimes), 'atLeast')
    : measured(mean(lifetimes));
}

/**
 * Audio dependence, 0..1, from two captures of the same scene, seed and
 * duration: one driven by the synthetic audio signal, one silent. It is the
 * relative difference in luminance change rate. A single capture can't
 * measure it: unknown.
 */
export function audioDependence(
  withAudio: AnalysisSequence,
  silent: AnalysisSequence | null,
): MetricResult {
  if (!silent) {
    return unknown('Needs a paired silent capture of the same scene and seed.');
  }
  const a = luminanceChangeRate(withAudio);
  const s = luminanceChangeRate(silent);
  if (a.status !== 'measured' || s.status !== 'measured') {
    return unknown('One of the paired captures is too short.');
  }
  const larger = Math.max(a.value, s.value);
  if (!(larger > 1e-6)) {
    return unknown('Neither capture changes, with or without audio.');
  }
  return measured(Math.abs(a.value - s.value) / larger);
}

// ---------------------------------------------------------------------------
// All of them

/**
 * The independent dimensions, in report order. Each is its own axis: there
 * is no weighting between them and no combined score.
 */
export const PERCEPTUAL_DIMENSIONS = [
  'meanLuminance',
  'luminanceSpread',
  'rmsContrast',
  'luminanceChangeRate',
  'chromaticVolatility',
  'edgeDensity',
  'spatialFineness',
  'symmetry',
  'flowMagnitude',
  'flowCoherence',
  'flowRotation',
  'recurrence',
  'spectralEntropy',
  'abruptness',
  'persistence',
  'audioDependence',
] as const;

export type PerceptualDimension = (typeof PERCEPTUAL_DIMENSIONS)[number];

/** Every dimension for one sequence (and its silent pair, if any). */
export function measureSequence(
  seq: AnalysisSequence,
  silent: AnalysisSequence | null = null,
): Record<PerceptualDimension, MetricResult> {
  return {
    meanLuminance: meanLuminance(seq),
    luminanceSpread: luminanceSpread(seq),
    rmsContrast: rmsContrast(seq),
    luminanceChangeRate: luminanceChangeRate(seq),
    chromaticVolatility: chromaticVolatility(seq),
    edgeDensity: edgeDensity(seq),
    spatialFineness: spatialFineness(seq),
    symmetry: symmetry(seq),
    ...flowMetrics(estimateFlow(seq)),
    recurrence: recurrence(seq),
    spectralEntropy: spectralEntropy(seq),
    abruptness: abruptness(seq),
    persistence: persistence(seq),
    audioDependence: audioDependence(seq, silent),
  };
}
