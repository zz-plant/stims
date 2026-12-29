/**
 * Runtime session helpers: snapshotting the frame state a crossfade draws
 * from (including reusable clone buffers), estimating blend workload, and
 * deciding whether a transition may blend. Leaves transition timing to the
 * transition controller and preset switching to the runtime.
 */
import type {
  MilkdropBlendState,
  MilkdropCatalogEntry,
  MilkdropColor,
  MilkdropFrameState,
  MilkdropMotionVectorVisual,
  MilkdropProceduralCustomWaveVisual,
  MilkdropProceduralWaveVisual,
  MilkdropWaveVisual,
} from '../types';

function cloneColor(color: MilkdropColor): MilkdropColor {
  return { r: color.r, g: color.g, b: color.b, a: color.a };
}

function copyColorInto(dst: MilkdropColor, src: MilkdropColor): MilkdropColor {
  dst.r = src.r;
  dst.g = src.g;
  dst.b = src.b;
  dst.a = src.a;
  return dst;
}

function cloneNumericArray<T extends number[] | Float32Array>(arr: T): T {
  if (arr.length === 0) return arr;
  return arr.slice() as T;
}

/** Copies `src` into `dst` when both have the same shape, otherwise allocates.
 * Reusing the destination is the point: a transition no longer allocates and
 * discards every wave and motion-vector array, so the GC tail measured at
 * 5–8 ms on dense presets disappears. */
function copyNumericArrayInto<T extends number[] | Float32Array>(
  dst: T | undefined,
  src: T,
): T {
  if (src.length === 0) return src;
  if (src instanceof Float32Array) {
    const out =
      dst instanceof Float32Array && dst.length === src.length
        ? dst
        : new Float32Array(src.length);
    out.set(src);
    return out as T;
  }
  const out =
    Array.isArray(dst) && dst.length === src.length
      ? dst
      : new Array<number>(src.length);
  for (let i = 0; i < src.length; i += 1) {
    out[i] = src[i] as number;
  }
  return out as T;
}

function copyWaveVisual(
  dst: MilkdropWaveVisual | undefined,
  src: MilkdropWaveVisual,
): MilkdropWaveVisual {
  if (!dst) {
    return {
      ...src,
      positions: cloneNumericArray(src.positions),
      colors: src.colors ? cloneNumericArray(src.colors) : undefined,
      color: cloneColor(src.color),
    };
  }
  const positions = dst.positions;
  const colors = dst.colors;
  const color = dst.color;
  dst.alpha = src.alpha;
  dst.thickness = src.thickness;
  dst.drawMode = src.drawMode;
  dst.additive = src.additive;
  dst.pointSize = src.pointSize;
  dst.positions = copyNumericArrayInto(positions, src.positions);
  dst.colors = src.colors
    ? copyNumericArrayInto(colors, src.colors)
    : undefined;
  if (src.closed === undefined) delete dst.closed;
  else dst.closed = src.closed;
  if (src.perPointAlpha === undefined) delete dst.perPointAlpha;
  else dst.perPointAlpha = src.perPointAlpha;
  if (src.blendMode === undefined) delete dst.blendMode;
  else dst.blendMode = src.blendMode;
  if (src.spectrum === undefined) delete dst.spectrum;
  else dst.spectrum = src.spectrum;
  if (src.proceduralBacked === undefined) delete dst.proceduralBacked;
  else dst.proceduralBacked = src.proceduralBacked;
  dst.color = copyColorInto(color, src.color);
  return dst;
}

function copyProceduralWaveVisual(
  dst: MilkdropProceduralWaveVisual | undefined,
  src: MilkdropProceduralWaveVisual,
): MilkdropProceduralWaveVisual {
  if (!dst) {
    return {
      ...src,
      samples: cloneNumericArray(src.samples),
      velocities: cloneNumericArray(src.velocities),
      color: cloneColor(src.color),
    };
  }
  const samples = dst.samples;
  const velocities = dst.velocities;
  const color = dst.color;
  dst.mode = src.mode;
  dst.centerX = src.centerX;
  dst.centerY = src.centerY;
  dst.scale = src.scale;
  dst.mystery = src.mystery;
  dst.time = src.time;
  dst.beatPulse = src.beatPulse;
  dst.trebleAtt = src.trebleAtt;
  dst.alpha = src.alpha;
  dst.additive = src.additive;
  dst.thickness = src.thickness;
  dst.closed = src.closed;
  dst.samples = copyNumericArrayInto(samples, src.samples);
  dst.velocities = copyNumericArrayInto(velocities, src.velocities);
  dst.color = copyColorInto(color, src.color);
  return dst;
}

