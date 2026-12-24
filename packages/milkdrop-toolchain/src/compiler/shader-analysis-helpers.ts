/**
 * The predicate and extraction vocabulary `shader-analysis.ts` is written in.
 *
 * Split out so the analysis pass reads as a sequence of decisions rather than a
 * wall of AST matching. Everything here is small, pure and individually
 * testable: does this expression sample the main texture, is this identifier a
 * UV, what blend mode does this text name, what scalar does this control
 * resolve to.
 *
 * Each helper encodes an observed MilkDrop behavior, so they are more specific
 * than they look — `isIdentityTextureSampleExpression` matches the shapes real
 * presets write, not every expression that is mathematically an identity.
 * Widening one to be "more correct" is how presets that used to render start
 * rendering differently. Add a case beside the existing ones instead, and cover
 * it in `tests/unit/milkdrop-compiler.test.ts`.
 */
import {
  evaluateMilkdropExpression,
  parseMilkdropExpression,
} from '../expression.ts';
import { evaluateMilkdropShaderExpression } from '../shader-ast.ts';
import { normalizeMilkdropShaderCallName } from '../shader-expression-shared.ts';
import {
  classifyTex3dSamplerEquivalence,
  isMilkdropShaderSamplerName,
  isMilkdropVolumeShaderSamplerName,
  normalizeMilkdropShaderSamplerName,
} from '../shader-samplers.ts';
import type {
  MilkdropExpressionNode,
  MilkdropExtractedShaderSampleMetadata,
  MilkdropShaderControlExpressions,
  MilkdropShaderControls,
  MilkdropShaderExpressionNode,
  MilkdropShaderSampleDimension,
  MilkdropShaderTextureBlendMode,
  MilkdropShaderTextureSampler,
} from '../types.ts';
import { DEFAULT_MILKDROP_STATE } from './default-state.ts';

const SHADER_TEXTURE_BLEND_MODES = new Set([
  'none',
  'replace',
  'mix',
  'add',
  'multiply',
  'subtract',
]);

export function createDefaultShaderControls(): MilkdropShaderControls {
  return {
    warpScale: 0,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    zoom: 1,
    saturation: 1,
    contrast: 1,
    colorScale: { r: 1, g: 1, b: 1 },
    hueShift: 0,
    mixAlpha: 0,
    brightenBoost: 0,
    invertBoost: 0,
    solarizeBoost: 0,
    tint: { r: 1, g: 1, b: 1 },
    textureLayer: {
      source: 'none',
      mode: 'none',
      sampleDimension: '2d',
      inverted: false,
      amount: 0,
      scaleX: 1,
      scaleY: 1,
      offsetX: 0,
      offsetY: 0,
      volumeSliceZ: null,
    },
    warpTexture: {
      source: 'none',
      sampleDimension: '2d',
      amount: 0,
      scaleX: 1,
      scaleY: 1,
      offsetX: 0,
      offsetY: 0,
      volumeSliceZ: null,
    },
  };
}

export function createDefaultShaderControlExpressions(): MilkdropShaderControlExpressions {
  return {
    warpScale: null,
    offsetX: null,
    offsetY: null,
    rotation: null,
    zoom: null,
    saturation: null,
    contrast: null,
    colorScale: { r: null, g: null, b: null },
    hueShift: null,
    mixAlpha: null,
    brightenBoost: null,
    invertBoost: null,
    solarizeBoost: null,
    tint: { r: null, g: null, b: null },
    textureLayer: {
      sampleDimension: '2d',
      amount: null,
      scaleX: null,
      scaleY: null,
      offsetX: null,
      offsetY: null,
      volumeSliceZ: null,
    },
    warpTexture: {
      sampleDimension: '2d',
      amount: null,
      scaleX: null,
      scaleY: null,
      offsetX: null,
      offsetY: null,
      volumeSliceZ: null,
    },
  };
}

type ShaderRuntimeValue = Exclude<
  ReturnType<typeof evaluateMilkdropShaderExpression>,
  null
>;
export type ShaderRuntimeEnv = Record<string, ShaderRuntimeValue>;
export type ShaderExpressionEnv = Record<string, MilkdropShaderExpressionNode>;

export function isShaderScalarValue(
  value: ReturnType<typeof evaluateMilkdropShaderExpression>,
): value is Extract<ShaderRuntimeValue, { kind: 'scalar' }> {
  return value?.kind === 'scalar';
}

export function normalizeShaderCallName(value: string) {
  return normalizeMilkdropShaderCallName(value);
}

/**
 * MilkDrop shader identifiers that map to runtime audio signals. Shared by
 * the raw-text normalizer (shader-analysis.ts) and the GLSL composite emitter
 * (shader-analysis-glsl.ts); both translate these aliases to `signal*`
 * uniforms so there is one table instead of two hand-synced copies.
 */
export const MILKDROP_SIGNAL_NAME_ALIASES: Record<string, string> = {
  time: 'signalTime',
  bass: 'signalBass',
  bass_att: 'signalBassAtt',
  mid: 'signalMid',
  mids: 'signalMid',
  mid_att: 'signalMidAtt',
  mids_att: 'signalMidAtt',
  treb: 'signalTreb',
  treble: 'signalTreb',
  treb_att: 'signalTrebAtt',
  treble_att: 'signalTrebAtt',
  trebatt: 'signalTrebAtt',
  trebleatt: 'signalTrebAtt',
  percussive: 'signalPercussive',
  harmonic: 'signalHarmonic',
  percussive_ratio: 'signalPercussiveRatio',
  percussiveratio: 'signalPercussiveRatio',
  percussive_low: 'signalPercussiveLow',
  percussivelow: 'signalPercussiveLow',
  percussive_mid: 'signalPercussiveMid',
  percussivemid: 'signalPercussiveMid',
  percussive_high: 'signalPercussiveHigh',
  percussivehigh: 'signalPercussiveHigh',
  beat: 'signalBeat',
  beat_pulse: 'signalBeatPulse',
  progress: 'signalProgress',
  frame: 'signalFrame',
  fps: 'signalFps',
  vol: 'signalEnergy',
  vol_att: 'signalEnergy',
  rms: 'signalEnergy',
};

/** MilkDrop's per-frame random vector, emitted identically by the warp-text
 * normalizer and the composite emitter. */
export const MILKDROP_RAND_FRAME_GLSL =
  'vec4(fract(sin(signalTime * 12.9898 + 1.0) * 43758.5453), fract(sin(signalTime * 78.233 + 2.0) * 43758.5453), fract(sin(signalTime * 39.346 + 3.0) * 43758.5453), fract(sin(signalTime * 93.989 + 4.0) * 43758.5453))';

