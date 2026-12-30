/**
 * The names a preset shader can read on WebGPU, and what each one resolves to:
 * its own variables, the audio and time inputs, and the textures.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { TSL } from 'three/webgpu';
import {
  type CompositeUniformBag,
  createSampleAuxTextureNode,
  type createSampleUvNode,
} from './feedback-manager-webgpu-composite.ts';
import {
  makeShaderValue,
  type ShaderNodeValue,
  shaderFloat,
  shaderVec2,
  shaderVec4,
} from './feedback-manager-webgpu-shader-values.ts';
import type { TslNode } from './renderer-helpers/tsl-node-types.ts';

const { cos, float, fract, mix, sin, uniform, uv, vec3 } = TSL;

export type ShaderNodeEnv = {
  values: Map<string, ShaderNodeValue>;
  uniforms: CompositeUniformBag;
  /**
   * When present, every name `getShaderEnvValue` fails to resolve is recorded
   * here instead of vanishing. A null resolution is not an error by itself —
   * `runPerPixelProgram` drops the whole statement, which is the correct
   * fallback — but it must never be silent: an unbound `rad` once dropped the
   * per-pixel warp of 922 bundled presets and nothing anywhere said so.
   */
  unresolvedNames?: Set<string>;
  /**
   * The body reaches WebGL as its own GLSL text, where a texture read is a
   * vec4 and `noise.zw` means something. A body emitted statement by statement
   * reads `.rgb` instead (emitTextureSample in shader-analysis-glsl.ts).
   */
  nativeBody?: boolean;
  /**
   * Set for a per-pixel block, which is EEL rather than shader code: `mod` is
   * an integer remainder there, `sqrt` takes the absolute value, a division by
   * zero is zero and a negative base keeps a whole-number power. The same
   * rules as MILKDROP_EEL_WGSL_SCALAR_HELPERS_SOURCE.
   */
  perPixelUv?: any;
  /** How many `rand()` calls the per-pixel block has made so far. */
  randCalls?: number;
  sampleUvNode: ReturnType<typeof createSampleUvNode>;
  /** The same for an uploaded texture, on the calls that name a mip level or
   * a gradient. Left out, those read in the renderer's own screen space. */
  sampleUploadedUvNode?: (uvNode: any, textureWrap: any) => any;
  sampleAuxTextureNode: CompositeAuxSampler;
  /** Stage-specific meaning of sampler_main. The comp stage sets this to the
   * reconstructed composited frame (feedback + geometry); without it, main
   * samples fall back to the geometry-only scene texture. */
  sampleMainNode?: (uvNode: any) => any;
};

export function setShaderEnvValue(
  env: ShaderNodeEnv,
  key: string,
  value: ShaderNodeValue,
) {
  env.values.set(key.toLowerCase(), value);
}

/**
 * A name that, when a directly executed body reads it without ever having
 * assigned it, is a MilkDrop per-frame register the VM owns (`tele`,
 * `hordist`, `vshift`, …) rather than anything this executor could resolve
 * on its own. Sampler identifiers are the one other thing that reaches the
 * scalar env unresolved — `tex2d(currentTex, uv)` compiles its arguments
 * before the sampler name is looked up in the binding table — so those are
 * excluded by shape.
 */
function isPerFrameVariableCandidate(name: string): boolean {
  return (
    /^[a-z][a-z0-9_]*$/u.test(name) &&
    !name.endsWith('tex') &&
    !name.startsWith('sampler_') &&
    !name.startsWith('tmpvar_') &&
    !name.startsWith('ret_') &&
    !name.startsWith('xlv_') &&
    !/^x_\d+$/u.test(name)
  );
}