function copyProceduralCustomWaveVisual(
  dst: MilkdropProceduralCustomWaveVisual | undefined,
  src: MilkdropProceduralCustomWaveVisual,
): MilkdropProceduralCustomWaveVisual {
  if (!dst) {
    return {
      ...src,
      samples: cloneNumericArray(src.samples),
      sampleValues2: src.sampleValues2
        ? cloneNumericArray(src.sampleValues2)
        : undefined,
      signals: src.signals ? { ...src.signals } : src.signals,
      color: cloneColor(src.color),
    };
  }
  const samples = dst.samples;
  const sampleValues2 = dst.sampleValues2;
  const color = dst.color;
  dst.spectrum = src.spectrum;
  dst.centerX = src.centerX;
  dst.centerY = src.centerY;
  dst.scaling = src.scaling;
  dst.mystery = src.mystery;
  dst.time = src.time;
  dst.alpha = src.alpha;
  dst.additive = src.additive;
  dst.thickness = src.thickness;
  dst.samples = copyNumericArrayInto(samples, src.samples);
  dst.sampleValues2 = src.sampleValues2
    ? copyNumericArrayInto(sampleValues2, src.sampleValues2)
    : undefined;
  dst.signals = src.signals ? { ...src.signals } : undefined;
  if (src.sampleCount === undefined) delete dst.sampleCount;
  else dst.sampleCount = src.sampleCount;
  if (src.registers === undefined) delete dst.registers;
  else dst.registers = src.registers;
  if (src.fieldProgram === undefined) delete dst.fieldProgram;
  else dst.fieldProgram = src.fieldProgram;
  dst.color = copyColorInto(color, src.color);
  return dst;
}

function copyMotionVectorVisual(
  dst: MilkdropMotionVectorVisual | undefined,
  src: MilkdropMotionVectorVisual,
): MilkdropMotionVectorVisual {
  if (!dst) {
    return {
      ...src,
      positions: cloneNumericArray(src.positions),
      color: cloneColor(src.color),
    };
  }
  const positions = dst.positions;
  const color = dst.color;
  dst.alpha = src.alpha;
  dst.thickness = src.thickness;
  dst.additive = src.additive;
  dst.positions = copyNumericArrayInto(positions, src.positions);
  dst.color = copyColorInto(color, src.color);
  return dst;
}

type BlendCloneSlot = {
  mainWave?: MilkdropWaveVisual;
  customWaves: MilkdropWaveVisual[];
  customWavePool: MilkdropWaveVisual[];
  motionVectors: MilkdropMotionVectorVisual[];
  motionVectorPool: MilkdropMotionVectorVisual[];
  proceduralMainWave?: MilkdropProceduralWaveVisual;
  proceduralCustomWaves: MilkdropProceduralCustomWaveVisual[];
  proceduralCustomWavePool: MilkdropProceduralCustomWaveVisual[];
};

function createBlendCloneSlot(): BlendCloneSlot {
  return {
    customWaves: [],
    customWavePool: [],
    motionVectors: [],
    motionVectorPool: [],
    proceduralCustomWaves: [],
    proceduralCustomWavePool: [],
  };
}

