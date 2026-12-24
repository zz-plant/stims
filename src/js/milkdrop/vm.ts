/**
 * Executes a compiled preset's equations, once per frame and once per vertex.
 *
 * This is the CPU tier of the expression runtime: it owns the variable
 * environment MilkDrop presets mutate (`q1`–`q32`, `t1`–`t8`, the `megabuf`
 * scratch space), runs the per-frame and per-vertex program blocks through the
 * JIT in `expression-jit.ts`, and hands the resulting state to the renderer.
 *
 * Numbers produced here are a contract, not an implementation detail. The GPU
 * tier (`vm-gpu.ts`) is expected to reproduce them, and `tests/unit/
 * vm-golden-traces.test.ts` replays recorded traces against this VM
 * bit-for-bit. Changing evaluation order or arithmetic here is a
 * platform-semantics decision that will move those traces — verify with
 * `bun run lab:replay` before assuming a difference is noise.
 */
/* global GPUDevice */

import {
  type AudioCut,
  type AudioCutOutcome,
  cutAudioLinks,
} from 'milkdrop-toolchain/src/audio-cuts.ts';
import type { EelRngCell } from 'milkdrop-toolchain/src/compiler/eel-function-table.ts';
import { DEFAULT_MILKDROP_STATE } from 'milkdrop-toolchain/src/compiler.ts';
import {
  compileMilkdropProgram,
  MILKDROP_GMEGABUF_SIZE,
  MILKDROP_MEGABUF_SIZE,
  type MilkdropLoopBudget,
  type MilkdropProgramFn,
  type MilkdropProgramOptions,
} from 'milkdrop-toolchain/src/expression-jit.ts';
import { normalizeProgramAssignmentTarget } from 'milkdrop-toolchain/src/field-normalization.ts';
import { presetOwnedSignalAliases } from 'milkdrop-toolchain/src/program-references.ts';
import { defaultExecutionDeadlines } from './execution-deadlines.ts';
import { inspectableVariableNames } from './inspectable-variables.ts';
import { isElementHidden } from './render-isolation.ts';
import { DEFAULT_BLEND_DURATION_SECONDS } from './runtime/first-run-preset.ts';
import { autoAdvanceDwellSeconds } from './runtime/lifecycle.ts';
import type {
  MilkdropCompiledPreset,
  MilkdropFrameState,
  MilkdropProceduralWaveDescriptorPlan,
  MilkdropRuntimeSignals,
  MilkdropShapeDefinition,
  MilkdropVM,
  MilkdropWaveDefinition,
} from './types';
import {
  buildMilkdropFrameState,
  defaultSignalEnv,
} from './vm/frame-generation';
import {
  buildGpuGeometryHints,
  buildMesh,
  buildMeshField,
  buildMotionVectors,
  buildWarpField,
  getMeshDensity,
  presetNeedsWarpMesh,
} from './vm/geometry-builder';
import { buildPost } from './vm/post-effects-builder';
import { buildBorders, buildShapes } from './vm/shape-border-builder';
import {
  CUSTOM_SHAPE_BASE_FIELD_KEYS,
  clamp,
  color,
  createDefaultSignalEnv,
  type GeometryBuilderState,
  hashSeed,
  MAX_CUSTOM_WAVE_SLOTS,
  type MutableState,
  milkdropPresetProgress,
  type ShapeBuilderState,
  seedCustomShapeFields,
  seedCustomWaveFields,
  syncSignalEnvironment,
  type WaveBuilderState,
} from './vm/shared';
import { buildCustomWaves, buildMainWave } from './vm/wave-builder';
import { createGpuVmRunner } from './vm-gpu';
import {
  applyMilkdropWebGpuOptimizationFlags,
  DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
  type MilkdropWebGpuOptimizationFlags,
} from './webgpu-optimization-flags';

const objectHasOwn = (
  Object as ObjectConstructor & {
    hasOwn(object: object, property: PropertyKey): boolean;
  }
).hasOwn;

/**
 * `gmegabuf` is shared across presets in MilkDrop, so it lives outside the VM
 * instance. It is allocated on first use because most presets never touch it.
 */
let sharedGlobalBuffer: Float32Array | null = null;
const EMPTY_BUFFER = new Float32Array(0);

function resolveGlobalBuffer(preset: MilkdropCompiledPreset) {
  if (!/gmegabuf/iu.test(preset.source.raw)) {
    return sharedGlobalBuffer ?? EMPTY_BUFFER;
  }
  sharedGlobalBuffer ??= new Float32Array(MILKDROP_GMEGABUF_SIZE);
  return sharedGlobalBuffer;
}

/** Program compilation options for every tier this VM runs: the LCG is
 * inlined into compiled bodies against the shared state cell below, removing
 * the per-draw closure call from per-vertex hot paths. The conformance
 * harness keeps the closure tier (see MilkdropProgramOptions). */
const VM_PROGRAM_OPTIONS: MilkdropProgramOptions = { rng: 'inline' };

/**
 * Loop iterations one frame's programs may run between them: per-frame,
 * every per-pixel vertex, every wave sample and shape instance. Each call is
 * also held to the toolchain's per-call cap. Without a shared budget a
 * `while(1)` in per-pixel code ran that cap once per mesh vertex, which is
 * seconds of main-thread work every frame from one opened link.
 */
const FRAME_LOOP_ITERATION_BUDGET = 2_097_152;

/**
 * Overrides for the wall-clock ceilings. Anything left out uses
 * defaultExecutionDeadlines(); measurement tools pass Infinity, because a
 * reading must not depend on how busy the machine is.
 */
export type MilkdropVMExecutionOptions = {
  frameDeadlineMs?: number;
  initDeadlineMs?: number;
  /** When true, the constructor skips `reset()` (and therefore init). The
   * caller must invoke `initAsync()` (worker) or `reset()` (in-process)
   * before stepping. Used by the worker-isolation path (Phase 1). */
  deferInit?: boolean;
  /** Opt into running init in a worker via the supplied host. Only consulted
   * by `initAsync()`. */
  useWorkerInit?: boolean;
};

/** Host that runs a preset's init programs off the main thread. */
export interface VmInitHost {
  available(): boolean;
  runInit(preset: MilkdropCompiledPreset): Promise<MilkdropInitSnapshot | null>;
}

/**
 * Serializable snapshot of a VM's state *after* its init programs have run.
 * Produced by the worker and applied to a main-thread VM so init can run off
 * the main thread (Phase 1 of vm-worker-isolation). All mutable stores are
 * copied (not shared) so the two realms stay independent.
 */
export type MilkdropInitSnapshot = {
  state: Record<string, number>;
  registersOwn: Record<string, number>;
  megabuf: Float32Array;
  gmegabuf: Float32Array;
  randomCellS: number;
  customWaveLocals: Record<string, number>[];
  customWaveTAfterInit: Record<string, number>[];
  customWaveBaseLocalsPool: Record<string, number>[];
  customShapeLocals: Record<string, number>[];
  customShapeTAfterInit: Record<string, number>[];
  customShapeBaseFields: Record<string, number>[];
  perFrameBaseValues: Record<string, number>;
  perFrameBaseKeys: string[];
  perFrameBaseNumbers: number[];
  signalEnvOwn: Record<string, number>;
  presetStartTime: number;
  presetSlotSeconds: number;
  presetProgress: number;
  declaredBorderKeys: ('outer' | 'inner')[];
};

