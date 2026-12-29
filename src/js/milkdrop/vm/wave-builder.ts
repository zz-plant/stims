/**
 * Wave Visual & Geometry Builder — generates the main oscilloscope ribbon and
 * custom per-point waveform samples driven by EEL2 equations and audio signal
 * spectrum buffers.
 */

import { isElementHidden } from '../render-isolation';
import type {
  MilkdropCompiledPreset,
  MilkdropGpuFieldSignalInputs,
  MilkdropProceduralCustomWaveVisual,
  MilkdropProceduralWaveDescriptorPlan,
  MilkdropRuntimeSignals,
  MilkdropWaveDefinition,
  MilkdropWaveVisual,
} from '../types';
import { customWaveSound, fillCustomWaveSamples } from './custom-wave-samples';
import { buildMainWaveFrame } from './frame-generation';
import {
  clamp,
  customElementShadowedSignals,
  MAIN_WAVE_FRAME_HISTORY_SIZE,
  type MutableState,
  reloadCustomElementSignals,
  thickLinePixels,
  type WaveBuilderState,
} from './shared';

const BALANCED_CUSTOM_WAVE_SAMPLE_LIMIT = 1024;
const HIGH_DETAIL_CUSTOM_WAVE_SAMPLE_LIMIT = 2048;
const HIGH_DETAIL_WAVE_THRESHOLD = 1.5;

export function getCustomWaveSampleLimit(detailScale: number) {
  return detailScale >= HIGH_DETAIL_WAVE_THRESHOLD
    ? HIGH_DETAIL_CUSTOM_WAVE_SAMPLE_LIMIT
    : BALANCED_CUSTOM_WAVE_SAMPLE_LIMIT;
}

// Custom-wave geometry runs in MilkDrop clip space (y up, 0 = bottom); only
// the finished positions are mapped to scene units (milkdropToSceneX/Y).
const toClip = (value: number) => (value - 0.5) * 2;

/** `value1` and `value2` of the wave being built. */
let samplesLeft = new Float32Array(0);
let samplesRight = new Float32Array(0);

export function buildMainWave({
  state,
  signals,
  detailScale,
  waveState,
  supportsProceduralWave,
}: {
  state: MutableState;
  signals: MilkdropRuntimeSignals;
  detailScale: number;
  waveState: WaveBuilderState;
  supportsProceduralWave: (drawMode: 'line' | 'dots') => boolean;
}) {
  const drawMode = (state.wave_usedots ?? 0) >= 0.5 ? 'dots' : 'line';
  const nextFrameIndex =
    (waveState.mainWaveFrameIndex + 1) % MAIN_WAVE_FRAME_HISTORY_SIZE;
  const built = buildMainWaveFrame({
    state,
    signals,
    detailScale,
    previousSamples: waveState.lastWaveSamples,
    previousMomentum: waveState.lastWaveMomentum,
    buffers: waveState.buffers,
    useProcedural: supportsProceduralWave(drawMode),
    reusableVisual: waveState.mainWaveVisualFrames[nextFrameIndex],
    reusableProcedural: waveState.proceduralMainWaveFrames[nextFrameIndex],
  });
  waveState.mainWaveFrameIndex = nextFrameIndex;
  waveState.mainWaveVisualFrames[nextFrameIndex] = built.visual;
  if (built.procedural) {
    waveState.proceduralMainWaveFrames[nextFrameIndex] = built.procedural;
  }
  waveState.lastWaveSamples = built.nextSamples;
  waveState.lastWaveMomentum = built.nextMomentum;
  return {
    visual: built.visual,
    procedural: built.procedural,
  };
}

const RESET_FOR_EACH_POINT =
  /^(?:[qtv]\d+|reg\d+|sample|value[12]?|x|y|r|g|b|a|rad|ang|enabled|samples|sep|spectrum|usedots|additive|thick|scaling|smoothing|mystery)$/u;

const pointVariablesByWave = new WeakMap<
  MilkdropWaveDefinition,
  readonly string[]
>();