function cloneBlendStateInto(
  frameState: MilkdropFrameState | null,
  slot: BlendCloneSlot,
): MilkdropBlendState | null {
  if (!frameState) {
    return null;
  }

  const hasReusableBlendBuffers =
    Array.isArray((frameState as Partial<MilkdropFrameState>).customWaves) &&
    Array.isArray((frameState as Partial<MilkdropFrameState>).motionVectors) &&
    typeof frameState.gpuGeometry === 'object' &&
    frameState.gpuGeometry !== null &&
    Array.isArray(frameState.gpuGeometry.customWaves);

  if (!hasReusableBlendBuffers) {
    return { mode: 'gpu', previousFrame: frameState, alpha: 1 };
  }

  // The VM rebuilds its main wave in place, reusing each visual two frames
  // later, so a blend that kept a reference drew the incoming preset's wave
  // as the outgoing one within two frames of the switch.
  const mainWave = copyWaveVisual(slot.mainWave, frameState.mainWave);
  slot.mainWave = mainWave;

  slot.customWaves.length = frameState.customWaves.length;
  for (let i = 0; i < frameState.customWaves.length; i += 1) {
    const source = frameState.customWaves[i] as MilkdropWaveVisual;
    const copy = copyWaveVisual(slot.customWavePool[i], source);
    slot.customWavePool[i] = copy;
    slot.customWaves[i] = copy;
  }

  slot.motionVectors.length = frameState.motionVectors.length;
  for (let i = 0; i < frameState.motionVectors.length; i += 1) {
    const source = frameState.motionVectors[i] as MilkdropMotionVectorVisual;
    const copy = copyMotionVectorVisual(slot.motionVectorPool[i], source);
    slot.motionVectorPool[i] = copy;
    slot.motionVectors[i] = copy;
  }

  const sourceGeometry = frameState.gpuGeometry;
  const proceduralMainWave = sourceGeometry.mainWave
    ? copyProceduralWaveVisual(slot.proceduralMainWave, sourceGeometry.mainWave)
    : null;
  if (proceduralMainWave) {
    slot.proceduralMainWave = proceduralMainWave;
  }
  slot.proceduralCustomWaves.length = sourceGeometry.customWaves.length;
  for (let i = 0; i < sourceGeometry.customWaves.length; i += 1) {
    const source = sourceGeometry.customWaves[
      i
    ] as MilkdropProceduralCustomWaveVisual;
    const copy = copyProceduralCustomWaveVisual(
      slot.proceduralCustomWavePool[i],
      source,
    );
    slot.proceduralCustomWavePool[i] = copy;
    slot.proceduralCustomWaves[i] = copy;
  }

  return {
    mode: 'gpu',
    previousFrame: {
      ...frameState,
      mainWave,
      waveform:
        frameState.waveform === frameState.mainWave
          ? mainWave
          : frameState.waveform,
      customWaves: slot.customWaves,
      motionVectors: slot.motionVectors,
      gpuGeometry: {
        ...sourceGeometry,
        mainWave: proceduralMainWave,
        customWaves: slot.proceduralCustomWaves,
      },
    },
    alpha: 1,
  };
}

export function cloneBlendState(
  frameState: MilkdropFrameState | null,
): MilkdropBlendState | null {
  return cloneBlendStateInto(frameState, createBlendCloneSlot());
}

/**
 * A blend-state cloner that keeps two reusable buffer slots. A transition
 * still has to copy the outgoing frame (the VM reuses its own arrays), but
 * the copy lands in pre-sized arrays instead of allocating fresh ones on the
 * transition frame. Two slots alternate so a new transition never overwrites
 * the buffers of the blend still on screen while it starts.
 */
export function createBlendStateCloner(): (
  frameState: MilkdropFrameState | null,
) => MilkdropBlendState | null {
  const slots = [createBlendCloneSlot(), createBlendCloneSlot()] as const;
  let nextSlot = 0;
  return (frameState) => {
    const slot = slots[nextSlot];
    nextSlot = (nextSlot + 1) % slots.length;
    return cloneBlendStateInto(frameState, slot);
  };
}

/**
 * Rough per-frame geometry cost, used to decide whether a crossfade can
 * afford to draw two presets at once.
 *
 * The units are arbitrary — "segments, weighted by how expensive each kind
 * is to submit" — so the only meaningful way to set a threshold against it
 * is to measure the corpus. `scratch`-free reproduction:
 * `bun run lab:blend-gate`.
 */
export function estimateFrameBlendWorkload(
  frameState: MilkdropFrameState | null,
) {
  if (!frameState) {
    return 0;
  }

  const customWavePoints = frameState.customWaves.reduce(
    (total, wave) => total + Math.floor(wave.positions.length / 3),
    0,
  );
  const motionVectorSegments = frameState.motionVectors.length;

  return (
    Math.floor(frameState.mainWave.positions.length / 3) +
    customWavePoints +
    Math.floor(frameState.mesh.positions.length / 6) * 0.5 +
    motionVectorSegments * 2 +
    frameState.shapes.length * 10 +
    frameState.borders.length * 12
  );
}