/**
 * Fields that close over their own VM instance — the variables proxy and the
 * callbacks bound for the frame builders. handOffRunningPreset swaps every
 * other field between two VMs; these must stay put, or one VM's frame would
 * read the other's state. A field added later that captures `this` belongs
 * here too, and the hand-off tests in milkdrop-vm.test.ts fail if it is not.
 */
const INSTANCE_BOUND_FIELDS: ReadonlySet<string> = new Set([
  'variablesProxy',
  'frameCallbacks',
  // Host settings, like detailScale: the new VM is constructed with the
  // production defaults and must not inherit a test's or a caller's override
  // through the wholesale state swap.
  'frameDeadlineMs',
  'initDeadlineMs',
]);

export class MilkdropPresetVM implements MilkdropVM {
  private preset: MilkdropCompiledPreset;
  /**
   * Which borders the preset explicitly sized. Borders default to a non-zero
   * size, so this is what separates "wants a border" from "never mentioned
   * one" — see buildBorders.
   */
  private declaredBorderKeys: ReadonlySet<'outer' | 'inner'> = new Set();
  private state: MutableState = {};
  private registers: MutableState = {};
  /** Rebuilt by reset(): which legacy signal aliases it carries depends on
   * the preset (createDefaultSignalEnv). */
  private signalEnv: MutableState = createDefaultSignalEnv();
  private lastPreparedSignalSource: MilkdropRuntimeSignals | null = null;
  private lastPreparedSignalFrame = Number.NaN;
  private lastPreparedSignalTime = Number.NaN;
  /**
   * The preset's own clock for MilkDrop's `progress`: the sim-clock `time`
   * of its first frame (NaN until a reset preset takes one) and the slot
   * length latched then. Both swap with the rest of the state in
   * handOffRunningPreset, so an outgoing crossfade deck keeps its preset's
   * position instead of restarting.
   */
  private presetStartTime = Number.NaN;
  private presetSlotSeconds = 0;
  private presetProgress = 0;
  /** Host setting (like detailScale): the slot the next preset ramps over. */
  private presetDurationSeconds = autoAdvanceDwellSeconds(
    DEFAULT_BLEND_DURATION_SECONDS,
  );
  /**
   * RNG state for the whole VM, shared by every execution tier. One mutable
   * cell rather than a closure so inline-compiled programs can advance the
   * LCG in place (see VM_PROGRAM_OPTIONS) while interpreter code draws
   * through `advanceEelRng` against the same cell — interleaved runs stay in
   * one sequence. Swapped wholesale by hand-off, like every other field.
   */
  private randomCell: EelRngCell = { s: 1 };
  /**
   * Shared by every program call in a frame (see FRAME_LOOP_ITERATION_BUDGET)
   * and refilled when a step starts. The init programs run once per preset,
   * so reset() lifts the shared iteration limit for them and relies on the
   * init wall-clock deadline (see execution-deadlines.ts).
   */
  private readonly loopBudget: MilkdropLoopBudget = {
    remaining: Number.POSITIVE_INFINITY,
  };
  /** Absolute `Date.now()` deadline for the step in progress, or null. */
  private executionDeadlineMs: number | null = null;
  /**
   * The block runProgram last compiled, and its compiled function. The mesh,
   * wave and shape passes call one block hundreds to thousands of times in a
   * row, so remembering the last one skips compileMilkdropProgram's WeakMap
   * lookup on every call but the first. Blocks are immutable once compiled,
   * so a matching block always has a matching function.
   */
  private lastProgramBlock:
    | MilkdropCompiledPreset['ir']['programs']['init']
    | null = null;
  private lastProgram: MilkdropProgramFn | null = null;
  /** True when the last step stopped at the wall-clock deadline. */
  private executionBudgetExceeded = false;
  private readonly frameDeadlineMs: number;
  private readonly initDeadlineMs: number;
  private readonly executionOptions: MilkdropVMExecutionOptions;
  /** False while a deferred/worker init is in flight; the frame loop must
   * not step an uninitialized VM. */
  private ready = true;
  private readonly megabuf = new Float32Array(MILKDROP_MEGABUF_SIZE);
  private gmegabuf: Float32Array = EMPTY_BUFFER;
  private detailScale = 1;
  private renderBackend: 'webgl' | 'webgpu' = 'webgl';
  private webgpuOptimizationFlags: MilkdropWebGpuOptimizationFlags = {
    ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
  };
  private gpuRunner = createGpuVmRunner();
  private readonly waveState: WaveBuilderState = {
    lastWaveSamples: new Float32Array(0),
    lastWaveMomentum: new Float32Array(0),
    mainWaveFrameIndex: -1,
    mainWaveVisualFrames: [],
    proceduralMainWaveFrames: [],
    customWaveLocals: [],
    customWaveTAfterInit: [],
    customWaveFrameIndex: 0,
    customWaveVisualFrames: [[], []],
    proceduralCustomWaveFrames: [[], []],
    customWaveVisualPool: [],
    proceduralCustomWavePool: [],
    channelSample: {
      sample: 0,
      value: 0,
      value1: 0,
      value2: 0,
    },
    buffers: {
      liveSamples: new Float32Array(0),
      previousSamples: new Float32Array(0),
      smoothedSamples: new Float32Array(0),
      momentumSamples: new Float32Array(0),
    },
    pointLocalsScratch: {},
    customWaveBaseLocalsPool: [],
  };
  private readonly geometryState: GeometryBuilderState = {
    lastMotionVectorField: null,
    pointScratch: {},
    meshPoints: [],
    motionVectorFrameIndex: 0,
    motionVectorVisualFrames: [[], []],
    motionVectorHistoryBuffers: [[], []],
    motionVectorHistoryBufferIndex: 0,
  };
  private readonly shapeState: ShapeBuilderState = {
    customShapeLocals: [],
    customShapeTAfterInit: [],
    customShapeBaseFields: [],
  };
  private frameVariablesSnapshot: Record<string, number> | null = null;
  private readonly frameCommonVars: Record<string, number | undefined> = {};
  private perFrameBaseValues: MutableState = {};
  /**
   * `perFrameBaseValues` flattened into parallel arrays, rebuilt once per
   * preset in setPreset. restorePerFrameBaseValues runs on EVERY frame over
   * ~100 keys; a `for...in` there re-walks the object's enumerable keys (and
   * its prototype chain) each time, while an indexed loop over two dense
   * arrays stays monomorphic. Keys and values are positionally paired.
   */
  private perFrameBaseKeys: string[] = [];
  private perFrameBaseNumbers: number[] = [];
  /** O(1) lookup for `setField`: which index a field holds in the parallel
   * per-frame base arrays, so a live value can be nudged in both without a
   * linear scan per input event. */
  private perFrameBaseKeyIndex = new Map<string, number>();