/**
 * `texsize*` substitutions, shared by the raw-text rewrite chain
 * (shader-analysis.ts) and the statement emitter (shader-analysis-glsl.ts) so
 * the two cannot drift — the same reason MILKDROP_SIGNAL_NAME_ALIASES is
 * shared. Each is a vec4 whose xy is the size and zw the reciprocal.
 */
/** Main/feedback/blur textures: the live feedback target size. */
export const MILKDROP_TEXSIZE_MAIN_GLSL = 'vec4(1.0 / texelSize, texelSize)';
/** MilkDrop's flat noise textures are 256². */
export const MILKDROP_TEXSIZE_NOISE_GLSL =
  'vec4(256.0, 256.0, 0.00390625, 0.00390625)';
/** Its noise volumes are 32³. */
export const MILKDROP_TEXSIZE_NOISEVOL_GLSL =
  'vec4(32.0, 32.0, 0.03125, 0.03125)';
/**
 * Custom-texture sizes (texsize_mcode1, texsize_cells, …) have no uniform
 * behind them — MilkDrop injects them at runtime, this pipeline does not — and
 * every bundled substitute texture is 640².
 */
export const MILKDROP_TEXSIZE_SUBSTITUTE_GLSL =
  'vec4(640.0, 640.0, 0.0015625, 0.0015625)';

const SIGNAL_NAME_ALIAS_PATTERN = new RegExp(
  `\\b(?:${Object.keys(MILKDROP_SIGNAL_NAME_ALIASES)
    .sort((a, b) => b.length - a.length)
    .join('|')})\\b`,
  'giu',
);

/**
 * Builds the `\bname\b → signal*` replacement chain the raw-text normalizer
 * applies. `\b` word boundaries keep `bass` from matching inside `bass_att`,
 * so per-alias ordering is safe; keys are still emitted longest-first so the
 * more specific alias wins when a name is a prefix of another.
 */
export function buildMilkdropSignalNameReplacements(text: string): string {
  return text.replace(
    SIGNAL_NAME_ALIAS_PATTERN,
    (match) => MILKDROP_SIGNAL_NAME_ALIASES[match.toLowerCase()] ?? match,
  );
}