export function getShaderEnvValue(
  env: ShaderNodeEnv,
  key: string,
  options: { bindPerFrameVariable?: boolean } = {},
): ShaderNodeValue | null {
  const normalized = key.toLowerCase();
  const existing = env.values.get(normalized);
  if (existing) {
    return existing;
  }

  const uniformMap: Record<string, () => ShaderNodeValue> = {
    time: () => shaderFloat(env.uniforms.signalTime),
    aspect: () =>
      shaderVec4(
        env.uniforms.aspect.x,
        env.uniforms.aspect.y,
        env.uniforms.aspect.z,
        env.uniforms.aspect.w,
      ),
    bass: () => shaderFloat(env.uniforms.signalBass),
    bass_att: () => shaderFloat(env.uniforms.signalBassAtt),
    bassatt: () => shaderFloat(env.uniforms.signalBassAtt),
    mid: () => shaderFloat(env.uniforms.signalMid),
    mids: () => shaderFloat(env.uniforms.signalMid),
    mid_att: () => shaderFloat(env.uniforms.signalMidAtt),
    mids_att: () => shaderFloat(env.uniforms.signalMidAtt),
    midatt: () => shaderFloat(env.uniforms.signalMidAtt),
    midsatt: () => shaderFloat(env.uniforms.signalMidAtt),
    treb: () => shaderFloat(env.uniforms.signalTreb),
    treb_att: () => shaderFloat(env.uniforms.signalTrebAtt),
    trebatt: () => shaderFloat(env.uniforms.signalTrebAtt),
    treble: () => shaderFloat(env.uniforms.signalTreb),
    treble_att: () => shaderFloat(env.uniforms.signalTrebAtt),
    trebleatt: () => shaderFloat(env.uniforms.signalTrebAtt),
    percussive: () => shaderFloat(env.uniforms.signalPercussive),
    harmonic: () => shaderFloat(env.uniforms.signalHarmonic),
    percussive_low: () => shaderFloat(env.uniforms.signalPercussiveLow),
    percussivelow: () => shaderFloat(env.uniforms.signalPercussiveLow),
    percussive_mid: () => shaderFloat(env.uniforms.signalPercussiveMid),
    percussivemid: () => shaderFloat(env.uniforms.signalPercussiveMid),
    percussive_high: () => shaderFloat(env.uniforms.signalPercussiveHigh),
    percussivehigh: () => shaderFloat(env.uniforms.signalPercussiveHigh),
    percussive_ratio: () => shaderFloat(env.uniforms.signalPercussiveRatio),
    percussiveratio: () => shaderFloat(env.uniforms.signalPercussiveRatio),
    beat: () => shaderFloat(env.uniforms.signalBeat),
    beat_pulse: () => shaderFloat(env.uniforms.signalBeatPulse),
    progress: () => shaderFloat(env.uniforms.signalProgress),
    frame: () => shaderFloat(env.uniforms.signalFrame),
    fps: () => shaderFloat(env.uniforms.signalFps),
    vol: () => shaderFloat(env.uniforms.signalEnergy),
    vol_att: () => shaderFloat(env.uniforms.signalEnergy),
    rms: () => shaderFloat(env.uniforms.signalEnergy),
    music: () => shaderFloat(env.uniforms.signalEnergy),
    weighted_energy: () => shaderFloat(env.uniforms.signalEnergy),
    pi: () => shaderFloat(Math.PI),
    e: () => shaderFloat(Math.E),
    // MilkDrop 2 include.fx constants; M_PI_2 is 2*pi. Lookups are
    // lowercased. See MILKDROP_HLSL_PROMOTION_HELPERS for the GLSL side.
    m_pi: () => shaderFloat(Math.PI),
    m_pi_2: () => shaderFloat(Math.PI * 2),
    m_inv_pi_2: () => shaderFloat(1 / (Math.PI * 2)),
    warp: () => shaderFloat(env.uniforms.warpScale),
    warp_scale: () => shaderFloat(env.uniforms.warpScale),
    dx: () => shaderFloat(env.uniforms.offsetX),
    offset_x: () => shaderFloat(env.uniforms.offsetX),
    translate_x: () => shaderFloat(env.uniforms.offsetX),
    dy: () => shaderFloat(env.uniforms.offsetY),
    offset_y: () => shaderFloat(env.uniforms.offsetY),
    translate_y: () => shaderFloat(env.uniforms.offsetY),
    rot: () => shaderFloat(env.uniforms.rotation),
    rotation: () => shaderFloat(env.uniforms.rotation),
    zoom: () => shaderFloat(env.uniforms.zoomMul),
    scale: () => shaderFloat(env.uniforms.zoomMul),
    saturation: () => shaderFloat(env.uniforms.saturation),
    sat: () => shaderFloat(env.uniforms.saturation),
    contrast: () => shaderFloat(env.uniforms.contrast),
    r: () => shaderFloat(env.uniforms.colorScale.x),
    red: () => shaderFloat(env.uniforms.colorScale.x),
    g: () => shaderFloat(env.uniforms.colorScale.y),
    green: () => shaderFloat(env.uniforms.colorScale.y),
    b: () => shaderFloat(env.uniforms.colorScale.z),
    blue: () => shaderFloat(env.uniforms.colorScale.z),
    hue: () => shaderFloat(env.uniforms.hueShift),
    hue_shift: () => shaderFloat(env.uniforms.hueShift),
    mix: () => shaderFloat(env.uniforms.mixAlpha),
    feedback: () => shaderFloat(env.uniforms.mixAlpha),
    feedback_alpha: () => shaderFloat(env.uniforms.mixAlpha),
    brighten: () => shaderFloat(env.uniforms.brightenBoost),
    invert: () => shaderFloat(env.uniforms.invertBoost),
    solarize: () => shaderFloat(env.uniforms.solarizeBoost),
    tint: () =>
      makeShaderValue(
        'vec3',
        vec3(env.uniforms.tint.x, env.uniforms.tint.y, env.uniforms.tint.z),
      ),
    colorscale: () =>
      makeShaderValue(
        'vec3',
        vec3(
          env.uniforms.colorScale.x,
          env.uniforms.colorScale.y,
          env.uniforms.colorScale.z,
        ),
      ),
    hue_shader: () => {
      // The WebGL twin is hueShaderColor in hue-shader.ts.
      const { hueCorner0, hueCorner1, hueCorner2, hueCorner3 } = env.uniforms;
      const at = uv();
      return makeShaderValue(
        'vec3',
        mix(
          mix(hueCorner1, hueCorner0, at.x),
          mix(hueCorner3, hueCorner2, at.x),
          at.y,
        ),
      );
    },
    // MilkDrop's other hue_* float3 builtins, valued as in the GLSL emitter.
    hue_secondary: () =>
      makeShaderValue(
        'vec3',
        vec3(env.uniforms.tint.x, env.uniforms.tint.y, env.uniforms.tint.z),
      ),
    hue_tertiary: () =>
      makeShaderValue(
        'vec3',
        vec3(
          env.uniforms.colorScale.x,
          env.uniforms.colorScale.y,
          env.uniforms.colorScale.z,
        ),
      ),
    tint_r: () => shaderFloat(env.uniforms.tint.x),
    tint_g: () => shaderFloat(env.uniforms.tint.y),
    tint_b: () => shaderFloat(env.uniforms.tint.z),
    texsize: () =>
      shaderVec4(
        env.uniforms.texsize.x,
        env.uniforms.texsize.y,
        env.uniforms.texsize.z,
        env.uniforms.texsize.w,
      ),
    texsize_noise_lq: () =>
      shaderVec4(
        env.uniforms.texsizeNoiseLq.x,
        env.uniforms.texsizeNoiseLq.y,
        env.uniforms.texsizeNoiseLq.z,
        env.uniforms.texsizeNoiseLq.w,
      ),
    texsize_noise_hq: () =>
      shaderVec4(
        env.uniforms.texsizeNoiseHq.x,
        env.uniforms.texsizeNoiseHq.y,
        env.uniforms.texsizeNoiseHq.z,
        env.uniforms.texsizeNoiseHq.w,
      ),
    texsize_noisevol_hq: () =>
      shaderVec4(
        env.uniforms.texsizeNoisevolHq.x,
        env.uniforms.texsizeNoisevolHq.y,
        env.uniforms.texsizeNoisevolHq.z,
        env.uniforms.texsizeNoisevolHq.w,
      ),
    texelsize: () =>
      shaderVec2(env.uniforms.texelSize.x, env.uniforms.texelSize.y),
    scale1: () => shaderFloat(env.uniforms.scale1),
    bias1: () => shaderFloat(env.uniforms.bias1),
    scale2: () => shaderFloat(env.uniforms.scale2),
    bias2: () => shaderFloat(env.uniforms.bias2),
    scale3: () => shaderFloat(env.uniforms.scale3),
    bias3: () => shaderFloat(env.uniforms.bias3),
    // As the WebGL prologue defines them. A blur pass is stored relative to
    // its own range, so a floor read as 0 here lifts the whole picture.
    blur1_min: () => shaderFloat(env.uniforms.bias1),
    blur1_max: () => shaderFloat(env.uniforms.bias1.add(env.uniforms.scale1)),
    blur2_min: () => shaderFloat(env.uniforms.bias2),
    blur2_max: () => shaderFloat(env.uniforms.bias2.add(env.uniforms.scale2)),
    blur3_min: () => shaderFloat(env.uniforms.bias3),
    blur3_max: () => shaderFloat(env.uniforms.bias3.add(env.uniforms.scale3)),
    rand_preset: () =>
      shaderVec4(
        env.uniforms.rand_preset.x,
        env.uniforms.rand_preset.y,
        env.uniforms.rand_preset.z,
        env.uniforms.rand_preset.w,
      ),
    texturewrap: () => shaderFloat(env.uniforms.textureWrap),
    // MilkDrop's per-frame random vector: MILKDROP_RAND_FRAME_GLSL.
    rand_frame: () => {
      const roll = (frequency: number, offset: number) =>
        fract(
          sin(env.uniforms.signalTime.mul(frequency).add(offset)).mul(
            43758.5453,
          ),
        );
      return shaderVec4(
        roll(12.9898, 1),
        roll(78.233, 2),
        roll(39.346, 3),
        roll(93.989, 4),
      );
    },
    // Butterchurn-compiled bodies address q registers through the packed
    // _qa.._qh vec4 uniforms (#define q1 _qa.x …). The uniform banks are
    // already packed four-per-vec4, so each maps straight to one uniform node.
    _qa: () => makeShaderValue('vec4', env.uniforms.perPixelQ[0]),
    _qb: () => makeShaderValue('vec4', env.uniforms.perPixelQ[1]),
    _qc: () => makeShaderValue('vec4', env.uniforms.perPixelQ[2]),
    _qd: () => makeShaderValue('vec4', env.uniforms.perPixelQ[3]),
    _qe: () => makeShaderValue('vec4', env.uniforms.perPixelQ[4]),
    _qf: () => makeShaderValue('vec4', env.uniforms.perPixelQ[5]),
    _qg: () => makeShaderValue('vec4', env.uniforms.perPixelQ[6]),
    _qh: () => makeShaderValue('vec4', env.uniforms.perPixelQ[7]),
    // Butterchurn shader bodies reference the time-driven roam oscillators as
    // vec4 macros; the WebGL templates define them as #defines. Provide the
    // same expressions here so statements multiplying by roam_sin/roam_cos
    // don't silently drop.
    // The compiler rewrites MilkDrop signal names (time, bass, frame, …) to
    // their signal* uniforms; the map must accept those rewritten forms.
    signaltime: () => shaderFloat(env.uniforms.signalTime),
    signalframe: () => shaderFloat(env.uniforms.signalFrame),
    signalprogress: () => shaderFloat(env.uniforms.signalProgress),
    signalfps: () => shaderFloat(env.uniforms.signalFps),
    signalbass: () => shaderFloat(env.uniforms.signalBass),
    signalbassatt: () => shaderFloat(env.uniforms.signalBassAtt),
    signalmid: () => shaderFloat(env.uniforms.signalMid),
    signalmidatt: () => shaderFloat(env.uniforms.signalMidAtt),
    signaltreb: () => shaderFloat(env.uniforms.signalTreb),
    signaltrebatt: () => shaderFloat(env.uniforms.signalTrebAtt),
    signalenergy: () => shaderFloat(env.uniforms.signalEnergy),
    signalbeat: () => shaderFloat(env.uniforms.signalBeat),
    signalbeatpulse: () => shaderFloat(env.uniforms.signalBeatPulse),
    signalpercussive: () => shaderFloat(env.uniforms.signalPercussive),
    signalharmonic: () => shaderFloat(env.uniforms.signalHarmonic),
    signalpercussivelow: () => shaderFloat(env.uniforms.signalPercussiveLow),
    signalpercussivemid: () => shaderFloat(env.uniforms.signalPercussiveMid),
    signalpercussivehigh: () => shaderFloat(env.uniforms.signalPercussiveHigh),
    signalpercussiveratio: () =>
      shaderFloat(env.uniforms.signalPercussiveRatio),
    roam_cos: () =>
      shaderVec4(
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(0.3)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(1.3)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(5.0)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(20.0)))),
      ),
    roam_sin: () =>
      shaderVec4(
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(0.3)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(1.3)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(5.0)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(20.0)))),
      ),
    slow_roam_cos: () =>
      shaderVec4(
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(0.005)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(0.008)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(0.013)))),
        float(0.5).add(float(0.5).mul(cos(env.uniforms.signalTime.mul(0.022)))),
      ),
    slow_roam_sin: () =>
      shaderVec4(
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(0.005)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(0.008)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(0.013)))),
        float(0.5).add(float(0.5).mul(sin(env.uniforms.signalTime.mul(0.022)))),
      ),
  };

  const registerMatch = /^(q|t)([1-9]|[12]\d|3[0-2])$/u.exec(normalized);
  const registerUniforms =
    registerMatch?.[1] === 'q'
      ? env.uniforms.perPixelQ
      : registerMatch?.[1] === 't'
        ? env.uniforms.perPixelT
        : null;
  const registerIndex = Number(registerMatch?.[2] ?? 0) - 1;
  // Registers live four-per-vec4 in the packed banks; a scalar read is a
  // component swizzle of the owning vector.
  const registerVector =
    registerUniforms && registerIndex >= 0
      ? registerUniforms[Math.floor(registerIndex / 4)]
      : null;
  const registerComponent = (['x', 'y', 'z', 'w'] as const)[registerIndex % 4];
  let resolved = registerVector
    ? shaderFloat(registerVector[registerComponent])
    : (uniformMap[normalized]?.() ?? null);
  // A read of a name nothing above supplies is a per-frame register the VM
  // computes (martin-adrift-on-a-dead-planet reads `tele` and `hordist` in
  // its warp body). WebGL declares these as `uniform float` and drives them
  // from the frame state; do the same here with one uniform node per name.
  // Only reads bind — assignShaderTarget passes bindPerFrameVariable: false,
  // so a body's own scratch locals never turn into uniforms, matching the
  // WebGL classifier's "first occurrence is an assignment ⇒ scratch" rule.
  const perFrameVariables = env.uniforms.perFrameVariables as
    | Map<string, ReturnType<typeof uniform>>
    | undefined;
  if (
    !resolved &&
    options.bindPerFrameVariable !== false &&
    perFrameVariables instanceof Map &&
    isPerFrameVariableCandidate(normalized)
  ) {
    let node = perFrameVariables.get(normalized);
    if (!node) {
      node = uniform(0);
      perFrameVariables.set(normalized, node);
    }
    resolved = shaderFloat(node);
  }
  if (resolved) {
    env.values.set(normalized, resolved);
  } else {
    env.unresolvedNames?.add(normalized);
  }
  return resolved;
}