  /** Resolves `wave${slot}_${key}` / `shape${slot}_${key}` composite keys that
   * exist only in the synthesized snapshot, returning the owning locals object
   * and key without materializing the snapshot itself. */
  private parseFrameLocalKey(prop: string) {
    const prefix = prop.startsWith('wave')
      ? 'wave'
      : prop.startsWith('shape')
        ? 'shape'
        : null;
    if (prefix === null) {
      return null;
    }
    const localsList =
      prefix === 'wave'
        ? this.waveState.customWaveLocals
        : this.shapeState.customShapeLocals;
    const separatorIndex = prop.indexOf('_', prefix.length);
    if (separatorIndex < 0) {
      return null;
    }
    const rawSlot = prop.slice(prefix.length, separatorIndex);
    const localKey = prop.slice(separatorIndex + 1);
    if (rawSlot.length === 0 || localKey.length === 0) {
      return null;
    }
    const slot = Number(rawSlot);
    if (!Number.isInteger(slot) || slot < 1) {
      return null;
    }
    const locals = localsList[slot - 1];
    if (!locals) {
      return null;
    }
    return { locals, localKey };
  }

  /** Resolves a frame variable directly against the live state/register/local
   * objects. This is the per-frame hot path: the feedback managers read
   * `q1..q32`/`t1..t32` and `blur*_min/max` here, so the large lazy snapshot is
   * never materialized for steady-state frames. The snapshot stays as a
   * fallback for whole-object enumeration (`ownKeys`/`getOwnPropertyDescriptor`). */
  private resolveFrameVariable(prop: string): number | undefined {
    if (prop in this.frameCommonVars) {
      return this.frameCommonVars[prop];
    }
    if (prop in this.registers) {
      return this.registers[prop];
    }
    if (prop.startsWith('wave') || prop.startsWith('shape')) {
      const parsed = this.parseFrameLocalKey(prop);
      if (parsed) {
        const { locals, localKey } = parsed;
        return localKey in locals ? (locals[localKey] ?? 0) : undefined;
      }
    }
    return undefined;
  }

  private readonly variablesProxy = new Proxy({} as Record<string, number>, {
    get: (_target, prop) => {
      if (typeof prop !== 'string') {
        return undefined;
      }
      if (this.frameVariablesSnapshot === null) {
        return this.resolveFrameVariable(prop);
      }
      return this.frameVariablesSnapshot[prop];
    },
    has: (_target, prop) => {
      if (typeof prop !== 'string') {
        return false;
      }
      if (prop in this.frameCommonVars) {
        return this.frameCommonVars[prop] !== undefined;
      }
      if (prop in this.registers) {
        return true;
      }
      if (prop.startsWith('wave') || prop.startsWith('shape')) {
        const parsed = this.parseFrameLocalKey(prop);
        if (parsed) {
          return parsed.localKey in parsed.locals;
        }
      }
      return false;
    },
    ownKeys: () => {
      if (this.frameVariablesSnapshot === null) {
        this.frameVariablesSnapshot = this.getStateSnapshot();
      }
      return Reflect.ownKeys(this.frameVariablesSnapshot);
    },
    getOwnPropertyDescriptor: (_target, prop) => {
      if (this.frameVariablesSnapshot === null) {
        this.frameVariablesSnapshot = this.getStateSnapshot();
      }
      return Reflect.getOwnPropertyDescriptor(
        this.frameVariablesSnapshot,
        prop,
      );
    },
  });
  private readonly frameCallbacks = this.createFrameCallbacks();

  /**
   * The preset as compiled, before any audio link was cut. `preset` is what
   * runs: this, or this rewritten so the cut controls stop following their
   * cut signals (milkdrop-toolchain audio-cuts.ts).
   */
  private uncutPreset: MilkdropCompiledPreset;
  /** Links switched off, for the preset with this source id. */
  private audioCuts: { presetId: string; cuts: AudioCut[] } | null = null;
  private audioCutOutcome: AudioCutOutcome | null = null;

  constructor(
    preset: MilkdropCompiledPreset,
    webgpuOptimizationFlags: MilkdropWebGpuOptimizationFlags = DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
    executionOptions: MilkdropVMExecutionOptions = {},
  ) {
    this.preset = preset;
    this.uncutPreset = preset;
    this.webgpuOptimizationFlags = { ...webgpuOptimizationFlags };
    const defaults = defaultExecutionDeadlines();
    this.frameDeadlineMs =
      executionOptions.frameDeadlineMs ?? defaults.frameDeadlineMs;
    this.initDeadlineMs =
      executionOptions.initDeadlineMs ?? defaults.initDeadlineMs;
    this.executionOptions = { ...executionOptions };
    if (executionOptions.deferInit) {
      this._setupState();
      this.ready = false;
    } else {
      this.reset();
    }
  }

  setPreset(preset: MilkdropCompiledPreset) {
    this.preset = this.withAudioCuts(preset);
    this.inspectableNames = null;
    this.reset();
    this.ready = true;
  }

  /** Async counterpart to `setPreset`: runs init in a worker when the
   * `useWorkerInit` option is set and a host is supplied, otherwise falls
   * back to the synchronous in-process path. Returns true if the worker path
   * was used. */
  async setPresetAsync(
    preset: MilkdropCompiledPreset,
    host?: VmInitHost,
  ): Promise<boolean> {
    this.preset = this.withAudioCuts(preset);
    this.inspectableNames = null;
    this._setupState();
    this.ready = false;
    const usedWorker = await this.initAsync(host);
    this.ready = true;
    return usedWorker;
  }

  /**
   * Starts `next` here from a clean init and returns a new VM that carries
   * on with the preset this one was running, mid-flight — so a live
   * crossfade can keep stepping the outgoing preset while everything that
   * holds this VM moves on to the incoming one.
   *
   * The two swap their state wholesale instead of copying it: much of it is
   * reused buffers that frame states still point into, and a copy would
   * also cost the megabuf's full size on every switch. Fields bound to their
   * own instance stay where they are (see INSTANCE_BOUND_FIELDS); they read
   * `this` when called, so they follow the swapped state. Host settings —
   * detail scale, backend, optimisation flags — are set on the new VM first,
   * so they come out of the swap unchanged on both.
   */
  handOffRunningPreset(next: MilkdropCompiledPreset): MilkdropPresetVM {
    const handedOff = new MilkdropPresetVM(next, this.webgpuOptimizationFlags);
    handedOff.detailScale = this.detailScale;
    handedOff.renderBackend = this.renderBackend;
    handedOff.presetDurationSeconds = this.presetDurationSeconds;
    const self = this as unknown as Record<string, unknown>;
    const other = handedOff as unknown as Record<string, unknown>;
    for (const key of Object.keys(self)) {
      if (INSTANCE_BOUND_FIELDS.has(key)) continue;
      const value = self[key];
      self[key] = other[key];
      other[key] = value;
    }
    // A recompile of the same preset keeps its switched-off links; the
    // outgoing VM keeps running with them as they were.
    const carried = handedOff.audioCuts;
    if (carried && carried.presetId === next.source.id) {
      this.setAudioCuts(carried.cuts);
    }
    return handedOff;
  }

