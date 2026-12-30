/**
 * Compiles one parsed preset shader expression to a TSL node: operators,
 * intrinsics and texture reads.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { MILKDROP_EEL_CLOSE_FACTOR } from 'milkdrop-toolchain/src/compiler/eel-function-table.ts';
import type { Data3DTexture } from 'three';
import { TSL } from 'three/webgpu';
import { resolveDirectShaderSamplerBinding } from './feedback-manager-webgpu-bindings.ts';
import {
  bindPresetPicture,
  createScreenSampleUvNode,
} from './feedback-manager-webgpu-composite.ts';
import {
  getShaderEnvValue,
  type ShaderNodeEnv,
} from './feedback-manager-webgpu-shader-env.ts';
import {
  applyShaderBinaryNode,
  buildDirectShaderSwizzleValue,
  buildShaderVector,
  coerceShaderValue,
  createComparisonNode,
  createModNode,
  createPowNode,
  diagonalShaderMatrix,
  getShaderResultKind,
  isShaderLargeMatrixKind,
  isShaderMatrixKind,
  makeShaderValue,
  resolveDirectShaderConstructorPattern,
  resolveShaderIndexExpression,
  type ShaderNodeValue,
  shaderFloat,
  shaderMat2,
  shaderMat2Column,
  shaderMatrix,
  shaderMatrixColumn,
  shaderMatrixColumnKind,
  shaderMatrixSize,
  shaderValueFromNode,
  shaderVec2,
  shaderVec3,
  shaderVec4,
  toShaderBool,
  transposeShaderMatrix,
} from './feedback-manager-webgpu-shader-values.ts';
import {
  getMilkdropNoiseTexture,
  type MilkdropNoiseName,
} from './milkdrop-noise.ts';
import type {
  MilkdropExpressionNode,
  MilkdropShaderExpressionNode,
} from './types';

const {
  abs,
  acos,
  asin,
  atan,
  ceil,
  clamp,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  exp2,
  floor,
  float,
  fract,
  fwidth,
  int,
  inversesqrt,
  length,
  log,
  log2,
  max,
  min,
  mix,
  normalize,
  pow,
  reflect,
  refract,
  round,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  tan,
  texture,
  texture3D,
  transpose,
  trunc,
  vec2,
  vec3,
  vec4,
} = TSL;

/**
 * Native shader bodies are rewritten by normalizeHlslToGlsl before the AST
 * is built (sampler_blur1 → blur1Tex, sampler_fw_main → currentTex, ...), so
 * the sampler argument the TSL path sees is a texture uniform identifier, not
 * a sampler_* name. This map folds those identifiers back onto the canonical
 * sampler names the binding table resolves.
 */
const TEXTURE_IDENTIFIER_TO_SAMPLER: Record<string, string> = {
  currenttex: 'main',
  previoustex: 'pw_main',
  warptex: 'fc_main',
  noisetex: 'noise',
  simplextex: 'simplex',
  perlintex: 'perlin',
  voronoitex: 'voronoi',
  auratex: 'aura',
  causticstex: 'caustics',
  patterntex: 'pattern',
  fractaltex: 'fractal',
  videotex: 'video',
  glyphtex: 'glyph',
  organictex: 'organic',
  blur1tex: 'blur1',
  blur2tex: 'blur2',
  blur3tex: 'blur3',
};

/** The noise uniforms the WebGL templates declare, by lower-cased name. */
const NOISE_IDENTIFIER_TO_NAME: Record<string, MilkdropNoiseName> = {
  milknoiselqtex: 'lq',
  milknoisepointlqtex: 'pointLq',
  milknoisemqtex: 'mq',
  milknoisehqtex: 'hq',
};

/** One node per texture, made when a preset first samples it. */
const noiseNodes = new Map<MilkdropNoiseName, any>();

function getNoiseNode(name: MilkdropNoiseName): any {
  let node = noiseNodes.get(name);
  if (!node) {
    const noise = getMilkdropNoiseTexture(name);
    node = name.startsWith('volume')
      ? texture3D(noise as Data3DTexture)
      : texture(noise);
    noiseNodes.set(name, node);
  }
  return node;
}

/**
 * Screen-space wrap/clamp for uploaded textures, built once: the sampler
 * variants that take an explicit LOD or gradient cannot route through
 * sampleFeedbackTarget, so they select their coordinate space by hand.
 */
export const screenSampleUvNode = /* @__PURE__ */ createScreenSampleUvNode();

/** Shader sampler sources backed by one of the feedback manager's own targets. */
const RENDER_TARGET_SHADER_SOURCES = new Set([
  'main',
  'pw_main',
  'pc_main',
  'fc_main',
  'blur1',
  'blur2',
  'blur3',
]);

