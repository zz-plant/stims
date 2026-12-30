import { isMilkdropShaderProgramBackendExecutable } from 'milkdrop-toolchain/src/compiler/shader-execution-classification.ts';
import type {
  MilkdropFeedbackCompositeState,
  MilkdropFeedbackShaderPlan,
  MilkdropPostVisual,
  MilkdropRenderPayload,
} from '../types';
import { milkdropTranslationToSampleOffset } from '../warp-sample-transform.ts';

// Mirrors the WebGL manager's blurEnabled gate: the warp/comp feedback loop
// only reads blur1Tex/blur2Tex/blur3Tex when a preset's shader bodies sample
// them, so everything else can skip the blur passes. The text tested here is
// the preset's own, so it may still say GetBlur1(uv) or tex2D(sampler_blur1,
// uv): matching only the rewritten texture2D(blur1Tex, uv) left 496 presets
// reading blur targets nobody had drawn, which is black.
const BLUR_TEXTURE_SAMPLE_PATTERN =
  /\bgetblur[123]\s*\(|\(\s*(?:sampler_)?blur[123](?:tex)?\s*,/iu;

/**
 * One per-frame warp variable off the VM's variable bag, guarded: the bag is
 * preset-controlled, and the warp pass divides by zoom, so a NaN would take
 * the whole feedback chain to a black frame.
 */
function readWarpVariable(
  variables: Record<string, number> | undefined,
  key: string,
  fallback: number,
): number {
  const value = variables?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Resolves which warp/comp shader programs and per-pixel statements a preset's
 * feedback pass actually executes, and in which mode — the part of the
 * composite state that is derived purely from the compiled preset and the
 * descriptor plan, with no per-frame input.
 *
 * Split out of `buildFeedbackCompositeState` because the preset-warm-up seam
 * (the transition pipeline pre-warm before a fade starts) needs the exact
 * same decision, made the exact same way, before any frame of the incoming
 * preset exists. The identity inputs the feedback managers compare against —
 * shaderExecution, the program payloads, the per-pixel statements — must
 * agree between warm-up and apply, or the pre-warmed pipelines never match
 * the state that lands.
 */
export function resolveFeedbackShaderPlan({
  shaderPrograms,
  perPixelStatements,
  backend,
  directFeedbackShaders,
  webgpuFeedbackPlanShaderExecution,
  webgpuFeedbackPlanFallback = false,
}: {
  shaderPrograms: MilkdropPostVisual['shaderPrograms'];
  perPixelStatements: MilkdropPostVisual['perPixelStatements'];
  backend: 'webgl' | 'webgpu';
  directFeedbackShaders: boolean;
  webgpuFeedbackPlanShaderExecution: 'direct' | 'controls' | 'none' | undefined;
  webgpuFeedbackPlanFallback?: boolean;
}): MilkdropFeedbackShaderPlan {
  const feedbackOptimizationEnabled =
    backend !== 'webgpu' || directFeedbackShaders;
  // When the descriptor plan reports shaderExecution === 'direct', the preset's
  // warp/comp shader is already verified as WebGPU-executable. The
  // webgpuFeedbackPlanFallback flag reflects broader compatibility concerns
  // (video echo, feedback texture, shader textures, post effects) and must not
  // override the explicit 'direct' execution mode — doing so discards the
  // shader body and forces uniform-only evaluation, producing a major visual
  // discrepancy with the WebGL backend for shader-heavy presets.
  const plannedShaderExecution =
    backend === 'webgpu'
      ? feedbackOptimizationEnabled &&
        (!webgpuFeedbackPlanFallback ||
          webgpuFeedbackPlanShaderExecution === 'direct')
        ? (webgpuFeedbackPlanShaderExecution ?? 'controls')
        : 'controls'
      : null;
  const allowDirectShaderPrograms =
    backend !== 'webgpu' || plannedShaderExecution === 'direct';
  const executableShaderPrograms = {
    warp:
      feedbackOptimizationEnabled &&
      allowDirectShaderPrograms &&
      isMilkdropShaderProgramBackendExecutable(shaderPrograms.warp, backend)
        ? shaderPrograms.warp
        : null,
    comp:
      feedbackOptimizationEnabled &&
      allowDirectShaderPrograms &&
      isMilkdropShaderProgramBackendExecutable(shaderPrograms.comp, backend)
        ? shaderPrograms.comp
        : null,
  };
  const usesDirectShaderPrograms =
    plannedShaderExecution === 'direct'
      ? true
      : plannedShaderExecution === 'controls'
        ? false
        : executableShaderPrograms.warp !== null ||
          executableShaderPrograms.comp !== null;
  return {
    shaderExecution: usesDirectShaderPrograms
      ? ('direct' as const)
      : ('controls' as const),
    shaderPrograms: executableShaderPrograms,
    perPixelPrograms: perPixelStatements
      ? { statements: perPixelStatements }
      : null,
  };
}

export function buildFeedbackCompositeState({
  frameState,
  backend,
  directFeedbackShaders,
  webgpuFeedbackPlanShaderExecution,
  webgpuFeedbackPlanFallback = false,
  getShaderTextureSourceId,
  getShaderTextureBlendModeId,
  getShaderSampleDimensionId,
}: {
  frameState: MilkdropRenderPayload['frameState'];
  backend: 'webgl' | 'webgpu';
  directFeedbackShaders: boolean;
  webgpuFeedbackPlanShaderExecution: 'direct' | 'controls' | 'none' | undefined;
  webgpuFeedbackPlanFallback?: boolean;
  getShaderTextureSourceId: (source: string) => number;
  getShaderTextureBlendModeId: (mode: string) => number;
  getShaderSampleDimensionId: (dimension: '2d' | '3d') => number;
}): MilkdropFeedbackCompositeState {
  const controls = frameState.post.shaderControls;
  // The preset's own per-frame warp, which the feedback pass never used to
  // see: `shaderControls` is produced by parsing warp/comp *shader text*, so
  // a classic preset (no warp shader) left zoom/rot/dx/dy at their 1/0
  // defaults and the previous frame was sampled untransformed.
  //
  // Shader-derived controls still win — a preset that writes its transform in
  // a warp shader is described by that shader, and on WebGPU a lowered
  // per-pixel program overrides these uniforms per fragment anyway.
  //
  // The offset uniforms are a sampling offset in screen uv, which is what the
  // shader-derived controls already are. A preset's dx/dy are MilkDrop's
  // image translation instead, so they are converted here: a positive dx
  // moves the picture right, which samples to the LEFT (zz-plant/stims#1695).
  const presetOffset = milkdropTranslationToSampleOffset(
    readWarpVariable(frameState.variables, 'dx', 0),
    readWarpVariable(frameState.variables, 'dy', 0),
  );
  const presetWarp = {
    zoom: readWarpVariable(frameState.variables, 'zoom', 1),
    rot: readWarpVariable(frameState.variables, 'rot', 0),
    offsetX: presetOffset.x,
    offsetY: presetOffset.y,
  };
  const shaderPlan = resolveFeedbackShaderPlan({
    shaderPrograms: frameState.post.shaderPrograms,
    perPixelStatements: frameState.post.perPixelStatements ?? null,
    backend,
    directFeedbackShaders,
    webgpuFeedbackPlanShaderExecution,
    webgpuFeedbackPlanFallback,
  });
  const { shaderPrograms } = shaderPlan;
  const perPixelStatements = frameState.post.perPixelStatements ?? null;
  // MilkDrop's display effects (video echo, gamma, brighten, darken, solarize,
  // invert) are its built-in composite. A preset's own comp shader replaces
  // that pass, so none of them run on top of what the shader returns. The
  // imported files still carry the values their authors last had in the menu,
  // and applying those squared or solarized finished pictures to black.
  const post = shaderPrograms.comp
    ? {
        ...frameState.post,
        videoEchoEnabled: false,
        brighten: false,
        darken: false,
        solarize: false,
        invert: false,
        gammaAdj: 1,
      }
    : frameState.post;

  const samplesBlur = presetReferencesBlurTextures(
    frameState.post.shaderPrograms,
    perPixelStatements ? { statements: perPixelStatements } : null,
  );

  return {
    shaderExecution: shaderPlan.shaderExecution,
    shaderPrograms,
    perPixelPrograms: shaderPlan.perPixelPrograms,
    perPixelVariables: frameState.variables,
    mixAlpha: controls.mixAlpha,
    videoEchoAlpha: post.videoEchoEnabled ? post.videoEchoAlpha : 0,
    zoom: post.videoEchoEnabled ? post.videoEchoZoom : 1,
    // Echo zoom for the display stage. Distinct from `zoom` above, which the
    // feedback pass uses to scale what it samples from the accumulator.
    videoEchoZoom: post.videoEchoEnabled ? post.videoEchoZoom : 1,
    // The orientation flip applies whenever echo does. It used to be
    // suppressed for warp-shader presets because the flip was applied to the
    // accumulator, which rotated the carried history and made shader-heavy
    // themes render upside down; now that echo is a display-stage blend
    // (feedback-manager-shared MILKDROP_VIDEO_ECHO_HELPER) the flip only
    // affects the echoed copy, which is what MilkDrop does.
    videoEchoOrientation: post.videoEchoEnabled ? post.videoEchoOrientation : 0,
    brighten: post.brighten ? 1 : 0,
    darken: post.darken ? 1 : 0,
    darkenCenter: post.darkenCenter ? 1 : 0,
    solarize: post.solarize ? 1 : 0,
    invert: post.invert ? 1 : 0,
    redBlueStereo: post.redBlueStereo ? 1 : 0,
    gammaAdj: post.gammaAdj,
    textureWrap: frameState.post.textureWrap ? 1 : 0,
    feedbackTexture: frameState.post.feedbackTexture ? 1 : 0,
    warpScale: controls.warpScale,
    offsetX: controls.offsetX || presetWarp.offsetX,
    offsetY: controls.offsetY || presetWarp.offsetY,
    rotation: controls.rotation || presetWarp.rot,
    zoomMul: controls.zoom !== 1 ? controls.zoom : presetWarp.zoom,
    saturation: controls.saturation,
    contrast: controls.contrast,
    colorScale: {
      r: controls.colorScale.r,
      g: controls.colorScale.g,
      b: controls.colorScale.b,
    },
    hueShift: controls.hueShift,
    brightenBoost: controls.brightenBoost,
    invertBoost: controls.invertBoost,
    solarizeBoost: controls.solarizeBoost,
    tint: {
      r: controls.tint.r,
      g: controls.tint.g,
      b: controls.tint.b,
    },
    overlayTextureSource: getShaderTextureSourceId(
      controls.textureLayer.source,
    ),
    overlayTextureMode: getShaderTextureBlendModeId(controls.textureLayer.mode),
    overlayTextureSampleDimension: getShaderSampleDimensionId(
      controls.textureLayer.sampleDimension,
    ),
    overlayTextureInvert: controls.textureLayer.inverted ? 1 : 0,
    overlayTextureAmount: controls.textureLayer.amount,
    overlayTextureScale: {
      x: controls.textureLayer.scaleX,
      y: controls.textureLayer.scaleY,
    },
    overlayTextureOffset: {
      x: controls.textureLayer.offsetX,
      y: controls.textureLayer.offsetY,
    },
    overlayTextureVolumeSliceZ: controls.textureLayer.volumeSliceZ ?? 0,
    warpTextureSource: getShaderTextureSourceId(controls.warpTexture.source),
    warpTextureSampleDimension: getShaderSampleDimensionId(
      controls.warpTexture.sampleDimension,
    ),
    warpTextureAmount: controls.warpTexture.amount,
    warpTextureScale: {
      x: controls.warpTexture.scaleX,
      y: controls.warpTexture.scaleY,
    },
    warpTextureOffset: {
      x: controls.warpTexture.offsetX,
      y: controls.warpTexture.offsetY,
    },
    warpTextureVolumeSliceZ: controls.warpTexture.volumeSliceZ ?? 0,
    signalBass: frameState.signals.bass,
    signalBassAtt:
      frameState.signals.bassAtt ??
      frameState.signals.bass_att ??
      frameState.signals.bass,
    signalMid: frameState.signals.mid,
    signalMidAtt:
      frameState.signals.midAtt ??
      frameState.signals.mid_att ??
      frameState.signals.mid,
    signalTreb: frameState.signals.treb ?? frameState.signals.treble,
    signalTrebAtt:
      frameState.signals.trebleAtt ??
      frameState.signals.treb_att ??
      frameState.signals.treble_att ??
      frameState.signals.treb ??
      frameState.signals.treble,
    signalPercussive: frameState.signals.percussive,
    signalHarmonic: frameState.signals.harmonic,
    signalPercussiveLow: frameState.signals.percussiveLow,
    signalPercussiveMid: frameState.signals.percussiveMid,
    signalPercussiveHigh: frameState.signals.percussiveHigh,
    signalPercussiveRatio: frameState.signals.percussiveRatio,
    signalBeat: frameState.signals.beat,
    signalBeatPulse: frameState.signals.beatPulse,
    signalEnergy: frameState.signals.weightedEnergy,
    signalTime: frameState.signals.time,
    signalFrame: frameState.signals.frame,
    signalProgress: frameState.progress ?? 0,
    signalFps: frameState.signals.fps,
    aspect: frameState.signals.aspect ?? 1,
    decay: frameState.post.decay,
    samplesBlur,
  };
}

// The answer is preset-invariant but the question is asked every frame;
// cache per stable program/statement object so the regex sweep over full
// shader sources runs once per preset instead of per frame.
const blurReferenceCache = new WeakMap<object, boolean>();

function sourceReferencesBlurTextures(holder: object, source: string | null) {
  let result = blurReferenceCache.get(holder);
  if (result === undefined) {
    result = source !== null && BLUR_TEXTURE_SAMPLE_PATTERN.test(source);
    blurReferenceCache.set(holder, result);
  }
  return result;
}

function presetReferencesBlurTextures(
  shaderPrograms: MilkdropPostVisual['shaderPrograms'],
  perPixelStatements: MilkdropFeedbackCompositeState['perPixelPrograms'] | null,
) {
  const warp = shaderPrograms.warp;
  const comp = shaderPrograms.comp;
  if (warp && sourceReferencesBlurTextures(warp, warp.source ?? null)) {
    return true;
  }
  if (comp && sourceReferencesBlurTextures(comp, comp.source ?? null)) {
    return true;
  }
  const statements = perPixelStatements?.statements;
  if (statements) {
    for (const statement of statements) {
      if (sourceReferencesBlurTextures(statement, statement.source ?? null)) {
        return true;
      }
    }
  }
  return false;
}