  /**
   * Switches audio links off in the running preset: each cut control stops
   * following its cut signal and everything else plays on as it was. The
   * cuts stay with this preset across recompiles (same source id) until
   * replaced; another preset clears them. Swapped in mid-flight, so the
   * rewritten program's own copies of persistent variables start from their
   * live values. Returns what was cut and what was refused, and why.
   */
  setAudioCuts(
    cuts: readonly AudioCut[],
  ): Pick<AudioCutOutcome, 'applied' | 'refused'> {
    this.audioCuts =
      cuts.length > 0
        ? { presetId: this.uncutPreset.source.id, cuts: [...cuts] }
        : null;
    const next = this.withAudioCuts(this.uncutPreset);
    const outcome = this.audioCutOutcome;
    if (next.ir !== this.preset.ir) {
      this.preset = next;
      // The opt-in GPU runner holds the old per-frame program; the CPU path
      // runs the new one until the host hands it a device again.
      this.gpuRunner.dispose();
      const live = this.registers as Record<string, number>;
      for (const { shadow, source } of outcome?.seeds ?? []) {
        this.state[shadow] = live[source] ?? 0;
      }
    }
    return {
      applied: outcome?.applied ?? [],
      refused: outcome?.refused ?? [],
    };
  }

  /** `preset`, with the links switched off for it cut out. */
  private withAudioCuts(
    preset: MilkdropCompiledPreset,
  ): MilkdropCompiledPreset {
    this.uncutPreset = preset;
    const cuts = this.audioCuts;
    if (!cuts || cuts.presetId !== preset.source.id) {
      this.audioCuts = null;
      this.audioCutOutcome = null;
      return preset;
    }
    const outcome = cutAudioLinks(preset.ir, cuts.cuts);
    this.audioCutOutcome = outcome;
    return outcome.ir === preset.ir ? preset : { ...preset, ir: outcome.ir };
  }

  /** Releases what a VM holds outside the JS heap (the GPU compute runner).
   * The host VM lives as long as the runtime; a handed-off one is dropped
   * when its crossfade ends. */
  dispose() {
    this.gpuRunner.dispose();
  }

  private inspectableNames: string[] | null = null;

  /**
   * The variables this preset's equations own, read straight from the live
   * state (see inspectable-variables.ts). Enumerating the frame's `variables`
   * proxy instead snapshots the entire VM state on every call.
   */
  getInspectableVariables(): Record<string, number> {
    // The author's variables, not the copies a cut adds.
    this.inspectableNames ??= inspectableVariableNames(this.uncutPreset);
    const out: Record<string, number> = {};
    for (const name of this.inspectableNames) {
      const value = this.readInspectable(name);
      if (typeof value === 'number') out[name] = value;
    }
    return out;
  }

  /** Same precedence as the full snapshot: registers over state, and a
   * wave/shape frame name resolves to that slot's locals. */
  private readInspectable(name: string): number | undefined {
    if (name.startsWith('wave') || name.startsWith('shape')) {
      const parsed = this.parseFrameLocalKey(name);
      if (parsed) {
        return parsed.localKey in parsed.locals
          ? (parsed.locals[parsed.localKey] ?? 0)
          : undefined;
      }
    }
    if (name in this.registers) return this.registers[name];
    return this.state[name];
  }

  /** Serializes the post-init VM state so it can be produced in a worker
   * and applied on the main thread (Phase 1 of vm-worker-isolation). */
  exportPostInitState(): MilkdropInitSnapshot {
    const registersOwn: Record<string, number> = {};
    for (const key of Object.keys(this.registers)) {
      const v = this.registers[key];
      if (typeof v === 'number') registersOwn[key] = v;
    }
    const signalEnvOwn: Record<string, number> = {};
    for (const key of Object.keys(this.signalEnv)) {
      const v = this.signalEnv[key];
      if (typeof v === 'number') signalEnvOwn[key] = v;
    }
    const cloneLocals = (arr: Record<string, number>[]) =>
      arr.map((o) => ({ ...o }));
    return {
      state: { ...this.state },
      registersOwn,
      megabuf: this.megabuf.slice(),
      gmegabuf: this.gmegabuf.slice(),
      randomCellS: this.randomCell.s,
      customWaveLocals: cloneLocals(this.waveState.customWaveLocals),
      customWaveTAfterInit: cloneLocals(this.waveState.customWaveTAfterInit),
      customWaveBaseLocalsPool: cloneLocals(
        this.waveState.customWaveBaseLocalsPool,
      ),
      customShapeLocals: cloneLocals(this.shapeState.customShapeLocals),
      customShapeTAfterInit: cloneLocals(this.shapeState.customShapeTAfterInit),
      customShapeBaseFields: cloneLocals(this.shapeState.customShapeBaseFields),
      perFrameBaseValues: { ...this.perFrameBaseValues },
      perFrameBaseKeys: [...this.perFrameBaseKeys],
      perFrameBaseNumbers: [...this.perFrameBaseNumbers],
      signalEnvOwn,
      presetStartTime: this.presetStartTime,
      presetSlotSeconds: this.presetSlotSeconds,
      presetProgress: this.presetProgress,
      declaredBorderKeys: [...this.declaredBorderKeys] as ('outer' | 'inner')[],
    };
  }

  /** Applies a post-init snapshot produced by `exportPostInitState` (possibly
   * in a worker). Rebuilds the register prototype chain and per-frame base
   * index. */
  applyPostInitState(snapshot: MilkdropInitSnapshot): void {
    this.state = { ...snapshot.state };
    this.registers = Object.create(this.state) as MutableState;
    for (const key of Object.keys(snapshot.registersOwn)) {
      this.registers[key] = snapshot.registersOwn[key];
    }
    this.megabuf.set(snapshot.megabuf);
    if (this.gmegabuf.length !== snapshot.gmegabuf.length) {
      this.gmegabuf = snapshot.gmegabuf.slice();
    } else {
      this.gmegabuf.set(snapshot.gmegabuf);
    }
    this.randomCell.s = snapshot.randomCellS;
    this.waveState.customWaveLocals = snapshot.customWaveLocals.map((o) => ({
      ...o,
    }));
    this.waveState.customWaveTAfterInit = snapshot.customWaveTAfterInit.map(
      (o) => ({ ...o }),
    );
    this.waveState.customWaveBaseLocalsPool =
      snapshot.customWaveBaseLocalsPool.map((o) => ({ ...o }));
    this.shapeState.customShapeLocals = snapshot.customShapeLocals.map((o) => ({
      ...o,
    }));
    this.shapeState.customShapeTAfterInit = snapshot.customShapeTAfterInit.map(
      (o) => ({ ...o }),
    );
    this.shapeState.customShapeBaseFields = snapshot.customShapeBaseFields.map(
      (o) => ({ ...o }),
    );
    this.perFrameBaseValues = { ...snapshot.perFrameBaseValues };
    this.perFrameBaseKeys = [...snapshot.perFrameBaseKeys];
    this.perFrameBaseNumbers = [...snapshot.perFrameBaseNumbers];
    this.perFrameBaseKeyIndex = new Map(
      this.perFrameBaseKeys.map((key, index) => [key, index]),
    );
    this.signalEnv = createDefaultSignalEnv();
    for (const key of Object.keys(snapshot.signalEnvOwn)) {
      this.signalEnv[key] = snapshot.signalEnvOwn[key];
    }
    Object.setPrototypeOf(this.signalEnv, this.registers);
    this.presetStartTime = snapshot.presetStartTime;
    this.presetSlotSeconds = snapshot.presetSlotSeconds;
    this.presetProgress = snapshot.presetProgress;
    this.declaredBorderKeys = new Set(snapshot.declaredBorderKeys);
  }