function resolveDirectShaderTextureNode(
  env: ShaderNodeEnv,
  canonicalSource: string,
): any {
  const uniforms = env.uniforms;
  switch (canonicalSource) {
    case 'main':
      return uniforms.currentTex;
    case 'pw_main':
    case 'pc_main':
      return uniforms.previousTex;
    case 'fc_main':
      return uniforms.warpTex;
    case 'blur1':
      return uniforms.blur1Tex;
    case 'blur2':
      return uniforms.blur2Tex;
    case 'blur3':
      return uniforms.blur3Tex;
    case 'noise':
      return uniforms.noiseTex;
    case 'noise_lq':
      return uniforms.noiseLqTex;
    case 'noisevol':
      return uniforms.noisevolTex;
    case 'perlin':
      return bindPresetPicture('perlin', uniforms.perlinTex);
    case 'simplex':
      return bindPresetPicture('simplex', uniforms.simplexTex);
    case 'voronoi':
      return bindPresetPicture('voronoi', uniforms.voronoiTex);
    case 'aura':
      return bindPresetPicture('aura', uniforms.auraTex);
    case 'caustics':
      return bindPresetPicture('caustics', uniforms.causticsTex);
    case 'pattern':
      return bindPresetPicture('pattern', uniforms.patternTex);
    case 'fractal':
      return bindPresetPicture('fractal', uniforms.fractalTex);
    case 'video':
      return uniforms.videoTex;
    case 'glyph':
      return bindPresetPicture('glyph', uniforms.glyphTex);
    case 'organic':
      return bindPresetPicture('organic', uniforms.organicTex);
    default:
      return null;
  }
}

/** A texture read, as wide as WebGL makes it in the same kind of body. */
function sampleValue(env: ShaderNodeEnv, sample: any): ShaderNodeValue {
  return env.nativeBody
    ? makeShaderValue('vec4', sample)
    : makeShaderValue('vec3', sample.rgb);
}

const VECTOR_CONSTRUCTOR_WIDTHS: Readonly<Record<string, 2 | 3 | 4>> = {
  vec2: 2,
  float2: 2,
  half2: 2,
  vec3: 3,
  float3: 3,
  half3: 3,
  milkdropvec3: 3,
  vec4: 4,
  float4: 4,
  half4: 4,
  milkdropvec4: 4,
};

/**
 * The preamble functions the compiler writes into a native body, or the body
 * calls undeclared: what MILKDROP_AUX_SAMPLING_HELPERS in
 * feedback-shader-library.ts gives WebGL. A name missing here drops the whole
 * statement, and a warp body without its `ret` line repeats the last frame
 * until it is flat black or white.
 */
function compilePreambleHelperNode(
  name: string,
  args: ShaderNodeValue[],
): ShaderNodeValue | null {
  const [first, second] = args;
  if (!first) {
    return null;
  }
  switch (name) {
    // MilkDrop's luminance weights. A float is promoted to float3 first, a
    // float2 meets the weights' first two components.
    case 'lum':
      return first.kind === 'scalar'
        ? shaderFloat(first.node.mul(1.1))
        : shaderFloat(
            first.kind === 'vec2'
              ? dot(first.node, vec2(0.32, 0.49))
              : dot(
                  coerceShaderValue(first, 'vec3').node,
                  vec3(0.32, 0.49, 0.29),
                ),
          );
    case 'milkdropscalar':
      return coerceShaderValue(first, 'scalar');
    // Every texture read below applies the preset's wrap mode itself, so the
    // compiler's own wrap call only has to hand the coordinate through.
    case 'sampleuv':
      return coerceShaderValue(first, 'vec2');
    case 'milkdropadd':
      return second ? applyShaderBinaryNode('+', first, second) : null;
    case 'milkdropsub':
      return second ? applyShaderBinaryNode('-', first, second) : null;
    case 'milkdropmul':
      return second ? applyShaderBinaryNode('*', first, second) : null;
    case 'milkdropdiv':
      return second ? applyShaderBinaryNode('/', first, second) : null;
    default:
      return null;
  }
}

/** Truncate-then-remainder, as milkdropIntMod: `mod(2 * x, 4)` steps. */
function createEelIntModNode(left: any, right: any) {
  const divisor = trunc(right);
  const zero = divisor.equal(0);
  const dividend = trunc(left);
  const safeDivisor = select(zero, float(1), divisor);
  return select(
    zero,
    float(0),
    dividend.sub(trunc(dividend.div(safeDivisor)).mul(safeDivisor)),
  );
}

/** JS `**`, as milkdropPow: a negative base is real for whole powers. */
function createEelPowNode(base: any, exponent: any) {
  const magnitude = pow(abs(base), exponent);
  const whole = trunc(exponent).equal(exponent);
  const odd = abs(trunc(exponent)).mod(2).equal(1);
  const signed = select(
    base.lessThan(0),
    select(whole, select(odd, magnitude.mul(-1), magnitude), float(0)),
    magnitude,
  );
  return select(
    exponent.equal(0),
    float(1),
    select(base.equal(0), float(0), signed),
  );
}

function compileEelOperatorNode(operator: string, left: any, right: any) {
  switch (operator) {
    case '/':
      return select(
        right.equal(0),
        float(0),
        left.div(select(right.equal(0), float(1), right)),
      );
    case '%':
      return createEelIntModNode(left, right);
    case '^':
      return createEelPowNode(left, right);
    default:
      return null;
  }
}

/** Cells of value noise across the screen: about the CPU warp mesh. */
const EEL_RAND_CELLS = 48;

/**
 * `rand()` in a per-pixel block. The CPU draws one number per mesh vertex and
 * the warp interpolates between them, so this does the same on a lattice. Each
 * call in the block gets its own numbers: two draws are two rolls, not one.
 */