export function normalizeShaderSyntax(value: string) {
  return value
    .trim()
    .replace(/texture2d/giu, 'tex2d')
    .replace(/texture3d/giu, 'tex3d')
    .replace(/\btexture(?=\()/giu, 'tex2d')
    .replace(/\bfloat2\b/giu, 'vec2')
    .replace(/\bfloat3\b/giu, 'vec3')
    .replace(/\bfloat4\b/giu, 'vec4');
}

export function resolveShaderExpressionIdentifiers(
  node: MilkdropShaderExpressionNode,
  env: ShaderExpressionEnv,
  visited = new Set<string>(),
): MilkdropShaderExpressionNode {
  switch (node.type) {
    case 'identifier': {
      const key = node.name.toLowerCase();
      const resolved = env[key];
      if (!resolved || visited.has(key)) {
        return {
          ...node,
          name: key,
        };
      }
      const nextVisited = new Set(visited);
      nextVisited.add(key);
      return resolveShaderExpressionIdentifiers(resolved, env, nextVisited);
    }
    case 'unary':
      return {
        ...node,
        operand: resolveShaderExpressionIdentifiers(node.operand, env, visited),
      };
    case 'binary':
      return {
        ...node,
        left: resolveShaderExpressionIdentifiers(node.left, env, visited),
        right: resolveShaderExpressionIdentifiers(node.right, env, visited),
      };
    case 'call':
      return {
        ...node,
        name: normalizeShaderCallName(node.name),
        args: node.args.map((arg) =>
          resolveShaderExpressionIdentifiers(arg, env, visited),
        ),
      };
    case 'member':
      return {
        ...node,
        property: node.property.toLowerCase(),
        object: resolveShaderExpressionIdentifiers(node.object, env, visited),
      };
    case 'index':
      return {
        ...node,
        object: resolveShaderExpressionIdentifiers(node.object, env, visited),
        index: resolveShaderExpressionIdentifiers(node.index, env, visited),
      };
    case 'literal':
      return node;
  }
}

export function toMilkdropExpression(
  node: MilkdropShaderExpressionNode,
  depth = 0,
): MilkdropExpressionNode | null {
  if (depth > 200) {
    return null;
  }
  switch (node.type) {
    case 'literal':
      return { type: 'literal', value: node.value };
    case 'identifier':
      return { type: 'identifier', name: node.name.toLowerCase() };
    case 'unary': {
      const operand = toMilkdropExpression(node.operand, depth + 1);
      if (!operand) {
        return null;
      }
      return {
        type: 'unary',
        operator: node.operator,
        operand,
      };
    }
    case 'binary': {
      const left = toMilkdropExpression(node.left, depth + 1);
      const right = toMilkdropExpression(node.right, depth + 1);
      if (!left || !right) {
        return null;
      }
      return {
        type: 'binary',
        operator: node.operator,
        left,
        right,
      };
    }
    case 'call': {
      const name = normalizeShaderCallName(node.name);
      if (
        name === 'vec2' ||
        name === 'vec3' ||
        name === 'vec4' ||
        name === 'tex2d' ||
        name === 'tex3d'
      ) {
        return null;
      }
      const args = node.args
        .map((arg) => toMilkdropExpression(arg, depth + 1))
        .filter((arg): arg is MilkdropExpressionNode => arg !== null);
      if (args.length !== node.args.length) {
        return null;
      }
      return {
        type: 'call',
        // A shader's mod() is the float remainder; an equation's is not.
        name: name === 'mod' ? 'fmod' : name,
        args,
      };
    }
    case 'member': {
      const prop = node.property.toLowerCase();
      if (node.object.type === 'call') {
        const objName = normalizeShaderCallName(node.object.name);
        if (objName === 'vec2' || objName === 'vec3' || objName === 'vec4') {
          let index = -1;
          if (prop === 'x' || prop === 'r' || prop === 's') index = 0;
          else if (prop === 'y' || prop === 'g' || prop === 't') index = 1;
          else if (prop === 'z' || prop === 'b' || prop === 'p') index = 2;
          else if (prop === 'w' || prop === 'a' || prop === 'q') index = 3;
          if (index >= 0 && index < node.object.args.length) {
            const arg = node.object.args[index];
            return arg ? toMilkdropExpression(arg, depth + 1) : null;
          }
        }
      }
      return null;
    }
    case 'index':
      return null;
  }
}

export function cloneShaderNode(node: MilkdropShaderExpressionNode) {
  return resolveShaderExpressionIdentifiers(node, {});
}

export function createShaderUnaryNode(
  operator: '+' | '-' | '!',
  operand: MilkdropShaderExpressionNode,
): MilkdropShaderExpressionNode {
  return {
    type: 'unary',
    operator,
    operand: cloneShaderNode(operand),
  };
}

export function createShaderBinaryNode(
  operator:
    | '+'
    | '-'
    | '*'
    | '/'
    | '%'
    | '^'
    | '<'
    | '<='
    | '>'
    | '>='
    | '=='
    | '!='
    | '&&'
    | '||'
    | '&'
    | '|',
  left: MilkdropShaderExpressionNode,
  right: MilkdropShaderExpressionNode,
): MilkdropShaderExpressionNode {
  return {
    type: 'binary',
    operator,
    left: cloneShaderNode(left),
    right: cloneShaderNode(right),
  };
}

function expandShaderVectorComponents(
  node: MilkdropShaderExpressionNode,
  size: 2 | 3,
  expressionEnv: ShaderExpressionEnv,
): MilkdropShaderExpressionNode[] | null {
  const resolved = resolveShaderExpressionIdentifiers(node, expressionEnv);
  if (resolved.type === 'call') {
    const name = resolved.name.toLowerCase();
    if (name === `vec${size}` && resolved.args.length >= size) {
      return resolved.args.slice(0, size).map((arg) => cloneShaderNode(arg));
    }
  }
  if (resolved.type === 'unary') {
    const operand = expandShaderVectorComponents(
      resolved.operand,
      size,
      expressionEnv,
    );
    if (!operand) {
      return null;
    }
    return operand.map((component) =>
      createShaderUnaryNode(resolved.operator, component),
    );
  }
  if (resolved.type === 'binary') {
    const leftVector = expandShaderVectorComponents(
      resolved.left,
      size,
      expressionEnv,
    );
    const rightVector = expandShaderVectorComponents(
      resolved.right,
      size,
      expressionEnv,
    );
    const leftScalar = toMilkdropExpression(resolved.left)
      ? Array.from({ length: size }, () => cloneShaderNode(resolved.left))
      : null;
    const rightScalar = toMilkdropExpression(resolved.right)
      ? Array.from({ length: size }, () => cloneShaderNode(resolved.right))
      : null;
    const left = leftVector ?? leftScalar;
    const right = rightVector ?? rightScalar;
    if (!left || !right) {
      return null;
    }
    return left.map((component, index) =>
      createShaderBinaryNode(
        resolved.operator,
        component,
        right[index] as MilkdropShaderExpressionNode,
      ),
    );
  }
  return null;
}

export function evaluateShaderScalarResult(
  node: MilkdropShaderExpressionNode,
  valueEnv: ShaderRuntimeEnv,
  scalarEnv: Record<string, number>,
  expressionEnv: ShaderExpressionEnv,
) {
  const resolved = resolveShaderExpressionIdentifiers(node, expressionEnv);
  const value = evaluateMilkdropShaderExpression(resolved, valueEnv, scalarEnv);
  if (!isShaderScalarValue(value)) {
    return null;
  }
  return {
    value: value.value,
    expression: toMilkdropExpression(resolved),
  };
}

export function evaluateShaderVectorResult(
  node: MilkdropShaderExpressionNode,
  size: 2 | 3,
  valueEnv: ShaderRuntimeEnv,
  scalarEnv: Record<string, number>,
  expressionEnv: ShaderExpressionEnv,
) {
  const components = expandShaderVectorComponents(node, size, expressionEnv);
  if (!components) {
    return null;
  }
  const values = components
    .map((component) =>
      evaluateMilkdropShaderExpression(component, valueEnv, scalarEnv),
    )
    .filter((value): value is Extract<ShaderRuntimeValue, { kind: 'scalar' }> =>
      isShaderScalarValue(value),
    );
  if (values.length !== size) {
    return null;
  }
  return {
    values: values.map((value) => value.value),
    expressions: components.map((component) => toMilkdropExpression(component)),
  };
}

export function parseShaderScalar(
  rawValue: string,
  env: Record<string, number> = DEFAULT_MILKDROP_STATE,
) {
  const numeric = Number(rawValue);
  if (Number.isFinite(numeric)) {
    return {
      value: numeric,
      expression: null,
    };
  }

  const expressionResult = parseMilkdropExpression(
    // Shader text, where mod() is the float remainder.
    rawValue.replace(/\bmod\s*\(/giu, 'fmod('),
    1,
  );
  if (!expressionResult.value) {
    return null;
  }

  return {
    value: evaluateMilkdropExpression(expressionResult.value, env),
    expression: expressionResult.value,
  };
}

export function splitShaderListValues(rawValue: string) {
  if (rawValue.includes(',')) {
    const values: string[] = [];
    let depth = 0;
    let start = 0;

    for (let index = 0; index < rawValue.length; index += 1) {
      const char = rawValue[index];
      if (char === '(') {
        depth += 1;
      } else if (char === ')') {
        depth = Math.max(depth - 1, 0);
      } else if (char === ',' && depth === 0) {
        values.push(rawValue.slice(start, index).trim());
        start = index + 1;
      }
    }

    values.push(rawValue.slice(start).trim());
    return values.filter(Boolean);
  }

  return rawValue
    .trim()
    .split(/\s+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function parseShaderTintList(
  rawValue: string,
  env: Record<string, number> = DEFAULT_MILKDROP_STATE,
) {
  const components = splitShaderListValues(rawValue)
    .slice(0, 3)
    .map((entry) => parseShaderScalar(entry, env));
  if (components.length < 3 || components.some((entry) => entry === null)) {
    return null;
  }
  const values = components as Array<{
    value: number;
    expression: MilkdropExpressionNode | null;
  }>;
  return {
    value: {
      r: Math.min(Math.max(values[0]?.value ?? 1, 0), 2),
      g: Math.min(Math.max(values[1]?.value ?? 1, 0), 2),
      b: Math.min(Math.max(values[2]?.value ?? 1, 0), 2),
    },
    expressions: {
      r: values[0]?.expression ?? null,
      g: values[1]?.expression ?? null,
      b: values[2]?.expression ?? null,
    },
  };
}

export function parseShaderVec2List(
  rawValue: string,
  env: Record<string, number> = DEFAULT_MILKDROP_STATE,
) {
  const components = splitShaderListValues(rawValue)
    .slice(0, 2)
    .map((entry) => parseShaderScalar(entry, env));
  if (components.length < 2 || components.some((entry) => entry === null)) {
    return null;
  }
  const values = components as Array<{
    value: number;
    expression: MilkdropExpressionNode | null;
  }>;
  return {
    value: {
      x: values[0]?.value ?? 0,
      y: values[1]?.value ?? 0,
    },
    expressions: {
      x: values[0]?.expression ?? null,
      y: values[1]?.expression ?? null,
    },
  };
}

export function parseShaderVec2Constructor(
  rawValue: string,
  env: Record<string, number> = DEFAULT_MILKDROP_STATE,
) {
  const match = normalizeShaderSyntax(rawValue).match(/^vec2\((.+)\)$/iu);
  if (!match) {
    return null;
  }
  return parseShaderVec2List(match[1] ?? '', env);
}

export function createLiteralExpression(value: number): MilkdropExpressionNode {
  return {
    type: 'literal',
    value,
  };
}

export function applyShaderExpressionOperator(
  operator: '=' | '+=' | '-=' | '*=' | '/=',
  currentValue: number,
  currentExpression: MilkdropExpressionNode | null,
  nextValue: number,
  nextExpression: MilkdropExpressionNode | null,
) {
  if (operator === '=') {
    return {
      value: nextValue,
      expression: nextExpression,
    };
  }

  const leftExpression =
    currentExpression ?? createLiteralExpression(currentValue);
  const rightExpression = nextExpression ?? createLiteralExpression(nextValue);
  const binaryOperator =
    operator === '+='
      ? '+'
      : operator === '-='
        ? '-'
        : operator === '*='
          ? '*'
          : '/';

  return {
    value:
      operator === '+='
        ? currentValue + nextValue
        : operator === '-='
          ? currentValue - nextValue
          : operator === '*='
            ? currentValue * nextValue
            : nextValue === 0
              ? 0
              : currentValue / nextValue,
    expression: {
      type: 'binary',
      operator: binaryOperator,
      left: leftExpression,
      right: rightExpression,
    } satisfies MilkdropExpressionNode,
  };
}

export function applyShaderControlValue(
  operator: '=' | '+=' | '-=' | '*=' | '/=',
  currentValue: number,
  currentExpression: MilkdropExpressionNode | null,
  nextValue: number,
  nextExpression: MilkdropExpressionNode | null,
) {
  return applyShaderExpressionOperator(
    operator,
    currentValue,
    currentExpression,
    nextValue,
    nextExpression,
  );
}

export function parseShaderVec3Constructor(
  rawValue: string,
  env: Record<string, number>,
) {
  const match = normalizeShaderSyntax(rawValue).match(/^vec3\((.+)\)$/iu);
  if (!match) {
    return null;
  }
  return parseShaderTintList(match[1] ?? '', env);
}

export function parseShaderSampleMixPattern(rawValue: string) {
  const normalized = normalizeShaderSyntax(rawValue);
  const match = normalized.match(/^mix\((.+)\)$/iu);
  if (!match) {
    return null;
  }
  const parts = splitShaderListValues(match[1] ?? '');
  if (parts.length !== 3) {
    return null;
  }
  return {
    left: (parts[0] ?? '').replace(/\s+/gu, '').toLowerCase(),
    right: (parts[1] ?? '').replace(/\s+/gu, '').toLowerCase(),
    amount: parts[2] ?? '',
  };
}

export function normalizeShaderSamplerName(
  value: string,
): MilkdropShaderTextureSampler | 'main' | null {
  return normalizeMilkdropShaderSamplerName(value);
}

export function normalizeShaderTextureBlendMode(
  value: string,
): MilkdropShaderTextureBlendMode | null {
  const normalized = value.trim().toLowerCase();
  return SHADER_TEXTURE_BLEND_MODES.has(normalized)
    ? (normalized as MilkdropShaderTextureBlendMode)
    : null;
}

export function parseShaderSamplerSource(
  rawValue: string,
): MilkdropShaderTextureSampler | 'main' | null {
  return normalizeShaderSamplerName(rawValue.replace(/[;,\s]+$/gu, ''));
}

export function parseShaderTextureBlendMode(
  rawValue: string,
): MilkdropShaderTextureBlendMode | null {
  return normalizeShaderTextureBlendMode(rawValue.replace(/[;,\s]+$/gu, ''));
}

export function isAuxShaderSamplerName(
  value: string,
): value is MilkdropShaderTextureSampler {
  return value !== 'main' && isMilkdropShaderSamplerName(value);
}

export function buildUnsupportedVolumeSamplerWarnings(
  controls: Pick<MilkdropShaderControls, 'textureLayer' | 'warpTexture'>,
) {
  const warnings: string[] = [];
  const appendWarning = (
    controlName: 'textureLayer' | 'warpTexture',
    label: string,
    source: MilkdropShaderTextureSampler,
  ) => {
    if (controls[controlName].sampleDimension !== '3d' || source === 'none') {
      return;
    }

    if (
      classifyTex3dSamplerEquivalence(
        controls[controlName].sampleDimension,
        source,
      ) === 'not-equivalent'
    ) {
      warnings.push(
        `${label} uses tex3D/texture3D with volume sampler "${source}", which has no true browser equivalent; the output will differ from native MilkDrop volume-texture rendering.`,
      );
      return;
    }

    if (source === 'video') {
      warnings.push(
        `${label} uses tex3D/texture3D with video sampler "${source}"; the browser path samples the current video frame through the bounded atlas fallback rather than a native video volume.`,
      );
      return;
    }

    if (!isMilkdropVolumeShaderSamplerName(source)) {
      warnings.push(
        `${label} uses tex3D/texture3D with aux sampler "${source}"; the browser path has no bundled volume asset for this sampler and will use the neutral fallback.`,
      );
    }
  };

  appendWarning(
    'textureLayer',
    'Texture layer shader control',
    controls.textureLayer.source,
  );
  appendWarning(
    'warpTexture',
    'Warp texture shader control',
    controls.warpTexture.source,
  );

  return warnings;
}

export function usesVolumeTextureControls(
  controls: Pick<MilkdropShaderControls, 'textureLayer' | 'warpTexture'>,
) {
  return (
    (controls.textureLayer.sampleDimension === '3d' &&
      controls.textureLayer.source !== 'none') ||
    (controls.warpTexture.sampleDimension === '3d' &&
      controls.warpTexture.source !== 'none')
  );
}

/**
 * Scalar shader-control aliases → the control/expression field they write,
 * plus the env keys they feed. Single source for both `isKnownShaderScalarKey`
 * and the scalar-alias application switch, so the vocabulary cannot drift.
 */
export const MILKDROP_SHADER_SCALAR_ALIASES: Record<
  string,
  { target: string; envKeys?: readonly string[]; mirrorY?: boolean }
> = {
  warp: { target: 'warpScale', envKeys: ['warp', 'warp_scale'] },
  warp_scale: { target: 'warpScale', envKeys: ['warp', 'warp_scale'] },
  dx: { target: 'offsetX', envKeys: ['dx', 'offset_x', 'translate_x'] },
  offset_x: { target: 'offsetX', envKeys: ['dx', 'offset_x', 'translate_x'] },
  translate_x: {
    target: 'offsetX',
    envKeys: ['dx', 'offset_x', 'translate_x'],
  },
  dy: { target: 'offsetY', envKeys: ['dy', 'offset_y', 'translate_y'] },
  offset_y: { target: 'offsetY', envKeys: ['dy', 'offset_y', 'translate_y'] },
  translate_y: {
    target: 'offsetY',
    envKeys: ['dy', 'offset_y', 'translate_y'],
  },
  rot: { target: 'rotation', envKeys: ['rot', 'rotation'] },
  rotation: { target: 'rotation', envKeys: ['rot', 'rotation'] },
  zoom: { target: 'zoom', envKeys: ['zoom', 'scale'] },
  scale: { target: 'zoom', envKeys: ['zoom', 'scale'] },
  saturation: { target: 'saturation', envKeys: ['saturation', 'sat'] },
  sat: { target: 'saturation', envKeys: ['saturation', 'sat'] },
  contrast: { target: 'contrast', envKeys: ['contrast'] },
  r: { target: 'colorScale.r', envKeys: ['r', 'red'] },
  red: { target: 'colorScale.r', envKeys: ['r', 'red'] },
  g: { target: 'colorScale.g', envKeys: ['g', 'green'] },
  green: { target: 'colorScale.g', envKeys: ['g', 'green'] },
  b: { target: 'colorScale.b', envKeys: ['b', 'blue'] },
  blue: { target: 'colorScale.b', envKeys: ['b', 'blue'] },
  hue: { target: 'hueShift', envKeys: ['hue', 'hue_shift'] },
  hue_shift: { target: 'hueShift', envKeys: ['hue', 'hue_shift'] },
  mix: { target: 'mixAlpha', envKeys: ['mix', 'feedback', 'feedback_alpha'] },
  feedback: {
    target: 'mixAlpha',
    envKeys: ['mix', 'feedback', 'feedback_alpha'],
  },
  feedback_alpha: {
    target: 'mixAlpha',
    envKeys: ['mix', 'feedback', 'feedback_alpha'],
  },
  brighten: { target: 'brightenBoost', envKeys: ['brighten'] },
  invert: { target: 'invertBoost', envKeys: ['invert'] },
  solarize: { target: 'solarizeBoost', envKeys: ['solarize'] },
  texture_amount: { target: 'textureLayer.amount' },
  texture_mix: { target: 'textureLayer.amount' },
  texture_scale: { target: 'textureLayer.scaleX', mirrorY: true },
  texture_scale_x: { target: 'textureLayer.scaleX' },
  texture_scale_y: { target: 'textureLayer.scaleY' },
  texture_offset_x: { target: 'textureLayer.offsetX' },
  texture_scroll_x: { target: 'textureLayer.offsetX' },
  texture_offset_y: { target: 'textureLayer.offsetY' },
  texture_scroll_y: { target: 'textureLayer.offsetY' },
  warp_texture_amount: { target: 'warpTexture.amount' },
  warp_texture_mix: { target: 'warpTexture.amount' },
  warp_texture_scale: { target: 'warpTexture.scaleX', mirrorY: true },
  warp_texture_scale_x: { target: 'warpTexture.scaleX' },
  warp_texture_scale_y: { target: 'warpTexture.scaleY' },
  warp_texture_offset_x: { target: 'warpTexture.offsetX' },
  warp_texture_scroll_x: { target: 'warpTexture.offsetX' },
  warp_texture_offset_y: { target: 'warpTexture.offsetY' },
  warp_texture_scroll_y: { target: 'warpTexture.offsetY' },
};

export function isKnownShaderScalarKey(key: string) {
  return key in MILKDROP_SHADER_SCALAR_ALIASES;
}

export function isIdentityTextureSampleExpression(rawValue: string) {
  const normalized = normalizeShaderSyntax(rawValue)
    .toLowerCase()
    .replace(/\s+/gu, '');
  return normalized === 'tex2d(sampler_main,uv).rgb';
}

export function isShaderLiteralNumber(
  node: MilkdropShaderExpressionNode,
  value: number,
) {
  return node.type === 'literal' && Math.abs(node.value - value) < 0.000_001;
}

export function isShaderSampleRgbExpression(
  node: MilkdropShaderExpressionNode,
): boolean {
  return (
    node.type === 'member' &&
    ['rgb', 'xyz'].includes(node.property.toLowerCase()) &&
    node.object.type === 'call' &&
    ['tex2d', 'tex3d'].includes(normalizeShaderCallName(node.object.name)) &&
    node.object.args.length >= 2
  );
}

function splitShaderSampleCoordinate(
  name: 'tex2d' | 'tex3d',
  coordinate: MilkdropShaderExpressionNode,
): {
  dimension: MilkdropShaderSampleDimension;
  uv: MilkdropShaderExpressionNode;
  z: MilkdropShaderExpressionNode | null;
} | null {
  if (name === 'tex2d') {
    return {
      dimension: '2d',
      uv: coordinate,
      z: null,
    };
  }

  if (
    coordinate.type === 'call' &&
    normalizeShaderCallName(coordinate.name) === 'vec3'
  ) {
    if (coordinate.args.length >= 3) {
      const [x, y, z] = coordinate.args;
      if (x && y && z) {
        return {
          dimension: '3d',
          uv: {
            type: 'call',
            name: 'vec2',
            args: [x, y],
          },
          z,
        };
      }
    }

    if (coordinate.args.length >= 2) {
      return {
        dimension: '3d',
        uv: coordinate.args[0] as MilkdropShaderExpressionNode,
        z: coordinate.args[1] as MilkdropShaderExpressionNode,
      };
    }
  }

  return null;
}

export function getShaderSampleInfo(
  node: MilkdropShaderExpressionNode,
): MilkdropExtractedShaderSampleMetadata | null {
  if (
    node.type !== 'member' ||
    !['rgb', 'xyz'].includes(node.property.toLowerCase()) ||
    node.object.type !== 'call' ||
    !['tex2d', 'tex3d'].includes(normalizeShaderCallName(node.object.name)) ||
    node.object.args.length < 2
  ) {
    return null;
  }
  const samplerArg = node.object.args[0];
  const coordinateArg = node.object.args[1];
  if (!samplerArg || !coordinateArg) {
    return null;
  }
  const callName = normalizeShaderCallName(node.object.name) as
    | 'tex2d'
    | 'tex3d';
  const coordinate = splitShaderSampleCoordinate(callName, coordinateArg);
  if (!coordinate) {
    return null;
  }
  const source =
    samplerArg.type === 'identifier'
      ? normalizeShaderSamplerName(samplerArg.name)
      : 'main';
  if (!source) {
    return null;
  }
  return {
    source,
    sampleDimension: coordinate.dimension,
    uv: coordinate.uv,
    volumeSliceZ: coordinate.z,
  };
}

export function isShaderMainSampleExpression(
  node: MilkdropShaderExpressionNode,
) {
  return getShaderSampleInfo(node)?.source === 'main';
}

function isShaderAuxSampleExpression(node: MilkdropShaderExpressionNode) {
  const source = getShaderSampleInfo(node)?.source;
  return Boolean(source && source !== 'main' && source !== 'none');
}

export function isUnsupportedVolumeSampleSource(
  source: string | null | undefined,
) {
  if (!source || source === 'main' || source === 'none') {
    return source !== 'none';
  }
  return !isMilkdropVolumeShaderSamplerName(source);
}

export function hasUnsupportedVolumeSample(
  root: MilkdropShaderExpressionNode | null,
): boolean {
  if (!root) {
    return false;
  }

  const stack: MilkdropShaderExpressionNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    switch (node.type) {
      case 'literal':
      case 'identifier':
        break;
      case 'unary':
        stack.push(node.operand);
        break;
      case 'binary':
        stack.push(node.left, node.right);
        break;
      case 'member':
        stack.push(node.object);
        break;
      case 'index':
        stack.push(node.object, node.index);
        break;
      case 'call': {
        const callName = normalizeShaderCallName(node.name);
        if (
          callName === 'samplenoisevolumelq' ||
          callName === 'samplenoisevolumehq'
        ) {
          // Native shader bodies rewrite texture(sampler_noisevol*, vec3) to
          // these helpers; they are supported volume sampling, never an
          // unsupported-volume construct.
          break;
        }
        if (callName === 'tex3d') {
          const samplerArg = node.args[0];
          const source =
            samplerArg?.type === 'identifier'
              ? normalizeShaderSamplerName(samplerArg.name)
              : 'main';
          if (!source || isUnsupportedVolumeSampleSource(source)) {
            return true;
          }
        }
        for (let i = node.args.length - 1; i >= 0; i--) {
          const arg = node.args[i];
          if (arg) stack.push(arg);
        }
        break;
      }
      default:
        break;
    }
  }

  return false;
}

export function extractScaledShaderSampleExpression(
  node: MilkdropShaderExpressionNode,
): {
  amountExpression: MilkdropExpressionNode | null;
  amountValue: number;
  sample: MilkdropExtractedShaderSampleMetadata;
} | null {
  const directSample = getShaderSampleInfo(node);
  if (
    directSample &&
    directSample.source !== 'main' &&
    directSample.source !== 'none'
  ) {
    return {
      amountExpression: createLiteralExpression(1),
      amountValue: 1,
      sample: directSample,
    };
  }

  if (
    node.type !== 'binary' ||
    node.operator !== '*' ||
    (!isShaderAuxSampleExpression(node.left) &&
      !isShaderAuxSampleExpression(node.right))
  ) {
    return null;
  }

  const sampleNode = isShaderAuxSampleExpression(node.left)
    ? node.left
    : node.right;
  const amountNode = sampleNode === node.left ? node.right : node.left;
  const sample = getShaderSampleInfo(sampleNode);
  if (!sample || sample.source === 'main' || sample.source === 'none') {
    return null;
  }

  const scalarExpression = toMilkdropExpression(amountNode);
  if (!scalarExpression) {
    return null;
  }

  return {
    amountExpression: scalarExpression,
    amountValue: evaluateMilkdropExpression(
      scalarExpression,
      DEFAULT_MILKDROP_STATE,
    ),
    sample,
  };
}

export type ShaderUvTransformAnalysis = {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  expressions: {
    scaleX: MilkdropExpressionNode | null;
    scaleY: MilkdropExpressionNode | null;
    offsetX: MilkdropExpressionNode | null;
    offsetY: MilkdropExpressionNode | null;
  };
};

function broadcastScalarVectorResult(node: MilkdropShaderExpressionNode): {
  values: [number, number];
  expressions: [MilkdropExpressionNode | null, MilkdropExpressionNode | null];
} | null {
  const scalar = evaluateShaderScalarResult(
    node,
    { uv: { kind: 'vec2', value: [0, 0] } },
    DEFAULT_MILKDROP_STATE,
    {},
  );
  if (!scalar) {
    return null;
  }
  return {
    values: [scalar.value, scalar.value],
    expressions: [scalar.expression, scalar.expression],
  };
}

function negateExpression(
  expression: MilkdropExpressionNode | null,
): MilkdropExpressionNode | null {
  if (!expression) {
    return null;
  }
  return { type: 'unary', operator: '-', operand: expression };
}

function combineScaleExpression(
  left: MilkdropExpressionNode | null,
  operator: '*' | '/',
  right: MilkdropExpressionNode | null,
): MilkdropExpressionNode | null {
  if (!right) {
    return left;
  }
  if (!left) {
    return operator === '/'
      ? {
          type: 'binary',
          operator: '/',
          left: createLiteralExpression(1),
          right,
        }
      : right;
  }
  return { type: 'binary', operator, left, right };
}

function combineOffsetExpression(
  left: MilkdropExpressionNode | null,
  operator: '+' | '-' | '*' | '/',
  right: MilkdropExpressionNode | null,
): MilkdropExpressionNode | null {
  if (!right) {
    return left;
  }
  if (!left) {
    // Zero offset scaled or divided stays zero; added/subtracted it is the term.
    return operator === '*' || operator === '/' ? null : right;
  }
  return { type: 'binary', operator, left, right };
}

export function analyzeShaderUvTransform(
  node: MilkdropShaderExpressionNode,
): ShaderUvTransformAnalysis | null {
  if (isShaderUvIdentifier(node)) {
    return {
      scaleX: 1,
      scaleY: 1,
      offsetX: 0,
      offsetY: 0,
      expressions: {
        scaleX: null,
        scaleY: null,
        offsetX: null,
        offsetY: null,
      },
    };
  }

  if (
    node.type === 'binary' &&
    (node.operator === '+' || node.operator === '-')
  ) {
    const base = analyzeShaderUvTransform(node.left);
    const offset =
      evaluateShaderVectorResult(
        node.right,
        2,
        { uv: { kind: 'vec2', value: [0, 0] } },
        DEFAULT_MILKDROP_STATE,
        {},
      ) ?? broadcastScalarVectorResult(node.right);
    if (!base || !offset) {
      return null;
    }
    const sign = node.operator === '-' ? -1 : 1;
    return {
      scaleX: base.scaleX,
      scaleY: base.scaleY,
      offsetX: base.offsetX + offset.values[0] * sign,
      offsetY: base.offsetY + offset.values[1] * sign,
      expressions: {
        scaleX: base.expressions.scaleX,
        scaleY: base.expressions.scaleY,
        offsetX: combineOffsetExpression(
          base.expressions.offsetX,
          '+',
          negateExpression(sign === -1 ? offset.expressions[0] : null) ??
            offset.expressions[0],
        ),
        offsetY: combineOffsetExpression(
          base.expressions.offsetY,
          '+',
          negateExpression(sign === -1 ? offset.expressions[1] : null) ??
            offset.expressions[1],
        ),
      },
    };
  }

  if (node.type === 'binary' && node.operator === '*') {
    const leftBase = analyzeShaderUvTransform(node.left);
    const rightBase = leftBase ? null : analyzeShaderUvTransform(node.right);
    const base = leftBase ?? rightBase;
    const scaleSide = leftBase ? node.right : rightBase ? node.left : null;
    if (!base || !scaleSide) {
      return null;
    }

    const vector = evaluateShaderVectorResult(
      scaleSide,
      2,
      { uv: { kind: 'vec2', value: [0, 0] } },
      DEFAULT_MILKDROP_STATE,
      {},
    );
    if (vector) {
      return {
        scaleX: base.scaleX * vector.values[0],
        scaleY: base.scaleY * vector.values[1],
        offsetX: base.offsetX * vector.values[0],
        offsetY: base.offsetY * vector.values[1],
        expressions: {
          scaleX: combineScaleExpression(
            base.expressions.scaleX,
            '*',
            vector.expressions[0],
          ),
          scaleY: combineScaleExpression(
            base.expressions.scaleY,
            '*',
            vector.expressions[1],
          ),
          offsetX: combineOffsetExpression(
            base.expressions.offsetX,
            '*',
            vector.expressions[0],
          ),
          offsetY: combineOffsetExpression(
            base.expressions.offsetY,
            '*',
            vector.expressions[1],
          ),
        },
      };
    }

    const scalar = evaluateShaderScalarResult(
      scaleSide,
      { uv: { kind: 'vec2', value: [0, 0] } },
      DEFAULT_MILKDROP_STATE,
      {},
    );
    if (!scalar) {
      return null;
    }
    return {
      scaleX: base.scaleX * scalar.value,
      scaleY: base.scaleY * scalar.value,
      offsetX: base.offsetX * scalar.value,
      offsetY: base.offsetY * scalar.value,
      expressions: {
        scaleX: combineScaleExpression(
          base.expressions.scaleX,
          '*',
          scalar.expression,
        ),
        scaleY: combineScaleExpression(
          base.expressions.scaleY,
          '*',
          scalar.expression,
        ),
        offsetX: combineOffsetExpression(
          base.expressions.offsetX,
          '*',
          scalar.expression,
        ),
        offsetY: combineOffsetExpression(
          base.expressions.offsetY,
          '*',
          scalar.expression,
        ),
      },
    };
  }

  if (node.type === 'binary' && node.operator === '/') {
    const leftBase = analyzeShaderUvTransform(node.left);
    const rightBase = leftBase ? null : analyzeShaderUvTransform(node.right);
    const base = leftBase ?? rightBase;
    const divisorSide = leftBase ? node.right : rightBase ? node.left : null;
    if (!base || !divisorSide) {
      return null;
    }

    const vector = evaluateShaderVectorResult(
      divisorSide,
      2,
      { uv: { kind: 'vec2', value: [0, 0] } },
      DEFAULT_MILKDROP_STATE,
      {},
    );
    if (vector) {
      if (vector.values[0] === 0 || vector.values[1] === 0) {
        return null;
      }
      return {
        scaleX: base.scaleX / vector.values[0],
        scaleY: base.scaleY / vector.values[1],
        offsetX: base.offsetX / vector.values[0],
        offsetY: base.offsetY / vector.values[1],
        expressions: {
          scaleX: combineScaleExpression(
            base.expressions.scaleX,
            '/',
            vector.expressions[0],
          ),
          scaleY: combineScaleExpression(
            base.expressions.scaleY,
            '/',
            vector.expressions[1],
          ),
          offsetX: combineOffsetExpression(
            base.expressions.offsetX,
            '/',
            vector.expressions[0],
          ),
          offsetY: combineOffsetExpression(
            base.expressions.offsetY,
            '/',
            vector.expressions[1],
          ),
        },
      };
    }

    const scalar = evaluateShaderScalarResult(
      divisorSide,
      { uv: { kind: 'vec2', value: [0, 0] } },
      DEFAULT_MILKDROP_STATE,
      {},
    );
    if (!scalar || scalar.value === 0) {
      return null;
    }
    return {
      scaleX: base.scaleX / scalar.value,
      scaleY: base.scaleY / scalar.value,
      offsetX: base.offsetX / scalar.value,
      offsetY: base.offsetY / scalar.value,
      expressions: {
        scaleX: combineScaleExpression(
          base.expressions.scaleX,
          '/',
          scalar.expression,
        ),
        scaleY: combineScaleExpression(
          base.expressions.scaleY,
          '/',
          scalar.expression,
        ),
        offsetX: combineOffsetExpression(
          base.expressions.offsetX,
          '/',
          scalar.expression,
        ),
        offsetY: combineOffsetExpression(
          base.expressions.offsetY,
          '/',
          scalar.expression,
        ),
      },
    };
  }

  if (
    node.type === 'binary' &&
    node.operator === '+' &&
    node.left.type === 'binary' &&
    node.left.operator === '*'
  ) {
    const scaled = analyzeShaderUvTransform(node.left);
    const offset = evaluateShaderVectorResult(
      node.right,
      2,
      { uv: { kind: 'vec2', value: [0, 0] } },
      DEFAULT_MILKDROP_STATE,
      {},
    );
    if (!scaled || !offset) {
      return null;
    }
    return {
      scaleX: scaled.scaleX,
      scaleY: scaled.scaleY,
      offsetX: offset.values[0],
      offsetY: offset.values[1],
      expressions: {
        scaleX: scaled.expressions.scaleX,
        scaleY: scaled.expressions.scaleY,
        offsetX: offset.expressions[0] ?? null,
        offsetY: offset.expressions[1] ?? null,
      },
    };
  }

  return null;
}

function invertUvScaleExpression(expression: MilkdropExpressionNode | null) {
  if (!expression) {
    return null;
  }
  return {
    type: 'binary',
    operator: '/',
    left: createLiteralExpression(1),
    right: expression,
  } satisfies MilkdropExpressionNode;
}

function buildCenteredUvOffsetExpression(
  scaleExpression: MilkdropExpressionNode | null,
  offsetExpression: MilkdropExpressionNode | null,
) {
  if (!scaleExpression && !offsetExpression) {
    return null;
  }
  const centeredScaleOffset = {
    type: 'binary',
    operator: '*',
    left: createLiteralExpression(0.5),
    right: {
      type: 'binary',
      operator: '-',
      left: scaleExpression ?? createLiteralExpression(1),
      right: createLiteralExpression(1),
    },
  } satisfies MilkdropExpressionNode;
  if (!offsetExpression) {
    return centeredScaleOffset;
  }
  return {
    type: 'binary',
    operator: '+',
    left: offsetExpression,
    right: centeredScaleOffset,
  } satisfies MilkdropExpressionNode;
}

export function applyMainUvTransformControls({
  transform,
  controls,
  expressions,
  shaderEnv,
}: {
  transform: ShaderUvTransformAnalysis;
  controls: MilkdropShaderControls;
  expressions: MilkdropShaderControlExpressions;
  shaderEnv: Record<string, number>;
}) {
  if (
    Math.abs(transform.scaleX - transform.scaleY) > 0.000001 ||
    transform.scaleX === 0
  ) {
    return false;
  }

  const zoom = 1 / transform.scaleX;
  const offsetX = transform.offsetX + transform.scaleX * 0.5 - 0.5;
  const offsetY = transform.offsetY + transform.scaleY * 0.5 - 0.5;
  controls.zoom = zoom;
  controls.offsetX = offsetX;
  controls.offsetY = offsetY;
  expressions.zoom = invertUvScaleExpression(transform.expressions.scaleX);
  expressions.offsetX = buildCenteredUvOffsetExpression(
    transform.expressions.scaleX,
    transform.expressions.offsetX,
  );
  expressions.offsetY = buildCenteredUvOffsetExpression(
    transform.expressions.scaleY,
    transform.expressions.offsetY,
  );
  shaderEnv.zoom = zoom;
  shaderEnv.scale = zoom;
  shaderEnv.offset_x = offsetX;
  shaderEnv.offset_y = offsetY;
  shaderEnv.dx = offsetX;
  shaderEnv.dy = offsetY;
  return true;
}

function analyzeShaderVolumeSlice(node: MilkdropShaderExpressionNode | null): {
  value: number | null;
  expression: MilkdropExpressionNode | null;
} {
  if (!node) {
    return {
      value: null,
      expression: null,
    };
  }

  const scalar = evaluateShaderScalarResult(
    node,
    { uv: { kind: 'vec2', value: [0, 0] } },
    DEFAULT_MILKDROP_STATE,
    {},
  );
  return {
    value: scalar?.value ?? null,
    expression: scalar?.expression ?? null,
  };
}

function analyzeShaderSampleCoordinate(
  sample: MilkdropExtractedShaderSampleMetadata,
) {
  return {
    uv: analyzeShaderUvTransform(sample.uv),
    volumeSlice: analyzeShaderVolumeSlice(sample.volumeSliceZ),
  };
}

export function applyTextureLayerSample(
  controls: MilkdropShaderControls,
  expressions: MilkdropShaderControlExpressions,
  sample: MilkdropExtractedShaderSampleMetadata,
  options: { inverted?: boolean } = {},
) {
  const coordinate = analyzeShaderSampleCoordinate(sample);
  controls.textureLayer.source = sample.source as MilkdropShaderTextureSampler;
  controls.textureLayer.sampleDimension = sample.sampleDimension;
  controls.textureLayer.inverted = options.inverted ?? false;
  controls.textureLayer.volumeSliceZ = coordinate.volumeSlice.value;
  expressions.textureLayer.sampleDimension = sample.sampleDimension;
  expressions.textureLayer.volumeSliceZ = coordinate.volumeSlice.expression;
  if (coordinate.uv) {
    controls.textureLayer.scaleX = coordinate.uv.scaleX;
    controls.textureLayer.scaleY = coordinate.uv.scaleY;
    controls.textureLayer.offsetX = coordinate.uv.offsetX;
    controls.textureLayer.offsetY = coordinate.uv.offsetY;
    expressions.textureLayer.scaleX = coordinate.uv.expressions.scaleX;
    expressions.textureLayer.scaleY = coordinate.uv.expressions.scaleY;
    expressions.textureLayer.offsetX = coordinate.uv.expressions.offsetX;
    expressions.textureLayer.offsetY = coordinate.uv.expressions.offsetY;
  }
}

export function isShaderUvIdentifier(node: MilkdropShaderExpressionNode) {
  return node.type === 'identifier' && node.name.toLowerCase() === 'uv';
}

export function extractShaderInvertedSampleExpression(
  node: MilkdropShaderExpressionNode,
): MilkdropExtractedShaderSampleMetadata | 'main' | null {
  if (
    node.type !== 'binary' ||
    node.operator !== '-' ||
    !isShaderLiteralNumber(node.left, 1)
  ) {
    return null;
  }

  const sample = getShaderSampleInfo(node.right);
  if (!sample) {
    return null;
  }

  return sample.source === 'main' ? 'main' : sample;
}

export function isShaderSolarizeSampleExpression(
  node: MilkdropShaderExpressionNode,
): boolean {
  if (
    node.type !== 'binary' ||
    node.operator !== '*' ||
    !isShaderLiteralNumber(node.right, 1.5)
  ) {
    return false;
  }
  const absCall = node.left;
  if (
    absCall.type !== 'call' ||
    absCall.name.toLowerCase() !== 'abs' ||
    absCall.args.length < 1
  ) {
    return false;
  }
  const arg = absCall.args[0];
  if (arg?.type !== 'binary' || arg.operator !== '-') {
    return false;
  }
  const right = arg.right;
  const centeredSample =
    isShaderMainSampleExpression(arg.left) &&
    (isShaderLiteralNumber(right, 0.5) ||
      (right?.type === 'call' &&
        normalizeShaderCallName(right.name) === 'vec3' &&
        right.args.length >= 1 &&
        right.args.every((entry) => isShaderLiteralNumber(entry, 0.5))));
  return centeredSample;
}

export function buildTintBlendExpression(
  tintExpression: MilkdropExpressionNode | null,
  amountExpression: MilkdropExpressionNode | null,
) {
  if (!tintExpression || !amountExpression) {
    return tintExpression;
  }
  return {
    type: 'binary',
    operator: '+',
    left: createLiteralExpression(1),
    right: {
      type: 'binary',
      operator: '*',
      left: {
        type: 'binary',
        operator: '-',
        left: tintExpression,
        right: createLiteralExpression(1),
      },
      right: amountExpression,
    },
  } satisfies MilkdropExpressionNode;
}