  /** Runs init in a worker if `host` is provided, otherwise in-process.
   * Returns true if the worker path was used. */
  async initAsync(host?: VmInitHost): Promise<boolean> {
    const useWorker = this.executionOptions?.useWorkerInit ?? false;
    if (!useWorker || !host || !host.available()) {
      this.reset();
      this.ready = true;
      return false;
    }
    const snapshot = await host.runInit(this.preset);
    if (!snapshot) {
      this.reset();
      this.ready = true;
      return false;
    }
    this.applyPostInitState(snapshot);
    this.ready = true;
    return true;
  }

  /** Whether the VM has completed init and can be stepped. */
  isReady(): boolean {
    return this.ready;
  }

  setDetailScale(scale: number) {
    // Ceiling must admit the full ultra-pipeline product (preset particle
    // scale x budget x backend boost x shader quality can reach ~4.5);
    // downstream consumers apply their own per-feature caps.
    this.detailScale = clamp(scale, 0.5, 4);
  }

  setRenderBackend(backend: 'webgl' | 'webgpu') {
    this.renderBackend = backend;
  }

  /**
   * The display slot `progress` ramps over, in seconds — the host's autoplay
   * dwell (autoAdvanceDwellSeconds). Like MilkDrop and projectM, a running
   * preset keeps the slot it started with; the next one gets the new length.
   */
  setPresetDuration(seconds: number) {
    if (seconds > 0) {
      this.presetDurationSeconds = seconds;
    }
  }

  /**
   * Starts the clock on the first frame after a reset, so `progress` counts
   * from when the preset is first drawn rather than when it compiled, and
   * restarts it if the host's clock jumped back (a harness replaying from
   * time 0 into a VM it did not reset).
   */
  private advancePresetClock(time: number) {
    if (!(time >= this.presetStartTime)) {
      this.presetStartTime = time;
      this.presetSlotSeconds = this.presetDurationSeconds;
    }
    this.presetProgress = milkdropPresetProgress(
      time - this.presetStartTime,
      this.presetSlotSeconds,
    );
  }

  setWebGpuOptimizationFlags(flags: MilkdropWebGpuOptimizationFlags) {
    this.webgpuOptimizationFlags = { ...flags };
  }

  /** Returns whether the GPU compute runner is active afterwards — false
   * when disabled, or when the per-frame program is not GPU-executable
   * (stepAsync then silently runs the CPU path, which differential
   * harnesses must be able to detect). */
  setGpuDevice(device: GPUDevice | null): boolean {
    if (!device || !this.webgpuOptimizationFlags.gpuComputeVM) {
      this.gpuRunner.dispose();
      return false;
    }
    return this.gpuRunner.init(
      device,
      this.preset.ir.programs.perFrame,
      this.state,
      this.randomCell.s,
      this.registers,
      // Guest memory: the runner mirrors these into storage buffers and
      // copies GPU writes back after each dispatch, so the CPU tiers keep
      // seeing one coherent megabuf/gmegabuf.
      { megabuf: this.megabuf, gmegabuf: this.gmegabuf },
      presetOwnedSignalAliases(this.preset.ir),
    );
  }

  private cachedEffectivePlan: ReturnType<
    typeof applyMilkdropWebGpuOptimizationFlags
  > | null = null;
  private cachedEffectivePlanSource: unknown = null;
  private cachedEffectivePlanFlags: MilkdropWebGpuOptimizationFlags | null =
    null;

  private getEffectiveWebGpuDescriptorPlan() {
    if (this.renderBackend !== 'webgpu') {
      return null;
    }
    // Called several times per frame (waves, mesh, motion vectors, and once
    // per custom wave); applyMilkdropWebGpuOptimizationFlags allocates a new
    // plan each call, so memoize on its two inputs. The flags object is
    // cloned on every set, so identity is a valid change signal for both.
    const source = this.preset.ir.compatibility.gpuDescriptorPlans.webgpu;
    if (
      this.cachedEffectivePlanSource !== source ||
      this.cachedEffectivePlanFlags !== this.webgpuOptimizationFlags
    ) {
      this.cachedEffectivePlan = applyMilkdropWebGpuOptimizationFlags(
        source,
        this.webgpuOptimizationFlags,
      );
      this.cachedEffectivePlanSource = source;
      this.cachedEffectivePlanFlags = this.webgpuOptimizationFlags;
    }
    return this.cachedEffectivePlan;
  }

  _setupState() {
    const declaredBorders = new Set<'outer' | 'inner'>();
    for (const field of this.preset.ast.fields) {
      const key = normalizeProgramAssignmentTarget(field.key);
      if (key === 'ob_size') declaredBorders.add('outer');
      else if (key === 'ib_size') declaredBorders.add('inner');
    }
    this.declaredBorderKeys = declaredBorders;
    this.gmegabuf = resolveGlobalBuffer(this.preset);
    this.megabuf.fill(0);
    this.state = { ...DEFAULT_MILKDROP_STATE, ...this.preset.ir.numericFields };
    this.registers = Object.create(this.state) as MutableState;
    for (let index = 1; index <= 32; index += 1) {
      this.registers[`q${index}`] = 0;
    }
    for (let index = 1; index <= MAX_CUSTOM_WAVE_SLOTS; index += 1) {
      this.registers[`t${index}`] = 0;
    }
    this.randomCell.s =
      hashSeed(this.preset.source.id || this.preset.title || 'milkdrop') || 1;
    this.waveState.mainWaveFrameIndex = -1;
    this.waveState.customWaveLocals = this.preset.ir.customWaves.map((wave) =>
      this.seedCustomWaveState(wave),
    );
    this.waveState.customWaveBaseLocalsPool = this.preset.ir.customWaves.map(
      (wave) => this.seedCustomWaveState(wave),
    );
    this.waveState.customWaveFrameIndex = 0;
    this.waveState.customWaveVisualFrames[0].length = 0;
    this.waveState.customWaveVisualFrames[1].length = 0;
    this.waveState.proceduralCustomWaveFrames[0].length = 0;
    this.waveState.proceduralCustomWaveFrames[1].length = 0;
    this.waveState.customWaveVisualPool.length = 0;
    this.waveState.proceduralCustomWavePool.length = 0;
    this.shapeState.customShapeLocals = this.preset.ir.customShapes.map(
      (shape) => this.seedCustomShapeState(shape),
    );

    this.waveState.pointLocalsScratch = {};
    this.geometryState.lastMotionVectorField = null;
    this.geometryState.motionVectorFrameIndex = 0;
    this.geometryState.motionVectorVisualFrames[0].length = 0;
    this.geometryState.motionVectorVisualFrames[1].length = 0;
    this.waveState.buffers.liveSamples = new Float32Array(0);
    this.waveState.buffers.previousSamples = new Float32Array(0);
    this.waveState.buffers.smoothedSamples = new Float32Array(0);
    this.waveState.buffers.momentumSamples = new Float32Array(0);
    this.waveState.lastWaveSamples = this.waveState.buffers.smoothedSamples;
    this.waveState.lastWaveMomentum = this.waveState.buffers.momentumSamples;
    this.signalEnv = createDefaultSignalEnv(
      presetOwnedSignalAliases(this.preset.ir),
    );
    Object.setPrototypeOf(this.signalEnv, this.registers);
    this.lastPreparedSignalSource = null;
    this.lastPreparedSignalFrame = Number.NaN;
    this.lastPreparedSignalTime = Number.NaN;
    this.presetStartTime = Number.NaN;
    this.presetProgress = 0;
  }