function createEelRandNode(env: ShaderNodeEnv, whole: any) {
  const call = env.randCalls ?? 0;
  env.randCalls = call + 1;
  const at = env.perPixelUv.mul(EEL_RAND_CELLS).toVar();
  const cell = floor(at);
  const inside = at.sub(cell).toVar();
  const roll = (x: number, y: number) =>
    whole(
      fract(
        sin(
          dot(cell.add(vec2(x, y)), vec2(12.9898, 78.233)).add(
            fract(env.uniforms.signalTime.mul(7.31))
              .mul(41.17)
              .add(call * 17.31),
          ),
        ).mul(43758.5453),
      ),
    );
  return mix(
    mix(roll(0, 0), roll(1, 0), inside.x),
    mix(roll(0, 1), roll(1, 1), inside.x),
    inside.y,
  );
}

/** The EEL functions that differ from the shader intrinsic of that name. */
function compileEelFunctionNode(
  name: string,
  args: ShaderNodeValue[],
  env: ShaderNodeEnv,
): ShaderNodeValue | null {
  const [first, second, third] = args.map((arg) => arg.node);
  if (!first) {
    return null;
  }
  switch (name) {
    case 'mod':
      return second ? shaderFloat(createEelIntModNode(first, second)) : null;
    case 'pow':
      return second ? shaderFloat(createEelPowNode(first, second)) : null;
    case 'sqrt':
      return shaderFloat(sqrt(abs(first)));
    case 'int':
      return shaderFloat(floor(first));
    case 'if':
      return second && third
        ? shaderFloat(
            select(
              abs(first).greaterThan(MILKDROP_EEL_CLOSE_FACTOR),
              second,
              third,
            ),
          )
        : null;
    case 'rand':
      return shaderFloat(
        createEelRandNode(env, (roll: any) => roll.mul(first)),
      );
    case 'randint':
      return shaderFloat(
        createEelRandNode(env, (roll: any) => floor(roll.mul(first))),
      );
    default:
      return null;
  }
}