/**
 * The aux-texture sampler, typed as returning the vec4 it always builds.
 *
 * `createSampleAuxTextureNode` is one `select()` chain over ~15 branches,
 * each constructing a vec4; three widens the chain to
 * `Node<'float' | 'vec4'>` because of the operand count, not because any
 * path yields a scalar. Callers take `.rgb`/`.rg`, which the union does not
 * carry, so the narrowing is stated once here rather than at every use.
 */
type AuxSamplerFactory = ReturnType<typeof createSampleAuxTextureNode>;

/**
 * Both halves declared as returning a vec4 rather than inheriting the
 * factory's inferred types: each is a `select()` chain over ~15 branches,
 * every one of which constructs a vec4, and three widens the chain to
 * `Node<'float' | 'vec4'>` because of the operand count, not because any path
 * yields a scalar. Callers take `.rgb`/`.rg`, which the union does not carry.
 */
type CompositeAuxSampler = {
  dynamic: (
    ...args: Parameters<AuxSamplerFactory['dynamic']>
  ) => TslNode<'vec4'>;
  sampleStatic: (
    ...args: Parameters<AuxSamplerFactory['sampleStatic']>
  ) => TslNode<'vec4'>;
};

export function createCompositeAuxSampler(
  uniforms: CompositeUniformBag,
): CompositeAuxSampler {
  return createSampleAuxTextureNode(
    uniforms.noiseTex,
    uniforms.perlinTex,
    uniforms.simplexTex,
    uniforms.voronoiTex,
    uniforms.auraTex,
    uniforms.causticsTex,
    uniforms.patternTex,
    uniforms.fractalTex,
    uniforms.videoTex,
    uniforms.glyphTex,
    uniforms.organicTex,
    uniforms.noiseLqTex,
    uniforms.noisevolTex,
    uniforms.blur1Tex,
    uniforms.blur2Tex,
    uniforms.blur3Tex,
    {
      noise: uniforms.noiseTex3D,
      simplex: uniforms.simplexTex3D,
      voronoi: uniforms.voronoiTex3D,
      aura: uniforms.auraTex3D,
      caustics: uniforms.causticsTex3D,
      pattern: uniforms.patternTex3D,
      fractal: uniforms.fractalTex3D,
      perlin: uniforms.perlinTex3D,
      noisevol: uniforms.noisevolTex3D,
    },
  ) as unknown as CompositeAuxSampler;
}