  reset() {
    this._setupState();
    this.ready = true;
    const zeroSignals = defaultSignalEnv();
    this.loopBudget.remaining = Number.POSITIVE_INFINITY;
    this.beginExecutionDeadline(this.initDeadlineMs);
    this.runProgram(this.preset.ir.programs.init, this.createEnv(zeroSignals));

    // MilkDrop reloads every built-in per-frame variable before running
    // per_frame code, so `cx = cx + sin(time)` oscillates around its base
    // instead of integrating into a random walk. The base is the preset's
    // numeric fields as amended by the init program (init writes to built-ins
    // become the new defaults, matching MilkDrop's post-init state capture).
    // User variables (and q/t/reg/megabuf) persist across frames, and
    // `basstime` is conventionally a user accumulator despite having a
    // default, so it persists too.
    // `basstime` is skipped rather than deleted afterwards: `delete` would move
    // this object into V8 dictionary mode, and it is enumerated on every frame.
    this.perFrameBaseValues = {};
    for (const key in DEFAULT_MILKDROP_STATE) {
      if (key === 'basstime') continue;
      this.perFrameBaseValues[key] = this.state[key] ?? 0;
    }
    for (const key in this.preset.ir.numericFields) {
      if (key === 'basstime') continue;
      this.perFrameBaseValues[key] = this.state[key] ?? 0;
    }
    this.perFrameBaseKeys = Object.keys(this.perFrameBaseValues);
    this.perFrameBaseNumbers = this.perFrameBaseKeys.map(
      (key) => this.perFrameBaseValues[key] ?? 0,
    );
    this.perFrameBaseKeyIndex = new Map(
      this.perFrameBaseKeys.map((key, index) => [key, index]),
    );

    this.waveState.customWaveTAfterInit = [];
    this.preset.ir.customWaves.forEach((wave, index) => {
      const initLocals = this.waveState.customWaveLocals[index] ?? {};
      this.runProgram(
        wave.programs.init,
        this.createEnv(zeroSignals, initLocals, { reuseExtraAsEnv: true }),
        initLocals,
        initLocals,
      );
      // Capture t1-t8 values after each wave init
      const waveLocals = this.waveState.customWaveLocals[index];
      const tSnapshot: MutableState = {};
      for (let t = 1; t <= 8; t += 1) {
        tSnapshot[`t${t}`] = waveLocals?.[`t${t}`] ?? 0;
      }
      this.waveState.customWaveTAfterInit[index] = tSnapshot;
    });

    this.shapeState.customShapeTAfterInit = [];
    this.shapeState.customShapeBaseFields = [];
    this.preset.ir.customShapes.forEach((shape, index) => {
      const initLocals = this.shapeState.customShapeLocals[index] ?? {};
      this.runProgram(
        shape.programs.init,
        this.createEnv(zeroSignals, initLocals, { reuseExtraAsEnv: true }),
        initLocals,
        initLocals,
      );
      // Capture t1-t8 values after each shape init
      const shapeLocals = this.shapeState.customShapeLocals[index];
      const tSnapshot: MutableState = {};
      for (let t = 1; t <= 8; t += 1) {
        tSnapshot[`t${t}`] = shapeLocals?.[`t${t}`] ?? 0;
      }
      this.shapeState.customShapeTAfterInit[index] = tSnapshot;
      // And the shape's base fields, which every frame's shape code reloads
      // before it runs. Snapshotted *after* init, not from the raw shapecode:
      // an init program writing `ang = tex_ang` is amending the base, exactly
      // as the per-frame variable reload does for the main equation set.
      const baseSnapshot: MutableState = {};
      for (const key of CUSTOM_SHAPE_BASE_FIELD_KEYS) {
        baseSnapshot[key] = shapeLocals?.[key] ?? 0;
      }
      this.shapeState.customShapeBaseFields[index] = baseSnapshot;
    });
    this.endExecutionDeadline();
  }

  /**
   * Live-apply one numeric field without a recompile.
   *
   * The per-frame reload (`restorePerFrameBaseValues`) resets every built-in
   * to its base before each step, so a bare `state` write would be gone next
   * frame. Writing the base too makes the value stick until the next commit.
   * User variables and q/t registers are not in the base set and persist on
   * their own, so they only need the state/register write.
   */
  setField(key: string, value: number): void {
    const normalized = normalizeProgramAssignmentTarget(key);
    this.state[normalized] = value;
    if (objectHasOwn(this.registers, normalized)) {
      this.registers[normalized] = value;
    }
    const baseIndex = this.perFrameBaseKeyIndex.get(normalized);
    if (baseIndex !== undefined) {
      this.perFrameBaseValues[normalized] = value;
      this.perFrameBaseNumbers[baseIndex] = value;
    }
    this.frameVariablesSnapshot = null;
  }

  /**
   * Read a live field's current value. Mirrors `setField`'s normalisation so
   * a caller that writes with one name can read it back with the same name.
   * Returns undefined for a name the preset does not currently hold.
   */
  getField(key: string): number | undefined {
    const normalized = normalizeProgramAssignmentTarget(key);
    const value = this.state[normalized];
    return typeof value === 'number' && Number.isFinite(value)
      ? value
      : undefined;
  }

  /**
   * Read the per-frame base value `setField` writes, before the preset's own
   * equations run. A gesture that will write back through `setField` must
   * start from this value, not the evaluated state, or an equation that
   * recomputes the field applies twice.
   */
  getBaseField(key: string): number | undefined {
    const normalized = normalizeProgramAssignmentTarget(key);
    const value = this.perFrameBaseValues[normalized];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const state = this.state[normalized];
    return typeof state === 'number' && Number.isFinite(state)
      ? state
      : undefined;
  }

  getStateSnapshot() {
    const snapshot: MutableState = {
      ...this.state,
      ...this.registers,
    };
    for (
      let index = 0;
      index < this.waveState.customWaveLocals.length;
      index += 1
    ) {
      const waveState = this.waveState.customWaveLocals[index];
      if (!waveState) {
        continue;
      }
      for (const key in waveState) {
        if (objectHasOwn(waveState, key)) {
          snapshot[`wave${index + 1}_${key}`] = waveState[key] ?? 0;
        }
      }
    }
    for (
      let index = 0;
      index < this.shapeState.customShapeLocals.length;
      index += 1
    ) {
      const shapeState = this.shapeState.customShapeLocals[index];
      if (!shapeState) {
        continue;
      }
      for (const key in shapeState) {
        if (objectHasOwn(shapeState, key)) {
          snapshot[`shape${index + 1}_${key}`] = shapeState[key] ?? 0;
        }
      }
    }
    return snapshot;
  }