export function compileShaderExpressionNode(
  node: MilkdropShaderExpressionNode | MilkdropExpressionNode,
  env: ShaderNodeEnv,
  depth = 0,
): ShaderNodeValue | null {
  if (depth > 200) {
    return null;
  }
  switch (node.type) {
    case 'literal':
      return shaderFloat(node.value);
    case 'identifier':
      return getShaderEnvValue(env, node.name);
    case 'unary': {
      const operand = compileShaderExpressionNode(node.operand, env, depth + 1);
      if (!operand) {
        return null;
      }
      if (node.operator === '+') {
        return operand;
      }
      if (node.operator === '-') {
        return shaderValueFromNode(
          coerceShaderValue(operand, operand.kind).node.mul(-1),
          operand.kind,
        );
      }
      return shaderValueFromNode(
        float(1).sub(toShaderBool(operand)),
        operand.kind,
      );
    }
    case 'binary': {
      if (node.operator === '=') {
        return null;
      }
      const left = compileShaderExpressionNode(node.left, env, depth + 1);
      const right = compileShaderExpressionNode(node.right, env, depth + 1);
      if (!left || !right) {
        return null;
      }
      if (env.perPixelUv) {
        const eel = compileEelOperatorNode(
          node.operator,
          left.node,
          right.node,
        );
        if (eel) {
          return shaderFloat(eel);
        }
      }
      return applyShaderBinaryNode(node.operator, left, right);
    }
    case 'member': {
      const object = compileShaderExpressionNode(node.object, env, depth + 1);
      if (!object) {
        return null;
      }
      return buildDirectShaderSwizzleValue(object, node.property);
    }
    case 'index': {
      const object = compileShaderExpressionNode(node.object, env, depth + 1);
      if (!object || object.kind === 'scalar') {
        return null;
      }
      const index = resolveShaderIndexExpression(node.index);
      if (index !== null) {
        if (isShaderMatrixKind(object.kind)) {
          if (index >= shaderMatrixSize(object.kind)) {
            return null;
          }
          return object.kind === 'mat2'
            ? shaderMat2Column(object, index)
            : shaderMatrixColumn(object, index);
        }
        const component = (['x', 'y', 'z', 'w'] as const)[index];
        return component
          ? buildDirectShaderSwizzleValue(object, component)
          : null;
      }
      // A runtime index — `mat4(...)[int(mod(p.y, 4.0))][int(mod(p.x, 4.0))]`
      // in martin-city-of-shadows — has no column to pick at build time, so
      // it goes through TSL's element access, which both backends support on
      // vectors and on matrix columns. The index is clamped the way WGSL
      // clamps it; GLSL leaves an out-of-range read undefined, so no preset
      // can depend on it either way.
      const runtimeIndex = compileShaderExpressionNode(
        node.index,
        env,
        depth + 1,
      );
      if (!runtimeIndex) {
        return null;
      }
      const indexNode: any = int(
        coerceShaderValue(runtimeIndex, 'scalar').node,
      );
      if (object.kind === 'mat2') {
        // Packed as a vec4: column i is components (2i, 2i + 1).
        const column = indexNode.clamp(int(0), int(1));
        const packed = object.node;
        return shaderVec2(
          packed.element(column.mul(int(2))),
          packed.element(column.mul(int(2)).add(int(1))),
        );
      }
      const size = isShaderLargeMatrixKind(object.kind)
        ? shaderMatrixSize(object.kind)
        : object.kind === 'vec4'
          ? 4
          : object.kind === 'vec3'
            ? 3
            : 2;
      const element = object.node.element(
        indexNode.clamp(int(0), int(size - 1)),
      );
      return isShaderLargeMatrixKind(object.kind)
        ? makeShaderValue(shaderMatrixColumnKind(object.kind), element)
        : shaderFloat(element);
    }
    case 'call': {
      const name = node.name.toLowerCase();
      const samplerCall =
        name === 'tex2d' ||
        name === 'tex3d' ||
        name === 'texture' ||
        name === 'texture2d' ||
        name === 'texture3d' ||
        name === 'samplenoisevolumelq' ||
        name === 'samplenoisevolumehq' ||
        name === 'tex2dlod' ||
        name === 'tex2dbias' ||
        name === 'tex2dgrad';
      const args = node.args
        .map((arg) => compileShaderExpressionNode(arg, env, depth + 1))
        .filter((value): value is ShaderNodeValue => value !== null);
      // The compiler writes `hue_shader` as a call for WebGL's sake.
      if (name === 'hueshadercolor') {
        return getShaderEnvValue(env, 'hue_shader');
      }
      // Sampler calls carry a sampler identifier (sampler_main, blur1Tex, …)
      // that resolves through the binding table, not the scalar env, so it is
      // allowed to stay uncompiled. Every other call needs all args.
      if (
        args.length !== node.args.length &&
        !(samplerCall && args.length >= node.args.length - 1)
      ) {
        return null;
      }
      const matrixName = name.replace(/^float([234])x\1$/u, 'mat$1');
      const vectorWidth = VECTOR_CONSTRUCTOR_WIDTHS[name];
      if (vectorWidth) {
        return buildShaderVector(vectorWidth, args);
      }
      const helper = env.perPixelUv
        ? compileEelFunctionNode(name, args, env)
        : compilePreambleHelperNode(name, args);
      if (helper) {
        return helper;
      }
      const constructorPattern = resolveDirectShaderConstructorPattern(
        matrixName,
        args.map((entry) => entry.kind),
      );
      if (constructorPattern === 'mat2-quad') {
        // GLSL column-major: mat2(a, b, c, d) → col0=(a, b), col1=(c, d).
        const s0 = coerceShaderValue(args[0], 'scalar').node;
        const s1 = coerceShaderValue(args[1], 'scalar').node;
        const s2 = coerceShaderValue(args[2], 'scalar').node;
        const s3 = coerceShaderValue(args[3], 'scalar').node;
        return shaderMat2(shaderVec2(s0, s1), shaderVec2(s2, s3));
      }
      if (constructorPattern === 'mat2-pair') {
        return shaderMat2(
          coerceShaderValue(args[0], 'vec2'),
          coerceShaderValue(args[1], 'vec2'),
        );
      }
      if (
        matrixName === 'mat2' &&
        args.length === 1 &&
        args[0].kind === 'vec4'
      ) {
        return coerceShaderValue(args[0], 'mat2');
      }
      if (constructorPattern === 'mat2-splat') {
        return coerceShaderValue(args[0], 'mat2');
      }
      if (constructorPattern === 'mat2-copy') {
        return args[0];
      }
      if (constructorPattern === 'mat3-nine') {
        const s = args.map((arg) => coerceShaderValue(arg, 'scalar').node);
        return shaderMatrix('mat3', [
          vec3(s[0], s[1], s[2]),
          vec3(s[3], s[4], s[5]),
          vec3(s[6], s[7], s[8]),
        ]);
      }
      if (constructorPattern === 'mat3-triple') {
        return shaderMatrix(
          'mat3',
          args.map((arg) => coerceShaderValue(arg, 'vec3').node),
        );
      }
      if (constructorPattern === 'mat3-splat') {
        return diagonalShaderMatrix(
          'mat3',
          coerceShaderValue(args[0], 'scalar').node,
        );
      }
      if (constructorPattern === 'mat4-sixteen') {
        const s = args.map((arg) => coerceShaderValue(arg, 'scalar').node);
        return shaderMatrix('mat4', [
          vec4(s[0], s[1], s[2], s[3]),
          vec4(s[4], s[5], s[6], s[7]),
          vec4(s[8], s[9], s[10], s[11]),
          vec4(s[12], s[13], s[14], s[15]),
        ]);
      }
      if (constructorPattern === 'mat4-quad') {
        return shaderMatrix(
          'mat4',
          args.map((arg) => coerceShaderValue(arg, 'vec4').node),
        );
      }
      if (constructorPattern === 'mat4-splat') {
        return diagonalShaderMatrix(
          'mat4',
          coerceShaderValue(args[0], 'scalar').node,
        );
      }
      if (
        constructorPattern === 'mat3-copy' ||
        constructorPattern === 'mat4-copy'
      ) {
        return args[0];
      }
      // MilkDrop 2 preamble helpers — see the matching GLSL emitter case in
      // compiler/shader-analysis-glsl.ts. Bodies call these without defining
      // them, so both backends have to supply them or the preset renders
      // black.
      if ((name === 'getpixel' || name === 'getblur0') && args.length >= 1) {
        const sampleUv = coerceShaderValue(args[0], 'vec2').node;
        const mainSample = env.sampleMainNode
          ? env.sampleMainNode(sampleUv)
          : env.uniforms.currentTex.sample(
              env.sampleUvNode(sampleUv, env.uniforms.textureWrap),
            ).rgb;
        return makeShaderValue('vec3', mainSample);
      }
      const blurHelperMatch = /^getblur([123])$/.exec(name);
      if (blurHelperMatch && args.length >= 1) {
        const level = blurHelperMatch[1] as '1' | '2' | '3';
        const sampleUv = coerceShaderValue(args[0], 'vec2').node;
        const blurTexture = env.uniforms[`blur${level}Tex`];
        return makeShaderValue(
          'vec3',
          blurTexture
            .sample(env.sampleUvNode(sampleUv, env.uniforms.textureWrap))
            .rgb.mul(env.uniforms[`scale${level}`])
            .add(env.uniforms[`bias${level}`]),
        );
      }
      if (
        (name === 'tex2d' ||
          name === 'tex3d' ||
          name === 'texture' ||
          name === 'texture2d' ||
          name === 'texture3d') &&
        node.args.length >= 2
      ) {
        const samplerArg = node.args[0];
        const rawSourceName =
          samplerArg?.type === 'identifier'
            ? samplerArg.name.toLowerCase()
            : 'sampler_main';
        const sourceName =
          TEXTURE_IDENTIFIER_TO_SAMPLER[rawSourceName] ?? rawSourceName;
        const coordinate = args[0];
        if (!coordinate) {
          return null;
        }
        const noiseName = NOISE_IDENTIFIER_TO_NAME[rawSourceName];
        if (noiseName) {
          return sampleValue(
            env,
            getNoiseNode(noiseName).sample(
              coerceShaderValue(coordinate, 'vec2').node,
            ),
          );
        }
        const explicitVolumeSample = name === 'tex3d' || name === 'texture3d';
        const inferredVolumeSample =
          name === 'texture' && coordinate.kind === 'vec3';
        const sampleDimension =
          explicitVolumeSample || inferredVolumeSample ? '3d' : '2d';
        const resolvedBinding = resolveDirectShaderSamplerBinding(
          sourceName,
          sampleDimension,
        );
        if (!resolvedBinding) {
          return null;
        }
        const sampleUv =
          coordinate.kind === 'vec3'
            ? vec2(coordinate.node.x, coordinate.node.y)
            : coerceShaderValue(coordinate, 'vec2').node;
        const sampleZ =
          coordinate.kind === 'vec3' ? coordinate.node.z : float(0);
        if (resolvedBinding.canonicalSource === 'main') {
          if (env.sampleMainNode) {
            return sampleValue(env, vec4(env.sampleMainNode(sampleUv), 1));
          }
          return sampleValue(
            env,
            env.uniforms.currentTex.sample(
              env.sampleUvNode(sampleUv, env.uniforms.textureWrap),
            ),
          );
        }
        if (
          resolvedBinding.canonicalSource === 'pw_main' ||
          resolvedBinding.canonicalSource === 'pc_main'
        ) {
          return sampleValue(
            env,
            env.uniforms.previousTex.sample(
              env.sampleUvNode(sampleUv, env.uniforms.textureWrap),
            ),
          );
        }
        if (resolvedBinding.canonicalSource === 'fc_main') {
          return sampleValue(
            env,
            env.uniforms.warpTex.sample(
              env.sampleUvNode(sampleUv, env.uniforms.textureWrap),
            ),
          );
        }
        return sampleValue(
          env,
          env.sampleAuxTextureNode.sampleStatic(
            resolvedBinding.canonicalSource,
            sampleDimension,
            sampleUv,
            sampleZ,
          ),
        );
      }
      if (
        (name === 'samplenoisevolumelq' || name === 'samplenoisevolumehq') &&
        args.length >= 1
      ) {
        const coordinate = args[0];
        const at =
          coordinate.kind === 'vec3'
            ? coordinate.node
            : vec3(coerceShaderValue(coordinate, 'vec2').node, 0);
        return sampleValue(
          env,
          getNoiseNode(
            name === 'samplenoisevolumehq' ? 'volumeHq' : 'volumeLq',
          ).sample(at),
        );
      }
      if (
        (name === 'tex2dlod' || name === 'tex2dbias' || name === 'tex2dgrad') &&
        node.args.length >= 2 &&
        args.length >= 1
      ) {
        const samplerArg = node.args[0];
        const rawSourceName =
          samplerArg?.type === 'identifier'
            ? samplerArg.name.toLowerCase()
            : 'sampler_main';
        const noiseName = NOISE_IDENTIFIER_TO_NAME[rawSourceName];
        const sourceName =
          TEXTURE_IDENTIFIER_TO_SAMPLER[rawSourceName] ?? rawSourceName;
        const resolvedBinding = resolveDirectShaderSamplerBinding(
          noiseName ? 'noise' : sourceName,
          '2d',
        );
        if (!resolvedBinding) {
          return null;
        }
        const textureNode = noiseName
          ? getNoiseNode(noiseName)
          : resolveDirectShaderTextureNode(
              env,
              resolvedBinding.canonicalSource,
            );
        if (!textureNode) {
          return null;
        }
        const coordinate = args[0];
        const coordUv =
          coordinate.kind === 'vec4'
            ? vec2(coordinate.node.x, coordinate.node.y)
            : coerceShaderValue(coordinate, 'vec2').node;
        // These variants sample through `.grad()`/`.level()`/`.bias()`, so
        // they cannot go through sampleFeedbackTarget and have to pick the
        // right coordinate space themselves: render-target space for the
        // feedback textures, plain screen space for uploaded ones.
        const sampleUv = RENDER_TARGET_SHADER_SOURCES.has(
          resolvedBinding.canonicalSource,
        )
          ? env.sampleUvNode(coordUv, env.uniforms.textureWrap)
          : (env.sampleUploadedUvNode ?? screenSampleUvNode)(
              coordUv,
              env.uniforms.textureWrap,
            );
        if (name === 'tex2dgrad') {
          const dx =
            args.length >= 2
              ? coerceShaderValue(args[1], 'vec2').node
              : dFdx(coordUv);
          const dy =
            args.length >= 3
              ? coerceShaderValue(args[2], 'vec2').node
              : dFdy(coordUv);
          return makeShaderValue(
            'vec3',
            textureNode.grad(dx, dy).sample(sampleUv).rgb,
          );
        }
        const level =
          coordinate.kind === 'vec4' ? coordinate.node.w : (args[1]?.node ?? 0);
        if (name === 'tex2dlod') {
          return makeShaderValue(
            'vec3',
            textureNode.level(level).sample(sampleUv).rgb,
          );
        }
        return makeShaderValue(
          'vec3',
          textureNode.bias(level).sample(sampleUv).rgb,
        );
      }
      if ((name === 'mix' || name === 'lerp') && args.length >= 3) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        const left = coerceShaderValue(args[0], resultKind).node;
        const right = coerceShaderValue(args[1], resultKind).node;
        const amount =
          args[2].kind === 'scalar'
            ? args[2].node
            : coerceShaderValue(args[2], resultKind).node;
        return shaderValueFromNode(mix(left, right, amount), resultKind);
      }
      if (name === 'if' && args.length >= 3) {
        const resultKind = getShaderResultKind(args[1], args[2]);
        const condition = toShaderBool(
          args[0].kind === 'scalar'
            ? args[0]
            : coerceShaderValue(args[0], resultKind),
        );
        const whenTrue = coerceShaderValue(args[1], resultKind).node;
        const whenFalse = coerceShaderValue(args[2], resultKind).node;
        return shaderValueFromNode(
          mix(whenFalse, whenTrue, condition),
          resultKind,
        );
      }
      if (name === 'step' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        const edge = coerceShaderValue(args[0], resultKind).node;
        const value = coerceShaderValue(args[1], resultKind).node;
        return shaderValueFromNode(step(edge, value), resultKind);
      }
      if (name === 'smoothstep' && args.length >= 3) {
        const resultKind = getShaderResultKind(args[0], args[2]);
        return shaderValueFromNode(
          smoothstep(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
            coerceShaderValue(args[2], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'sigmoid' && args.length >= 1) {
        const resultKind = args[0]?.kind ?? 'scalar';
        const value = coerceShaderValue(args[0], resultKind).node;
        const slope = coerceShaderValue(
          args[1] ?? shaderFloat(1),
          resultKind,
        ).node;
        return shaderValueFromNode(
          float(1).div(
            float(1).add(pow(float(Math.E), value.mul(slope).mul(-1))),
          ),
          resultKind,
        );
      }
      if ((name === 'mod' || name === 'fmod') && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          createModNode(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'abs' && args.length >= 1) {
        return shaderValueFromNode(abs(args[0].node), args[0].kind);
      }
      if (name === 'pow' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          createPowNode(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'sqrt' && args.length >= 1) {
        return shaderValueFromNode(pow(args[0].node, 0.5), args[0].kind);
      }
      if (name === 'sin' && args.length >= 1) {
        return shaderValueFromNode(sin(args[0].node), args[0].kind);
      }
      if (name === 'cos' && args.length >= 1) {
        return shaderValueFromNode(cos(args[0].node), args[0].kind);
      }
      if (name === 'fract' && args.length >= 1) {
        return shaderValueFromNode(fract(args[0].node), args[0].kind);
      }
      if (name === 'floor' && args.length >= 1) {
        return shaderValueFromNode(floor(args[0].node), args[0].kind);
      }
      if (name === 'min' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          min(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'max' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          max(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'clamp' && args.length >= 3) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          clamp(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
            coerceShaderValue(args[2], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'length' && args.length >= 1) {
        return shaderFloat(length(args[0].node));
      }
      if (name === 'dot' && args.length >= 2) {
        const kind = getShaderResultKind(args[0], args[1]);
        const left = coerceShaderValue(args[0], kind).node;
        const right = coerceShaderValue(args[1], kind).node;
        return shaderFloat(
          kind === 'scalar' ? left.mul(right) : dot(left, right),
        );
      }
      if (name === 'above' && args.length >= 2) {
        return shaderFloat(
          createComparisonNode('>', args[0].node, args[1].node),
        );
      }
      if (name === 'below' && args.length >= 2) {
        return shaderFloat(
          createComparisonNode('<', args[0].node, args[1].node),
        );
      }
      // NS-EEL predicates and sqr() reach this compiler through per_pixel
      // blocks (runPerPixelProgram), never through HLSL bodies. They were
      // unknown here, so every statement using one was dropped and the warp
      // silently differed from MilkDrop — 306 bundled presets carry such
      // code, 128 of them `equal()` alone (2026-09-15). Same close-factor
      // semantics as the CPU tiers in compiler/eel-function-table.ts.
      const allScalar = args.every((entry) => entry.kind === 'scalar');
      if (name === 'equal' && args.length >= 2 && allScalar) {
        return shaderFloat(
          select(
            abs(args[0].node.sub(args[1].node)).lessThanEqual(
              MILKDROP_EEL_CLOSE_FACTOR,
            ),
            float(1),
            float(0),
          ),
        );
      }
      if (name === 'equal' && args.length >= 2) {
        // GLSL's own equal() on vectors, cast to a mask by its vecN(...).
        const kind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          float(1).sub(
            sign(
              abs(
                coerceShaderValue(args[0], kind).node.sub(
                  coerceShaderValue(args[1], kind).node,
                ),
              ),
            ),
          ),
          kind,
        );
      }
      if (name === 'sqr' && args.length >= 1 && allScalar) {
        const operand = float(args[0].node).toVar();
        return shaderFloat(operand.mul(operand));
      }
      if (name === 'bnot' && args.length >= 1 && allScalar) {
        return shaderFloat(
          select(
            abs(args[0].node).greaterThan(MILKDROP_EEL_CLOSE_FACTOR),
            float(0),
            float(1),
          ),
        );
      }
      if (
        (name === 'band' || name === 'bor') &&
        args.length >= 2 &&
        allScalar
      ) {
        const leftTrue = abs(args[0].node).greaterThan(
          MILKDROP_EEL_CLOSE_FACTOR,
        );
        const rightTrue = abs(args[1].node).greaterThan(
          MILKDROP_EEL_CLOSE_FACTOR,
        );
        return shaderFloat(
          select(
            name === 'band' ? leftTrue.and(rightTrue) : leftTrue.or(rightTrue),
            float(1),
            float(0),
          ),
        );
      }
      if (
        (name === 'greaterthanequal' ||
          name === 'greaterthan' ||
          name === 'lessthanequal' ||
          name === 'lessthan') &&
        args.length >= 2
      ) {
        // Component-wise vector comparisons (GLSL bvec result re-cast to a
        // numeric vec via the enclosing vecN(...) constructor).
        const kind = getShaderResultKind(args[0], args[1]);
        const lhs = coerceShaderValue(args[0], kind).node;
        const rhs = coerceShaderValue(args[1], kind).node;
        const compare = (a: any, b: any) => {
          const ge = step(b, a);
          const le = step(a, b);
          if (name === 'greaterthanequal') return ge;
          if (name === 'lessthanequal') return le;
          const equal = ge.mul(le);
          return name === 'greaterthan'
            ? ge.mul(float(1).sub(equal))
            : le.mul(float(1).sub(equal));
        };
        if (kind === 'scalar') {
          return shaderFloat(
            createComparisonNode(
              name === 'greaterthanequal'
                ? '>='
                : name === 'greaterthan'
                  ? '>'
                  : name === 'lessthanequal'
                    ? '<='
                    : '<',
              lhs,
              rhs,
            ),
          );
        }
        if (kind === 'vec2') {
          return shaderVec2(compare(lhs.x, rhs.x), compare(lhs.y, rhs.y));
        }
        if (kind === 'vec3') {
          return shaderVec3(
            compare(lhs.x, rhs.x),
            compare(lhs.y, rhs.y),
            compare(lhs.z, rhs.z),
          );
        }
        return shaderVec4(
          compare(lhs.x, rhs.x),
          compare(lhs.y, rhs.y),
          compare(lhs.z, rhs.z),
          compare(lhs.w, rhs.w),
        );
      }
      if (name === 'saturate' && args.length >= 1) {
        return shaderValueFromNode(clamp(args[0].node, 0, 1), args[0].kind);
      }
      if (name === 'tan' && args.length >= 1) {
        return shaderValueFromNode(tan(args[0].node), args[0].kind);
      }
      if (name === 'asin' && args.length >= 1) {
        return shaderValueFromNode(asin(args[0].node), args[0].kind);
      }
      if (name === 'acos' && args.length >= 1) {
        return shaderValueFromNode(acos(args[0].node), args[0].kind);
      }
      if (name === 'atan' && args.length >= 1) {
        return shaderValueFromNode(
          args.length >= 2
            ? atan(args[0].node, args[1].node)
            : atan(args[0].node),
          args[0].kind,
        );
      }
      if (name === 'atan2' && args.length >= 2) {
        return shaderValueFromNode(
          atan(args[0].node, args[1].node),
          args[0].kind,
        );
      }
      if (name === 'ceil' && args.length >= 1) {
        return shaderValueFromNode(ceil(args[0].node), args[0].kind);
      }
      if (name === 'sign' && args.length >= 1) {
        return shaderValueFromNode(sign(args[0].node), args[0].kind);
      }
      if (name === 'exp' && args.length >= 1) {
        return shaderValueFromNode(exp(args[0].node), args[0].kind);
      }
      if (name === 'exp2' && args.length >= 1) {
        return shaderValueFromNode(exp2(args[0].node), args[0].kind);
      }
      if (name === 'log' && args.length >= 1) {
        return shaderValueFromNode(
          log(max(args[0].node, float(0.000001))),
          args[0].kind,
        );
      }
      if (name === 'log2' && args.length >= 1) {
        return shaderValueFromNode(
          log2(max(args[0].node, float(0.000001))),
          args[0].kind,
        );
      }
      if (name === 'log10' && args.length >= 1) {
        return shaderValueFromNode(
          log(max(args[0].node, float(0.000001))).mul(float(Math.LOG10E)),
          args[0].kind,
        );
      }
      if (name === 'rsqrt' && args.length >= 1) {
        return shaderValueFromNode(
          inversesqrt(max(args[0].node, float(0.000001))),
          args[0].kind,
        );
      }
      if (name === 'inversesqrt' && args.length >= 1) {
        return shaderValueFromNode(
          inversesqrt(max(args[0].node, float(0.000001))),
          args[0].kind,
        );
      }
      if (name === 'trunc' && args.length >= 1) {
        return shaderValueFromNode(trunc(args[0].node), args[0].kind);
      }
      if (name === 'round' && args.length >= 1) {
        return shaderValueFromNode(round(args[0].node), args[0].kind);
      }
      if (name === 'frac' && args.length >= 1) {
        return shaderValueFromNode(fract(args[0].node), args[0].kind);
      }
      if (name === 'fwidth' && args.length >= 1) {
        return shaderValueFromNode(fwidth(args[0].node), args[0].kind);
      }
      if (name === 'ddx' && args.length >= 1) {
        return shaderValueFromNode(dFdx(args[0].node), args[0].kind);
      }
      if (name === 'ddy' && args.length >= 1) {
        return shaderValueFromNode(dFdy(args[0].node), args[0].kind);
      }
      if (name === 'dfdx' && args.length >= 1) {
        return shaderValueFromNode(dFdx(args[0].node), args[0].kind);
      }
      if (name === 'dfdy' && args.length >= 1) {
        return shaderValueFromNode(dFdy(args[0].node), args[0].kind);
      }
      if (name === 'cross' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          cross(
            coerceShaderValue(args[0], 'vec3').node,
            coerceShaderValue(args[1], 'vec3').node,
          ),
          resultKind,
        );
      }
      if (name === 'normalize' && args.length >= 1) {
        // HLSL accepts normalize(float) — x / |x|, i.e. ±1 — but WGSL's
        // normalize only takes vectors, so forwarding a scalar produced
        // "no matching call to 'normalize(f32)'" and the whole module failed
        // to parse (martin-adrift-on-a-dead-planet-*, martin-sphery-tales*,
        // 2026-09-15). sign() matches everywhere except exactly 0, where
        // HLSL yields NaN and MilkDrop's clamp would zero it anyway.
        if (args[0].kind === 'scalar') {
          return shaderFloat(sign(args[0].node));
        }
        return shaderValueFromNode(normalize(args[0].node), args[0].kind);
      }
      if (name === 'reflect' && args.length >= 2) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          reflect(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'refract' && args.length >= 3) {
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          refract(
            coerceShaderValue(args[0], resultKind).node,
            coerceShaderValue(args[1], resultKind).node,
            coerceShaderValue(args[2], 'scalar').node,
          ),
          resultKind,
        );
      }
      if (name === 'mul' && args.length >= 2) {
        // HLSL mul(a, b) is the matrix product when either side is a matrix
        // (mul(v, M) is the row-vector form); the normalizer leaves it as a
        // call, so route it through the same column-major arithmetic as `*`.
        if (
          isShaderMatrixKind(args[0].kind) ||
          isShaderMatrixKind(args[1].kind)
        ) {
          return applyShaderBinaryNode('*', args[0], args[1]);
        }
        const resultKind = getShaderResultKind(args[0], args[1]);
        return shaderValueFromNode(
          coerceShaderValue(args[0], resultKind).node.mul(
            coerceShaderValue(args[1], resultKind).node,
          ),
          resultKind,
        );
      }
      if (name === 'transpose' && args.length >= 1) {
        if (isShaderLargeMatrixKind(args[0].kind)) {
          return transposeShaderMatrix(args[0]);
        }
        if (args[0].kind === 'mat2') {
          // Packed as a vec4 of columns, so TSL's transpose would be applied
          // to a vector; swap the off-diagonal components instead.
          const c0 = shaderMat2Column(args[0], 0);
          const c1 = shaderMat2Column(args[0], 1);
          return shaderMat2(
            shaderVec2(c0.node.x, c1.node.x),
            shaderVec2(c0.node.y, c1.node.y),
          );
        }
        return shaderValueFromNode(transpose(args[0].node), args[0].kind);
      }
      if (name === 'float' && args.length >= 1) {
        return shaderValueFromNode(float(args[0].node), args[0].kind);
      }
      if (name === 'half' && args.length >= 1) {
        return shaderValueFromNode(float(args[0].node), args[0].kind);
      }
      if (name === 'int' && args.length >= 1) {
        return shaderValueFromNode(int(args[0].node), args[0].kind);
      }
      if (name === 'bool' && args.length >= 1) {
        // Truthiness as a float 0/1, not a WGSL bool: every value in this
        // executor is numeric, so `!(bool(sw1))` ran toShaderBool's abs() on
        // a bool and the module failed to parse ("no matching call to
        // 'abs(bool)'", martin-sphery-tales, 2026-09-15). HLSL's bool(x) is
        // x != 0, which is exactly the step below on a scalar; a vector
        // keeps its per-component truthiness.
        if (args[0].kind === 'scalar') {
          return shaderFloat(toShaderBool(args[0]));
        }
        return shaderValueFromNode(
          step(0.0001, abs(args[0].node)),
          args[0].kind,
        );
      }
      // Named so the "Dropped N/M per-pixel statement(s)" log can say which
      // call sank the statement, not just which target vanished.
      env.unresolvedNames?.add(`${name}()`);
      return null;
    }
  }
}