/** The variables a wave's per-point code makes up for itself and writes. */
function pointVariables(wave: MilkdropWaveDefinition) {
  let names = pointVariablesByWave.get(wave);
  if (!names) {
    names = [
      ...new Set(wave.programs.perPoint.statements.map(({ target }) => target)),
    ].filter((name) => !RESET_FOR_EACH_POINT.test(name));
    pointVariablesByWave.set(wave, names);
  }
  return names;
}

/** Copies only the frame-constant registers the lowered per-point program
 * reads (`registerInputs`), into a pooled object so a steady preset does not
 * allocate one map per wave per frame. */
function collectCustomWaveFieldRegisters(
  frameLocals: MutableState,
  program: { registerInputs?: readonly string[] } | null | undefined,
  reuse: MilkdropProceduralCustomWaveVisual['registers'],
): MilkdropProceduralCustomWaveVisual['registers'] {
  const inputs = program?.registerInputs;
  if (!inputs || inputs.length === 0) {
    return undefined;
  }
  const registers: Partial<Record<string, number>> = reuse ?? {};
  for (const name of inputs) {
    registers[name] = frameLocals[name] ?? 0;
  }
  return registers;
}

export function buildCustomWaves({
  preset,
  signals,
  detailScale,
  waveScale,
  waveState,
  runProgram,
  createEnv,
  seedCustomWaveState,
  getProceduralCustomWaveDescriptor,
}: {
  preset: MilkdropCompiledPreset;
  signals: MilkdropRuntimeSignals;
  detailScale: number;
  /** The preset's `wave_scale`, which MilkDrop applies to custom waves too. */
  waveScale: number;
  waveState: WaveBuilderState;
  runProgram: (
    block: MilkdropCompiledPreset['ir']['programs']['init'],
    env: MutableState,
    locals?: MutableState | null,
    registers?: MutableState,
  ) => void;
  createEnv: (
    signals: MilkdropRuntimeSignals,
    extra?: Record<string, number>,
    options?: {
      reuseExtraAsEnv?: boolean;
    },
  ) => MutableState;
  seedCustomWaveState: (
    wave: MilkdropWaveDefinition,
    target?: MutableState,
  ) => MutableState;
  getProceduralCustomWaveDescriptor: (
    wave: MilkdropWaveDefinition,
    drawMode: 'line' | 'dots',
  ) => MilkdropProceduralWaveDescriptorPlan | null;
}): {
  visual: MilkdropWaveVisual[];
  procedural: MilkdropProceduralCustomWaveVisual[];
} {
  const nextFrameIndex = (waveState.customWaveFrameIndex ^ 1) as 0 | 1;
  const waves = waveState.customWaveVisualFrames[nextFrameIndex];
  const proceduralWaves = waveState.proceduralCustomWaveFrames[nextFrameIndex];
  const soundFor = customWaveSound(signals);
  let visualWaveCount = 0;
  let proceduralWaveCount = 0;

  for (let index = 0; index < preset.ir.customWaves.length; index += 1) {
    const wave = preset.ir.customWaves[index];
    if (!wave) {
      continue;
    }

    // Reload base values from wave definition each frame, writing into a
    // pooled object (one per wave slot) instead of allocating a fresh ~21-key
    // locals per wave per frame. Every key is overwritten in the same order, so
    // the merge below sees identical contents to a fresh seed.
    const baseLocals = seedCustomWaveState(
      wave,
      waveState.customWaveBaseLocalsPool[index],
    );
    // Never let a pooled seed become the persistent locals object (that would
    // alias two waves' state on the rare path where the slot is unseeded).
    const frameLocals = waveState.customWaveLocals[index] ?? {};

    // Merge base values into frame locals (preserves per-frame user vars)
    for (const key in baseLocals) {
      frameLocals[key] = baseLocals[key];
    }

    // Restore t1-t8 from post-init snapshot
    const tAfterInit = waveState.customWaveTAfterInit[index];
    if (tAfterInit) {
      for (let t = 1; t <= 8; t += 1) {
        frameLocals[`t${t}`] = tAfterInit[`t${t}`] ?? 0;
      }
    }

    const frameEnv = createEnv(signals, frameLocals, {
      reuseExtraAsEnv: true,
    });
    reloadCustomElementSignals(
      frameEnv,
      customElementShadowedSignals(wave.programs),
    );
    runProgram(wave.programs.perFrame, frameEnv, frameLocals, frameLocals);
    waveState.customWaveLocals[index] = frameLocals;

    // Solo/mute from the editor: skipped exactly as `enabled=0` would be, after
    // its per-frame code has run.
    if (
      (frameLocals.enabled ?? 0) < 0.5 ||
      isElementHidden(preset.source.id, 'wave', wave.index)
    ) {
      continue;
    }

    const drawMode = (frameLocals.usedots ?? 0) >= 0.5 ? 'dots' : 'line';
    const sep = Math.floor(frameLocals.sep ?? 0);
    const span = Math.floor(frameLocals.samples ?? 512) - sep;
    if (span < (drawMode === 'dots' ? 1 : 2)) {
      continue;
    }
    const sampleCount = clamp(
      Math.round(span * detailScale),
      Math.min(span, 8),
      getCustomWaveSampleLimit(detailScale),
    );
    const aspect = signals.aspect ?? 1;
    // MilkDrop has no resting place for a custom wave but the middle. Stims'
    // own `wavecode_N_x`/`_y` fields move it; x and y that per-frame code left
    // behind do not.
    const originX = baseLocals.x ?? 0.5;
    const originY = baseLocals.y ?? 0.5;
    const centerX = toClip(originX);
    const centerY = toClip(originY);
    const scaling = frameLocals.scaling ?? 1;
    const additive = (frameLocals.additive ?? 0) >= 0.5;
    const waveAlpha = clamp(frameLocals.a ?? 1, 0, 1);

    const visualWave = waveState.customWaveVisualPool[visualWaveCount] ?? {
      positions: new Float32Array(0),
      color: { r: 1, g: 1, b: 1, a: 1 },
      alpha: waveAlpha,
      thickness: 1,
      drawMode,
      additive,
      pointSize: 1,
      spectrum: false,
    };
    waveState.customWaveVisualPool[visualWaveCount] = visualWave;
    if (!visualWave.color) {
      visualWave.color = { r: 1, g: 1, b: 1, a: 1 };
    }
    const waveColor = visualWave.color;
    waveColor.r = clamp(frameLocals.r ?? 1, 0, 1);
    waveColor.g = clamp(frameLocals.g ?? 1, 0, 1);
    waveColor.b = clamp(frameLocals.b ?? 1, 0, 1);
    waveColor.a = clamp(frameLocals.a ?? 0.4, 0, 1);

    const thickness = thickLinePixels(frameLocals.thick, 6);
    const fieldDescriptor = getProceduralCustomWaveDescriptor(wave, drawMode);
    // A wave moved by a field program is a one-pixel GPU line. MilkDrop draws
    // a thick wave four times over, a pixel apart, which the geometry built
    // here reproduces.
    const proceduralDescriptor =
      thickness > 1 && fieldDescriptor?.fieldProgram ? null : fieldDescriptor;
    const useProcedural = proceduralDescriptor !== null;
    // Non-reuse createEnv builds the copy with Object.create(signalEnv) so
    // the object is BORN with the right prototype. The previous
    // `{...frameLocals}` + reuseExtraAsEnv path guaranteed a
    // Object.setPrototypeOf on a fresh object every wave every frame — the
    // exact V8 deopt the reuse path's comment warns about — right before a
    // several-hundred-iteration per-point loop reads from it.
    const pointEnv = useProcedural ? null : createEnv(signals, frameLocals);
    const pointLocals = pointEnv ?? { ...frameLocals };
    waveState.pointLocalsScratch = pointLocals;

    let positions = useProcedural ? null : visualWave.positions;
    const visualWaveWithColorCache = visualWave as MilkdropWaveVisual & {
      _colorsCache?: number[] | Float32Array;
    };
    let pointColors = useProcedural
      ? null
      : visualWaveWithColorCache._colorsCache;
    if (!useProcedural && !pointColors) {
      pointColors = new Float32Array(0);
      visualWaveWithColorCache._colorsCache = pointColors;
    }
    let hasPerPointColors = false;
    let hasPerPointAlpha = false;

    if (positions) {
      const targetLength = sampleCount * 3;
      if (positions instanceof Float32Array) {
        if (positions.length !== targetLength) {
          positions = new Float32Array(targetLength);
          visualWave.positions = positions;
        }
      } else if (Array.isArray(positions)) {
        if (positions.length !== targetLength) {
          positions.length = targetLength;
        }
      } else {
        positions = new Float32Array(targetLength);
        visualWave.positions = positions;
      }
    }

    if (pointColors) {
      // Four floats per point, not three: the per-point block's alpha rides in
      // the fourth slot (see MilkdropWaveVisual.colors).
      const targetLength = sampleCount * 4;
      if (pointColors instanceof Float32Array) {
        if (pointColors.length !== targetLength) {
          pointColors = new Float32Array(targetLength);
          visualWaveWithColorCache._colorsCache = pointColors;
        }
      } else if (Array.isArray(pointColors)) {
        if (pointColors.length !== targetLength) {
          pointColors.length = targetLength;
        }
      } else {
        pointColors = new Float32Array(targetLength);
        visualWaveWithColorCache._colorsCache = pointColors;
      }
    }

    const proceduralWave = useProcedural
      ? (waveState.proceduralCustomWavePool[proceduralWaveCount] ?? {
          samples: new Float32Array(0),
          sampleValues2: new Float32Array(0),
          spectrum: false,
          centerX,
          centerY,
          scaling,
          mystery: 0,
          time: signals.time,
          sampleCount,
          signals: {
            time: 0,
            frame: 0,
            fps: 0,
            bass: 0,
            mid: 0,
            mids: 0,
            treble: 0,
            bassAtt: 0,
            midAtt: 0,
            midsAtt: 0,
            trebleAtt: 0,
            beat: 0,
            beatPulse: 0,
            rms: 0,
            vol: 0,
            music: 0,
            weightedEnergy: 0,
          },
          fieldProgram: null,
          color: { r: 1, g: 1, b: 1, a: 1 },
          alpha: waveAlpha,
          additive,
          thickness: 1,
        })
      : null;
    if (useProcedural && proceduralWave) {
      waveState.proceduralCustomWavePool[proceduralWaveCount] = proceduralWave;
    }
    let proceduralSamples = proceduralWave?.samples ?? null;
    let proceduralSampleValues2 = proceduralWave?.sampleValues2 ?? null;
    if (proceduralSamples) {
      if (
        !(proceduralSamples instanceof Float32Array) ||
        proceduralSamples.length !== sampleCount
      ) {
        proceduralSamples = new Float32Array(sampleCount);
        if (proceduralWave) {
          proceduralWave.samples = proceduralSamples;
        }
      }
    }
    if (proceduralSampleValues2) {
      if (
        !(proceduralSampleValues2 instanceof Float32Array) ||
        proceduralSampleValues2.length !== sampleCount
      ) {
        proceduralSampleValues2 = new Float32Array(sampleCount);
        if (proceduralWave) {
          proceduralWave.sampleValues2 = proceduralSampleValues2;
        }
      }
    }
    const useSpectrum = (frameLocals.spectrum ?? 0) >= 0.5;
    if (samplesLeft.length < sampleCount) {
      samplesLeft = new Float32Array(sampleCount);
      samplesRight = new Float32Array(sampleCount);
    }
    fillCustomWaveSamples(
      soundFor(useSpectrum),
      {
        span,
        count: sampleCount,
        sep,
        useSpectrum,
        scaling,
        waveScale,
        smoothing: frameLocals.smoothing ?? 0.5,
      },
      samplesLeft,
      samplesRight,
    );

    // Initialize per-point locals from frame locals (t/v carry point-to-point)
    pointLocals.t1 = frameLocals.t1 ?? 0;
    pointLocals.t2 = frameLocals.t2 ?? 0;
    pointLocals.t3 = frameLocals.t3 ?? 0;
    pointLocals.t4 = frameLocals.t4 ?? 0;
    pointLocals.t5 = frameLocals.t5 ?? 0;
    pointLocals.t6 = frameLocals.t6 ?? 0;
    pointLocals.t7 = frameLocals.t7 ?? 0;
    pointLocals.t8 = frameLocals.t8 ?? 0;
    pointLocals.v1 = frameLocals.v1 ?? 0;
    pointLocals.v2 = frameLocals.v2 ?? 0;
    pointLocals.v3 = frameLocals.v3 ?? 0;
    pointLocals.v4 = frameLocals.v4 ?? 0;
    pointLocals.v5 = frameLocals.v5 ?? 0;
    pointLocals.v6 = frameLocals.v6 ?? 0;
    pointLocals.v7 = frameLocals.v7 ?? 0;
    pointLocals.v8 = frameLocals.v8 ?? 0;

    const invSampleMax = 1 / Math.max(1, sampleCount - 1);
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const aspectFactorX = 2 * Math.max(1, safeAspect);
    const aspectFactorY = 2 * Math.max(1, 1 / safeAspect);
    let writeIndex = 0;
    let colorIndex = 0;

    for (let point = 0; point < sampleCount; point += 1) {
      const sample = point * invSampleMax;
      const value1 = samplesLeft[point] as number;
      const value2 = samplesRight[point] as number;
      if (proceduralSamples) {
        proceduralSamples[point] = value1;
        if (proceduralSampleValues2) {
          proceduralSampleValues2[point] = value2;
        }
        continue;
      }

      // Update audio-sample-driven and geometry values per point
      // (t/v already initialized above and carry between points)
      pointLocals.sample = sample;
      pointLocals.value = value1;
      pointLocals.value1 = value1;
      pointLocals.value2 = value2;
      // A point starts at the left sample across and the right sample up, and
      // the per-point block moves it from there. It reads (and may write) x/y
      // in MilkDrop [0,1] space, y up as projectM and Butterchurn draw custom
      // waves (unlike the mesh's per-pixel y); rad/ang measure distance from
      // screen centre in clip space.
      pointLocals.x = originX + value1;
      pointLocals.y = originY + value2;
      pointLocals.r = waveColor.r;
      pointLocals.g = waveColor.g;
      pointLocals.b = waveColor.b;
      pointLocals.a = waveAlpha;
      const clipX = toClip(pointLocals.x);
      const clipY = toClip(pointLocals.y);
      pointLocals.rad = Math.sqrt(clipX * clipX + clipY * clipY);
      pointLocals.ang = Math.atan2(clipY, clipX);
      if (pointEnv) {
        runProgram(wave.programs.perPoint, pointEnv, pointLocals, pointLocals);
      }
      if (positions) {
        positions[writeIndex] = (pointLocals.x - 0.5) * aspectFactorX;
        positions[writeIndex + 1] = (pointLocals.y - 0.5) * aspectFactorY;
        positions[writeIndex + 2] = 0.28;
        writeIndex += 3;
      }
      if (pointColors) {
        const pointR = clamp(pointLocals.r, 0, 1);
        const pointG = clamp(pointLocals.g ?? waveColor.g, 0, 1);
        const pointB = clamp(pointLocals.b ?? waveColor.b, 0, 1);
        // `pointLocals.a` was seeded with waveAlpha before the block ran, so
        // a block that never touches `a` reads back unchanged and the wave
        // keeps its authored alpha. A block that does write `a` — 629 of the
        // 2686 bundled presets — used to have that write thrown away, which
        // drew every point at full wave alpha and over-injected the feedback
        // loop by orders of magnitude.
        const pointA = clamp(pointLocals.a ?? waveAlpha, 0, 1);
        pointColors[colorIndex] = pointR;
        pointColors[colorIndex + 1] = pointG;
        pointColors[colorIndex + 2] = pointB;
        pointColors[colorIndex + 3] = pointA;
        colorIndex += 4;
        hasPerPointColors ||=
          pointR !== waveColor.r ||
          pointG !== waveColor.g ||
          pointB !== waveColor.b;
        hasPerPointAlpha ||= pointA !== waveAlpha;
      }
    }

    // MilkDrop keeps a wave's per-point variables from one frame to the next,
    // which is how a preset flies its fireworks. What every frame or point
    // sets again (fields, q and t registers, the point itself) starts over.
    if (pointEnv) {
      for (const name of pointVariables(wave)) {
        const value = pointLocals[name];
        if (value !== undefined) frameLocals[name] = value;
      }
    }

    if (visualWave && (positions || useProcedural)) {
      // Published even when the wave went to the GPU, so a backend without a
      // procedural path still sees every enabled wave. Flagged so a renderer
      // drawing both lists knows not to draw this one twice.
      visualWave.proceduralBacked = useProcedural;
      // The IR counts slots from 1; the file, from 0.
      visualWave.slot = wave.index - 1;
      visualWave.alpha = waveAlpha;
      visualWave.thickness = thickness;
      visualWave.drawMode = drawMode;
      visualWave.additive = additive;
      visualWave.pointSize = clamp((frameLocals.thick ?? 1) * 3.2, 1, 14);
      visualWave.spectrum = useSpectrum;
      if ((hasPerPointColors || hasPerPointAlpha) && pointColors) {
        visualWave.colors = pointColors;
        // The points carry the wave's alpha whether or not the block wrote one.
        // Taking it from the wave as well squared it, and a wave at 0.03 drew
        // too faintly to leave a mark.
        visualWave.perPointAlpha = true;
      } else {
        visualWave.colors = undefined;
        visualWave.perPointAlpha = false;
      }
      waves[visualWaveCount] = visualWave;
      visualWaveCount += 1;
    }

    if (proceduralWave && proceduralSamples && proceduralSampleValues2) {
      const fieldSignals =
        proceduralWave.signals as MilkdropGpuFieldSignalInputs;
      fieldSignals.time = signals.time;
      fieldSignals.frame = signals.frame;
      fieldSignals.fps = signals.fps;
      fieldSignals.bass = signals.bass;
      fieldSignals.mid = signals.mid;
      fieldSignals.mids = signals.mids;
      fieldSignals.treble = signals.treble;
      fieldSignals.bassAtt = signals.bassAtt;
      fieldSignals.midAtt = signals.mid_att;
      fieldSignals.midsAtt = signals.midsAtt;
      fieldSignals.trebleAtt = signals.trebleAtt;
      fieldSignals.beat = signals.beat;
      fieldSignals.beatPulse = signals.beatPulse;
      fieldSignals.rms = signals.rms;
      fieldSignals.vol = signals.vol;
      fieldSignals.music = signals.music;
      fieldSignals.weightedEnergy = signals.weightedEnergy;
      // The vertex shader maps clip space to the scene's square units with
      // this, and per-point code reads aspectx/aspecty from it; it used to stay
      // at its initial value, which squeezed GPU custom waves to a square.
      fieldSignals.aspect = signals.aspect ?? 1;
      proceduralWave.spectrum = useSpectrum;
      proceduralWave.centerX = centerX;
      proceduralWave.centerY = centerY;
      proceduralWave.scaling = scaling;
      proceduralWave.mystery = frameLocals.mystery ?? 0;
      proceduralWave.time = signals.time;
      proceduralWave.sampleCount = sampleCount;
      proceduralWave.fieldProgram = proceduralDescriptor?.fieldProgram ?? null;
      // Frame constants the lowered block reads, copied by name. `frameLocals`
      // is prototyped onto the signal env (and through it the q register
      // bank), so one lookup resolves the wave's own t registers and per-frame
      // user variables as well as q1..q32.
      proceduralWave.registers = collectCustomWaveFieldRegisters(
        frameLocals,
        proceduralWave.fieldProgram,
        proceduralWave.registers,
      );
      if (!proceduralWave.color) {
        proceduralWave.color = { r: 1, g: 1, b: 1, a: 1 };
      }
      proceduralWave.color.r = waveColor.r;
      proceduralWave.color.g = waveColor.g;
      proceduralWave.color.b = waveColor.b;
      proceduralWave.color.a = waveColor.a;
      proceduralWave.alpha = waveAlpha;
      proceduralWave.additive = additive;
      proceduralWave.thickness = thickness;
      proceduralWaves[proceduralWaveCount] = proceduralWave;
      proceduralWaveCount += 1;
    }
  }

  waves.length = visualWaveCount;
  proceduralWaves.length = proceduralWaveCount;
  waveState.customWaveFrameIndex = nextFrameIndex;

  return {
    visual: waves,
    procedural: proceduralWaves,
  };
}