  private seedCustomWaveState(
    wave: MilkdropWaveDefinition,
    target?: MutableState,
  ) {
    return seedCustomWaveFields(wave, this.state, target);
  }

  private seedCustomShapeState(shape: MilkdropShapeDefinition) {
    return seedCustomShapeFields(shape, this.state);
  }

  private prepareSignalEnv(signals: MilkdropRuntimeSignals) {
    // Under relationship lock, preset-facing time/frame are pinned, so the
    // frame/time cache key would otherwise trip and freeze every signal —
    // including audio. Bypass the cache so the env keeps syncing fresh audio
    // while the clock stays put.
    if (
      !signals.relationshipLock &&
      this.lastPreparedSignalSource === signals &&
      this.lastPreparedSignalFrame === signals.frame &&
      this.lastPreparedSignalTime === signals.time
    ) {
      return;
    }

    this.lastPreparedSignalSource = signals;
    this.lastPreparedSignalFrame = signals.frame;
    this.lastPreparedSignalTime = signals.time;

    const meshDensity = getMeshDensity(this.state, this.detailScale);
    syncSignalEnvironment(
      signals,
      this.signalEnv,
      meshDensity,
      this.presetProgress,
    );
  }

  private createEnv(
    signals: MilkdropRuntimeSignals,
    extra: Record<string, number> = {},
    options: {
      reuseExtraAsEnv?: boolean;
    } = {},
  ) {
    this.prepareSignalEnv(signals);
    if (options.reuseExtraAsEnv) {
      // Persistent locals (shape/wave state) pass through here every frame.
      // Re-setting an unchanged prototype is semantically a no-op, but V8
      // treats prototype mutation as a deopt trigger for every later
      // property access on the object (see geometry-builder.ts), so only
      // write it when the prototype actually changes.
      if (Object.getPrototypeOf(extra) !== this.signalEnv) {
        Object.setPrototypeOf(extra, this.signalEnv);
      }
      return extra as MutableState;
    }
    const env = Object.create(this.signalEnv) as MutableState;
    Object.assign(env, extra);
    return env;
  }

  /** Reused across frames: the flat env consumer (buildShaderControls) reads
   * it synchronously and the program fallback spreads it into its own copy,
   * so nothing retains the object between frames. Rebuilding it fresh was
   * ~7% of total CPU (2026-08-18 rAF profile) — ~300 properties into a new
   * dictionary-mode object every frame; overwriting a stable-shape scratch
   * object costs only the value stores. Keys are only ever added (state and
   * registers never delete), so stale keys cannot survive. */
  private flatEnvScratch: MutableState | null = null;

  private createFlatEnv(
    signals: MilkdropRuntimeSignals,
    extra: Record<string, number> = {},
  ) {
    this.prepareSignalEnv(signals);
    let env = this.flatEnvScratch;
    if (!env || Object.getPrototypeOf(env) !== this.signalEnv) {
      env = Object.create(this.signalEnv) as MutableState;
      this.flatEnvScratch = env;
    }
    Object.assign(env, this.state, this.registers, this.signalEnv, extra);
    return env;
  }

  /**
   * Starts the wall-clock window for a step or a preset's init programs.
   * `remaining` is refilled separately by the caller (frames share an
   * iteration budget; init lifts it). The deadline is absolute, so nested
   * program calls all compare against the same instant.
   */
  private beginExecutionDeadline(durationMs: number): void {
    this.executionDeadlineMs = Date.now() + durationMs;
    this.executionBudgetExceeded = false;
    this.loopBudget.deadlineMs = this.executionDeadlineMs;
    this.loopBudget.deadlineExceeded = false;
  }

  private endExecutionDeadline(): void {
    if (this.loopBudget.deadlineExceeded) {
      this.executionBudgetExceeded = true;
    }
    this.executionDeadlineMs = null;
    this.loopBudget.deadlineMs = null;
    this.loopBudget.deadlineExceeded = false;
  }

  /**
   * True when the last step or init stopped at its wall-clock deadline.
   * The frame is still renderable — it is truncated, not corrupt — but the
   * caller can tell a complete step from one that ran out of time.
   */
  getExecutionBudgetExceeded(): boolean {
    return this.executionBudgetExceeded;
  }

  private runProgram(
    block: MilkdropCompiledPreset['ir']['programs']['init'],
    env: MutableState,
    locals: MutableState | null = null,
    /** Where writes to q1..q32 go. */
    registers: MutableState = this.registers,
  ) {
    // Once the step's deadline has passed, skip the remaining per-vertex and
    // per-sample calls. The loop guard stops work inside a call; this stops
    // the frame from paying for thousands of calls that can no longer finish.
    if (
      this.executionDeadlineMs !== null &&
      Date.now() >= this.executionDeadlineMs
    ) {
      this.executionBudgetExceeded = true;
      this.loopBudget.deadlineExceeded = true;
      return;
    }
    let program = this.lastProgram;
    if (program === null || block !== this.lastProgramBlock) {
      program = compileMilkdropProgram(block, VM_PROGRAM_OPTIONS);
      this.lastProgramBlock = block;
      this.lastProgram = program;
    }
    program(
      env as Record<string, number>,
      this.state as Record<string, number>,
      registers as Record<string, number>,
      (locals ?? null) as Record<string, number> | null,
      this.megabuf,
      this.gmegabuf,
      this.randomCell,
      this.loopBudget,
    );
  }

  private supportsProceduralWave(drawMode: 'line' | 'dots') {
    const plan = this.getEffectiveWebGpuDescriptorPlan();
    return (
      this.renderBackend === 'webgpu' &&
      drawMode === 'line' &&
      Boolean(
        plan?.proceduralWaves.some((entry) => entry.target === 'main-wave'),
      )
    );
  }

  private getProceduralCustomWaveDescriptor(
    wave: MilkdropWaveDefinition,
    drawMode: 'line' | 'dots',
  ): MilkdropProceduralWaveDescriptorPlan | null {
    const plan = this.getEffectiveWebGpuDescriptorPlan();
    if (this.renderBackend !== 'webgpu' || drawMode !== 'line') {
      return null;
    }
    return (
      plan?.proceduralWaves.find(
        (entry) =>
          entry.target === 'custom-wave' && entry.slotIndex === wave.index,
      ) ?? null
    );
  }

  private getProceduralMeshDescriptorPlan() {
    return this.getEffectiveWebGpuDescriptorPlan()?.proceduralMesh ?? null;
  }

  private getProceduralMotionVectorDescriptorPlan() {
    return (
      this.getEffectiveWebGpuDescriptorPlan()?.proceduralMotionVectors ?? null
    );
  }

  private createFrameCallbacks() {
    return {
      supportsProceduralWave: this.supportsProceduralWave.bind(this),
      runProgram: this.runProgram.bind(this),
      createEnv: this.createEnv.bind(this),
      createFlatEnv: this.createFlatEnv.bind(this),
      seedCustomWaveState: this.seedCustomWaveState.bind(this),
      seedCustomShapeState: this.seedCustomShapeState.bind(this),
      getProceduralCustomWaveDescriptor:
        this.getProceduralCustomWaveDescriptor.bind(this),
    };
  }