/**
 * Geometry ceiling above which a crossfade is refused outright.
 *
 * Calibrated against a 250-preset corpus sweep (`bun run lab:blend-gate`):
 * the floor is 1283 and the median 1640, because the warp mesh alone
 * contributes ~992 to every preset that has one. An earlier value of 900
 * therefore sat BELOW the corpus minimum and silently turned every single
 * crossfade into a cut — the blend path was unreachable in production for
 * as long as it existed. `blend-gate.test.ts` pins the floor so the
 * threshold can never drop under a realistic frame again.
 *
 * The value here sits above the corpus p90 (3361) and below the max
 * (10776), so it now catches only genuinely pathological frames — which is
 * what a static geometry gate can honestly do. Device pressure is handled
 * by the timing gate below instead, because it is the thing that actually
 * varies between a laptop in a booth and the machine the preset was
 * authored on.
 */
export const MAX_BLEND_WORKLOAD = 6000;

/**
 * How far over its frame budget the renderer may already be running and
 * still be asked to draw a second preset layer. Blending roughly doubles
 * geometry submission for its duration, so the headroom check is the honest
 * gate: a machine hitting budget can afford it, one already dropping frames
 * cannot.
 *
 * 2x, not something tighter. Against a 60Hz budget this refuses below about
 * 30fps and allows everything above it. An earlier 1.25x looked defensible
 * on paper and refused a machine running a perfectly serviceable 45fps —
 * which is most laptops driving a projector, i.e. exactly the case the
 * blend exists for. A gate this one has to earn its refusals: a crossfade
 * that silently does not happen is the failure mode this whole path is
 * being repaired for.
 */
const BLEND_FRAME_BUDGET_TOLERANCE = 2;

export type BlendPressureSnapshot = {
  rollingAverageFrameMs: number | null;
  frameBudgetMs: number;
  thermalState: 'nominal' | 'elevated' | 'throttling';
} | null;

export type BlendGateDecision = {
  canBlend: boolean;
  /** Why not, for the status line. Null when the blend is allowed. */
  refusal: 'workload' | 'frame-pressure' | 'thermal' | null;
  /**
   * Whether the blend may run live — the outgoing preset still stepping and
   * rendering on its own deck — rather than dissolving a snapshot. A live
   * blend runs two whole presets, VM and feedback chain, for its duration,
   * so it needs a frame already inside its budget and a device that is not
   * warming up; anything less still blends, out of a snapshot.
   */
  canLiveBlend: boolean;
};

/**
 * How far into its frame budget the renderer may run and still be asked to
 * run a live blend. A live blend steps and renders a second preset, which
 * roughly doubles the frame for its duration, so it is allowed only where
 * the doubled frame still fits. Anything between that and the blend gate's
 * own tolerance blends out of a snapshot — and a switch made during a live
 * blend, whose frames are the doubled ones, still clears that gate.
 */
const LIVE_BLEND_FRAME_BUDGET_TOLERANCE = 0.5;

/**
 * Decides whether the frame currently on screen can be crossfaded out of.
 *
 * Split out of `runtime.ts` so it is testable without a renderer: the bug
 * this replaces survived precisely because the decision only existed inside
 * a call path that needed a GPU to reach.
 */
export function evaluateBlendGate(
  frameState: MilkdropFrameState | null,
  pressure: BlendPressureSnapshot = null,
): BlendGateDecision {
  if (estimateFrameBlendWorkload(frameState) >= MAX_BLEND_WORKLOAD) {
    return { canBlend: false, refusal: 'workload', canLiveBlend: false };
  }
  if (pressure?.thermalState === 'throttling') {
    return { canBlend: false, refusal: 'thermal', canLiveBlend: false };
  }
  const rolling = pressure?.rollingAverageFrameMs ?? null;
  const budget = pressure?.frameBudgetMs ?? 0;
  if (
    rolling !== null &&
    budget > 0 &&
    rolling > budget * BLEND_FRAME_BUDGET_TOLERANCE
  ) {
    return { canBlend: false, refusal: 'frame-pressure', canLiveBlend: false };
  }
  const canLiveBlend =
    pressure?.thermalState !== 'elevated' &&
    (rolling === null ||
      budget <= 0 ||
      rolling <= budget * LIVE_BLEND_FRAME_BUDGET_TOLERANCE);
  return { canBlend: true, refusal: null, canLiveBlend };
}

export function isEditablePreset(
  entry: MilkdropCatalogEntry | undefined | null,
) {
  return entry?.origin === 'imported' || entry?.origin === 'user';
}