  /** Restores built-in per-frame variables to the preset's base values before
   * a per-frame run (MilkDrop reload semantics). Mutates `this.state` in place
   * so the `registers` prototype chain stays intact. */
  private restorePerFrameBaseValues() {
    const keys = this.perFrameBaseKeys;
    const values = this.perFrameBaseNumbers;
    const state = this.state;
    for (let i = 0; i < keys.length; i += 1) {
      state[keys[i]] = values[i];
    }
  }

  async stepAsync(
    signals: MilkdropRuntimeSignals,
  ): Promise<MilkdropFrameState> {
    this.loopBudget.remaining = FRAME_LOOP_ITERATION_BUDGET;
    this.beginExecutionDeadline(this.frameDeadlineMs);
    this.advancePresetClock(signals.time);
    this.restorePerFrameBaseValues();

    if (
      this.renderBackend === 'webgpu' &&
      this.webgpuOptimizationFlags.gpuComputeVM &&
      this.gpuRunner.isInitialized()
    ) {
      // GPU-resident state accumulated last frame's per-frame writes; upload
      // the restored CPU mirror so the reset applies there too.
      this.gpuRunner.syncState(this.state, this.registers, this.randomCell.s);
      const result = await this.gpuRunner.dispatch(
        signals,
        this.presetProgress,
      );
      Object.assign(this.state, result.state);
      Object.assign(this.registers, result.registers);
      this.randomCell.s = result.randomState;
      this.prepareSignalEnv(signals);
    } else {
      this.runProgram(
        this.preset.ir.programs.perFrame,
        this.createEnv(signals),
      );
    }
    const frame = this.buildFrame(signals);
    this.endExecutionDeadline();
    return frame;
  }

  step(signals: MilkdropRuntimeSignals): MilkdropFrameState {
    this.loopBudget.remaining = FRAME_LOOP_ITERATION_BUDGET;
    this.beginExecutionDeadline(this.frameDeadlineMs);
    this.advancePresetClock(signals.time);
    this.restorePerFrameBaseValues();
    this.runProgram(this.preset.ir.programs.perFrame, this.createEnv(signals));

    const frame = this.buildFrame(signals);
    this.endExecutionDeadline();
    return frame;
  }

  private buildFrame(signals: MilkdropRuntimeSignals): MilkdropFrameState {
    const { visual: mainWave, procedural: proceduralMainWave } = buildMainWave({
      state: this.state,
      signals,
      detailScale: this.detailScale,
      waveState: this.waveState,
      supportsProceduralWave: this.frameCallbacks.supportsProceduralWave,
    });
    // Hidden from the editor (muted, or another element soloed). Its alpha is
    // rebuilt every frame, so zeroing it here lasts exactly one frame.
    if (isElementHidden(this.preset.source.id, 'main-wave')) {
      mainWave.alpha = 0;
      if (proceduralMainWave) {
        proceduralMainWave.alpha = 0;
      }
    }

    const proceduralMeshPlan = this.getProceduralMeshDescriptorPlan();
    const proceduralMotionVectorPlan =
      this.getProceduralMotionVectorDescriptorPlan();
    const meshField = buildMeshField({
      state: this.state,
      preset: this.preset,
      signals,
      detailScale: this.detailScale,
      geometryState: this.geometryState,
      runProgram: this.frameCallbacks.runProgram,
      createEnv: this.frameCallbacks.createEnv,
      proceduralMeshPlan,
    });
    const gpuGeometry = buildGpuGeometryHints({
      state: this.state,
      preset: this.preset,
      meshField,
      signals,
      detailScale: this.detailScale,
      proceduralMotionVectorPlan,
    });
    gpuGeometry.mainWave = proceduralMainWave;

    const customWaves = buildCustomWaves({
      preset: this.preset,
      signals,
      detailScale: this.detailScale,
      waveState: this.waveState,
      runProgram: this.frameCallbacks.runProgram,
      createEnv: this.frameCallbacks.createEnv,
      seedCustomWaveState: this.frameCallbacks.seedCustomWaveState,
      getProceduralCustomWaveDescriptor:
        this.frameCallbacks.getProceduralCustomWaveDescriptor,
    });
    const mesh = buildMesh({
      state: this.state,
      meshField,
      geometryState: this.geometryState,
      aspect: signals.aspect ?? 1,
    });
    const motionVectors = buildMotionVectors({
      state: this.state,
      preset: this.preset,
      signals,
      meshField,
      geometryState: this.geometryState,
      runProgram: this.frameCallbacks.runProgram,
      createEnv: this.frameCallbacks.createEnv,
      proceduralMotionVectorPlan,
    });
    const shapes = buildShapes({
      preset: this.preset,
      state: this.state,
      signals,
      shapeState: this.shapeState,
      runProgram: this.frameCallbacks.runProgram,
      createEnv: this.frameCallbacks.createEnv,
      seedCustomShapeState: this.frameCallbacks.seedCustomShapeState,
    });
    const borders = buildBorders(this.state, this.declaredBorderKeys);
    // Borders and motion vectors hidden from the editor are still built, so
    // the motion vectors' history carries on, and are left out of the frame.
    const hideBorders = isElementHidden(this.preset.source.id, 'borders');
    const hideMotionVectors = isElementHidden(
      this.preset.source.id,
      'motion-vectors',
    );
    if (hideMotionVectors) {
      gpuGeometry.motionVectorField = null;
    }
    const post = buildPost({
      preset: this.preset,
      state: this.state,
      signals,
      createEnv: this.frameCallbacks.createFlatEnv,
      backend: this.renderBackend,
    });

    this.frameVariablesSnapshot = null;
    this.frameCommonVars.mv_r = this.state.mv_r;
    this.frameCommonVars.mv_g = this.state.mv_g;
    this.frameCommonVars.mv_b = this.state.mv_b;
    this.frameCommonVars.mv_a = this.state.mv_a;

    const frameState: MilkdropFrameState = buildMilkdropFrameState({
      presetId: this.preset.source.id,
      title: this.preset.title,
      background: color(
        clamp(this.state.bg_r ?? 0, 0, 1),
        clamp(this.state.bg_g ?? 0, 0, 1),
        clamp(this.state.bg_b ?? 0, 0, 1),
      ),
      waveform: mainWave,
      mainWave,
      customWaves: customWaves.visual,
      mesh,
      shapes,
      borders: hideBorders ? [] : borders,
      motionVectors: hideMotionVectors ? [] : motionVectors,
      post,
      signals,
      progress: this.presetProgress,
      variables: this.variablesProxy,
      warpField: presetNeedsWarpMesh(this.preset)
        ? buildWarpField(meshField, this.geometryState)
        : null,
      compatibility: this.preset.ir.compatibility,
      gpuGeometry,
    });
    gpuGeometry.customWaves = customWaves.procedural;

    return frameState;
  }
}

export function createMilkdropVM(
  preset: MilkdropCompiledPreset,
  webgpuOptimizationFlags: MilkdropWebGpuOptimizationFlags = DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
  executionOptions: MilkdropVMExecutionOptions = {},
) {
  return new MilkdropPresetVM(
    preset,
    webgpuOptimizationFlags,
    executionOptions,
  );
}
