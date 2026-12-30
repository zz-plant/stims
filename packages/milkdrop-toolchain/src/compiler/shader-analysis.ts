/**
 * Recognises what a preset's shader source is trying to do, so it can be re-expressed.
 *
 * Preset shaders cannot be handed to the GPU as written: they are
 * HLSL-flavored, target a fixed-function pipeline that no longer exists, and
 * must run on two backends whose shading languages differ. This module reads
 * the parsed shader AST and extracts a structured description — samplers, UV
 * transforms, tint and blend modes, the scalar controls a preset animates —
 * that `shader-analysis-glsl.ts` and the WebGPU TSL path can each realise in
 * their own language.
 *
 * That is why so much of this file is pattern recognition with names like
 * `isShaderSolarizeSampleExpression`. Each predicate exists because real
 * presets write that exact shape and the original renderer produced a
 * particular result. There is no specification to consult; the corpus is the
 * specification.
 *
 * Consequences worth knowing before editing:
 * - Unrecognised constructs degrade, they do not throw. A preset that renders
 *   imperfectly beats one that refuses to load.
 * - A "simplification" that collapses two predicates usually breaks a preset
 *   nobody in the review has heard of. Run `bun run lab:glsl-corpus-scan` and
 *   `bun run parity:suite`; the corpus is the only witness that matters.
 */
import {
  evaluateMilkdropShaderExpression,
  parseMilkdropShaderStatement,
} from '../shader-ast.ts';
import type {
  MilkdropExpressionNode,
  MilkdropShaderControlExpressions,
  MilkdropShaderControls,
  MilkdropShaderExpressionNode,
  MilkdropShaderStatement,
} from '../types.ts';
import { DEFAULT_MILKDROP_STATE } from './default-state.ts';
import {
  isUnsupportedParsedShaderStatement,
  shouldEmitDirectProgramStatement,
  shouldPreferDirectProgramExecution,
  shouldRetainDirectProgramContextStatement,
} from './shader-analysis-direct-program.ts';
import { mergeShaderControlAnalysis } from './shader-analysis-evaluation.ts';
import {
  analyzeShaderUvTransform,
  applyMainUvTransformControls,
  applyShaderControlValue,
  applyShaderExpressionOperator,
  applyTextureLayerSample,
  buildMilkdropSignalNameReplacements,
  buildTintBlendExpression,
  createDefaultShaderControlExpressions,
  createDefaultShaderControls,
  createLiteralExpression,
  evaluateShaderScalarResult,
  evaluateShaderVectorResult,
  extractScaledShaderSampleExpression,
  extractShaderInvertedSampleExpression,
  getShaderSampleInfo,
  hasUnsupportedVolumeSample,
  isAuxShaderSamplerName,
  isIdentityTextureSampleExpression,
  isKnownShaderScalarKey,
  isShaderMainSampleExpression,
  isShaderSampleRgbExpression,
  isShaderScalarValue,
  isShaderSolarizeSampleExpression,
  isShaderUvIdentifier,
  MILKDROP_RAND_FRAME_GLSL,
  MILKDROP_TEXSIZE_MAIN_GLSL,
  MILKDROP_TEXSIZE_NOISE_GLSL,
  MILKDROP_TEXSIZE_NOISEVOL_GLSL,
  MILKDROP_TEXSIZE_SUBSTITUTE_GLSL,
  normalizeShaderSamplerName,
  normalizeShaderSyntax,
  normalizeShaderTextureBlendMode,
  parseShaderSampleMixPattern,
  parseShaderSamplerSource,
  parseShaderScalar,
  parseShaderTextureBlendMode,
  parseShaderTintList,
  parseShaderVec2Constructor,
  parseShaderVec2List,
  parseShaderVec3Constructor,
  resolveShaderExpressionIdentifiers,
  type ShaderExpressionEnv,
  type ShaderRuntimeEnv,
} from './shader-analysis-helpers.ts';
import {
  desugarShaderBranches,
  isShaderBranchDesugarEnabled,
} from './shader-branch-desugar.ts';
import {
  applyShaderHeuristicControlStatement,
  applyShaderScalarAliasControl,
} from './shader-control-application.ts';
import { inlineShaderHelpers } from './shader-helper-inline.ts';

export { buildShaderProgramPayload } from './shader-analysis-direct-program.ts';
export {
  evaluateMilkdropShaderControlExpressions,
  mergeShaderControlAnalysis,
} from './shader-analysis-evaluation.ts';
export { buildUnsupportedVolumeSamplerWarnings } from './shader-analysis-helpers.ts';

/**
 * MilkDrop 2's preamble helpers, expanded in raw hlsl2glsl bodies the way
 * the statement emitter expands them (shader-analysis-glsl.ts): GetPixel
 * and GetBlur0 read sampler_main, GetBlurN a blur level through its
 * scale/bias. The raw path left the calls as-is, and GLSL has no such
 * functions — 10 cream-of-the-crop presets failed to compile on it.
 */
const RAW_PREAMBLE_SAMPLES: ReadonlyArray<[RegExp, (coord: string) => string]> =
  [
    [
      /\b(?:GetPixel|GetBlur0)\s*\(/gu,
      (coord) => `texture2D(currentTex, sampleUv(${coord}, textureWrap)).xyz`,
    ],
    ...([1, 2, 3] as const).map(
      (level): [RegExp, (coord: string) => string] => [
        new RegExp(`\\bGetBlur${level}\\s*\\(`, 'gu'),
        (coord) =>
          `(texture2D(blur${level}Tex, sampleUv(${coord}, textureWrap)).xyz * scale${level} + bias${level})`,
      ],
    ),
  ];

function expandRawPreambleSamples(text: string): string {
  let out = text;
  for (const [pattern, expand] of RAW_PREAMBLE_SAMPLES) {
    let match = pattern.exec(out);
    while (match) {
      const argStart = match.index + match[0].length;
      let depth = 1;
      let index = argStart;
      for (; index < out.length && depth > 0; index += 1) {
        if (out[index] === '(') depth += 1;
        else if (out[index] === ')') depth -= 1;
      }
      if (depth !== 0) break;
      const coord = out.slice(argStart, index - 1);
      out = out.slice(0, match.index) + expand(coord) + out.slice(index);
      pattern.lastIndex = match.index;
      match = pattern.exec(out);
    }
    pattern.lastIndex = 0;
  }
  return out;
}

export function normalizeHlslToGlsl(shaderText: string): string {
  const result = expandRawPreambleSamples(shaderText)
    // Volume-noise samples take a vec3 coordinate; route them to the
    // sampleNoiseVolume helpers instead of texture2D, which has no vec3
    // overload. Must run before the generic
    // texture( → texture2D( rewrite below.
    .replace(
      /\b(?:texture3D|texture|tex3D)\s*\(\s*sampler_(?:fw_|pw_)?noisevol(_lq|_mq|_hq)?\s*,/giu,
      (_match, quality?: string) =>
        /^_[mh]q$/iu.test(quality ?? '')
          ? 'sampleNoiseVolumeHq('
          : 'sampleNoiseVolumeLq(',
    )
    .replace(/\btexture\s*\(/giu, 'texture2D(')
    .replace(/\btex2D\s*\(/giu, 'texture2D(')
    .replace(/\brsqrt\s*\(/giu, 'inversesqrt(')
    .replace(/\buint\s*\(([^)]+)\)/giu, 'int($1)')
    .replace(/\b(\d+)u\b/giu, '$1')
    .replace(/\bfloat([234])x\1\b/giu, 'mat$1')
    .replace(/\bfloat2\b/giu, 'vec2')
    .replace(/\bfloat3\b/giu, 'vec3')
    .replace(/\bfloat4\b/giu, 'vec4')
    .replace(/\bsampler_main\b/giu, 'currentTex')
    .replace(/\bsampler_fw_main\b/giu, 'currentTex')
    .replace(/\bsampler_pc_main\b/giu, 'previousTex')
    .replace(/\bsampler_pw_main\b/giu, 'previousTex')
    .replace(/\bsampler_fc_main\b/giu, 'warpTex')
    .replace(/\bsampler_blur1\b/giu, 'blur1Tex')
    .replace(/\bsampler_blur2\b/giu, 'blur2Tex')
    .replace(/\bsampler_blur3\b/giu, 'blur3Tex')
    .replace(/\bsampler_(?:fw_)?noise(?:_lq(?:_lite)?)?\b/giu, 'milkNoiseLqTex')
    .replace(/\bsampler_pw_noise(?:_lq)?\b/giu, 'milkNoisePointLqTex')
    .replace(/\bsampler_(?:fw_|pw_)?noise_mq\b/giu, 'milkNoiseMqTex')
    .replace(/\bsampler_(?:fw_|pw_)?noise_hq\b/giu, 'milkNoiseHqTex')
    .replace(
      /\bsampler_(?:fw_|pw_)?noisevol(?:_lq|_mq|_hq)?\b/giu,
      'simplexTex',
    )
    .replace(
      /\btexsize_(?:fw_|pw_)?noise(?:_lq|_mq|_hq)?\b/giu,
      MILKDROP_TEXSIZE_NOISE_GLSL,
    )
    .replace(
      /\btexsize_(?:fw_|pw_)?noisevol(?:_lq|_mq|_hq)?\b/giu,
      MILKDROP_TEXSIZE_NOISEVOL_GLSL,
    )
    .replace(
      /\btexsize_main\b|\btexsize_fw_main\b|\btexsize_pw_main\b|\btexsize_pc_main\b|\btexsize_fc_main\b|\btexsize_blur1\b|\btexsize_blur2\b|\btexsize_blur3\b/giu,
      MILKDROP_TEXSIZE_MAIN_GLSL,
    )
    // Custom-texture sizes (texsize_mcode1, texsize_cells, …) have no
    // uniform behind them — MilkDrop injects them at runtime, this pipeline
    // does not — so any identifier left after the specific rewrites above
    // would reach the GLSL undeclared and fail to compile. Every bundled
    // substitute texture is 640x640 (xy = size, zw = 1/size).
    .replace(/\btexsize_[A-Za-z0-9_]+\b/giu, MILKDROP_TEXSIZE_SUBSTITUTE_GLSL)
    .replace(/\btexsize\b/giu, MILKDROP_TEXSIZE_MAIN_GLSL)
    .replace(/\buv_orig\b/giu, 'vUv')
    .replace(/\bhue_shader\b/giu, 'vec3(hueShaderColor(vUv))')
    .replace(/\bhue_secondary\b/giu, 'vec3(tint)')
    .replace(/\bhue_tertiary\b/giu, 'vec3(colorScale)')
    .replace(/\brand_frame\b/giu, MILKDROP_RAND_FRAME_GLSL);
  // Signal aliases are rewritten through the shared table
  // (MILKDROP_SIGNAL_NAME_ALIASES) so this chain and the composite emitter
  // cannot drift. `\b` word boundaries keep `bass` from matching inside
  // `bass_att`; longest-first ordering keeps the more specific alias winning.
  return rewriteRawHlslStatements(buildMilkdropSignalNameReplacements(result));
}

/**
 * Statement-level HLSL→GLSL fixes the token rewrites above cannot express,
 * applied per `;`-delimited statement of a raw body:
 *
 * - Integer literals become float literals. HLSL converts `1/z` and
 *   `rs0.x * 1` implicitly; GLSL ES has no int→float conversion and rejects
 *   both. Statements that plausibly need ints — array indexing, loops, int
 *   or bool declarations, preprocessor lines — are left alone.
 * - `float x = <vector expr>` truncates to the first component in HLSL
 *   (`float corr = texsize.xy * texsize_noise_lq.zw;`), so the initialiser
 *   goes through milkdropScalar, which is the identity on a float.
 * - `output` is reserved in GLSL; preset locals by that name are renamed.
 */
/**
 * HLSL `mul(x, y)` → GLSL `milkdropMul(y, x)`. An HLSL float2x2(a,b,c,d)
 * fills rows where GLSL's mat2(a,b,c,d) fills columns, so the GLSL matrix
 * is the transpose — and with that, mul(v, M), mul(M, v) and mul(A, B) all
 * become the operands swapped. milkdropMul (the preamble's arithmetic set)
 * covers every width pairing.
 */
function rewriteRawMul(text: string): string {
  let out = text;
  const pattern = /\bmul\s*\(/gu;
  let match = pattern.exec(out);
  while (match) {
    const argStart = match.index + match[0].length;
    let depth = 1;
    let comma = -1;
    let index = argStart;
    for (; index < out.length && depth > 0; index += 1) {
      const char = out[index];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      else if (char === ',' && depth === 1 && comma === -1) comma = index;
    }
    if (depth !== 0 || comma === -1) break;
    const left = out.slice(argStart, comma).trim();
    const right = out.slice(comma + 1, index - 1).trim();
    out = `${out.slice(0, match.index)}milkdropMul(${right}, ${left})${out.slice(index)}`;
    pattern.lastIndex = match.index + 'milkdropMul('.length;
    match = pattern.exec(out);
  }
  return out;
}

/**
 * HLSL intrinsics GLSL ES lacks or types differently. `frac`, `atan2` and
 * `lerp` are renames (milkdropLerp is the preamble's overload set, which also
 * covers HLSL's scalar→vector promotion); `dot` goes through milkdropDot,
 * which truncates mismatched widths as HLSL does; `saturate(x)` becomes
 * `clamp(x, 0.0, 1.0)`. Left as written, each failed the whole program with
 * "no matching overloaded function" (65 corpus stages for saturate/frac/lerp
 * alone). Case-sensitive, as HLSL is.
 */
function rewriteRawIntrinsics(text: string): string {
  let out = text
    .replace(/\bfrac\s*\(/gu, 'fract(')
    .replace(/\batan2\s*\(/gu, 'atan(')
    .replace(/(?<![\w.])dot\s*\(/gu, 'milkdropDot(')
    .replace(/(?<![\w.])pow\s*\(/gu, 'milkdropPow(')
    .replace(/\blerp\s*\(/gu, 'milkdropLerp(');
  const pattern = /\bsaturate\s*\(/gu;
  let match = pattern.exec(out);
  while (match) {
    const argStart = match.index + match[0].length;
    let depth = 1;
    let index = argStart;
    for (; index < out.length && depth > 0; index += 1) {
      if (out[index] === '(') depth += 1;
      else if (out[index] === ')') depth -= 1;
    }
    if (depth !== 0) break;
    const arg = out.slice(argStart, index - 1);
    out = `${out.slice(0, match.index)}clamp(${arg}, 0.0, 1.0)${out.slice(index)}`;
    pattern.lastIndex = match.index;
    match = pattern.exec(out);
  }
  return out;
}

/**
 * The declared type of every `float`/`vecN`/`matN` name in `text`, from typed
 * declarations (`vec3 color, mus;`, `float z = …`, function parameters).
 * A name declared with two different types in different scopes is left out:
 * which one an assignment means is not this scan's to decide. Seeded with the
 * stage templates' own `ret` (vec3) and `uv` (vec2).
 */
function collectDeclaredValueTypes(text: string): Map<string, string> {
  const types = new Map<string, string>([
    ['ret', 'vec3'],
    ['uv', 'vec2'],
  ]);
  const conflicts = new Set<string>();
  const pattern = /\b(float|vec[234]|mat[234]|bool)\s+(?=[A-Za-z_])/gu;
  let match = pattern.exec(text);
  while (match) {
    const type = match[1] ?? '';
    // The declarator list runs to the `;`, `)` or `{` that closes it at
    // depth 0; split it on depth-0 commas.
    let depth = 0;
    let index = match.index + match[0].length;
    let start = index;
    const declarators: string[] = [];
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (char === '(' || char === '[') depth += 1;
      else if ((char === ')' || char === ']') && depth > 0) depth -= 1;
      else if (depth === 0 && (char === ';' || char === ')' || char === '{'))
        break;
      else if (depth === 0 && char === ',') {
        declarators.push(text.slice(start, index));
        start = index + 1;
      }
    }
    declarators.push(text.slice(start, index));
    for (const declarator of declarators) {
      // Arrays (`vec2 ofs[2]`) and a following type keyword (the next
      // parameter of a function) are not plain value declarations.
      const name = declarator.match(/^\s*([A-Za-z_]\w*)\s*(?:=|$)/u)?.[1];
      if (!name || /^(?:float|vec[234]|int|bool|mat[234])$/u.test(name)) {
        continue;
      }
      const previous = types.get(name);
      if (previous !== undefined && previous !== type) conflicts.add(name);
      types.set(name, type);
    }
    match = pattern.exec(text);
  }
  for (const name of conflicts) types.delete(name);
  return types;
}

const SWIZZLE_PATTERN = /^\.([xyzw]{1,4}|[rgba]{1,4})$/u;

/**
 * HLSL broadcasts a scalar assigned to a vector and truncates a wider vector
 * to the target's width (`float3 mus; mus = .2/(…)`, `noise = lum(…)`, `rs =
 * clamp(tan(z) * uvn, …)` with `vec3 z`); GLSL rejects both, and one such
 * line fails the whole program. Wrapping the right-hand side in the target's
 * type restores HLSL's meaning: `vecN(x)` splats a scalar, copies a match and
 * truncates a wider vector, and milkdropScalar takes a vector's first
 * component. A too-narrow vector is an error in HLSL as well and stays one.
 * A right-hand side that involves a matrix is left alone: `v *= M` is valid
 * GLSL as written, and `vecN(M)` is not.
 */
function wrapTypedAssignment(
  statement: string,
  declaredTypes: ReadonlyMap<string, string>,
): string | null {
  const match = statement.match(
    /^(\s*)([A-Za-z_]\w*)((?:\.[A-Za-z]+)?)(\s*)(=|\+=|-=|\*=|\/=)(?!=)(\s*)([\s\S]+?)(\s*)$/u,
  );
  if (!match) return null;
  const [, lead, name, member, gap, operator, gap2, rhs, trail] = match;
  const declared = declaredTypes.get(name ?? '');
  if (!declared || declared.startsWith('mat') || declared === 'bool') {
    return null;
  }
  if (/\bmat[234]\s*\(/u.test(rhs ?? '')) return null;
  // An indexed matrix (`ofs[0]`) is a column vector; only a whole one counts.
  for (const identifier of (rhs ?? '').matchAll(
    /\b([A-Za-z_]\w*)\b(?!\s*\[)/gu,
  )) {
    if (declaredTypes.get(identifier[1] ?? '')?.startsWith('mat')) return null;
  }
  let width: number;
  if (member) {
    const swizzle = SWIZZLE_PATTERN.exec(member);
    if (!swizzle) return null;
    width = swizzle[1]?.length ?? 0;
  } else {
    width = declared === 'float' ? 1 : Number(declared.slice(3));
  }
  const wrapped =
    width === 1 ? `milkdropScalar(${rhs})` : `vec${width}(${rhs})`;
  return `${lead}${name}${member}${gap}${operator}${gap2}${wrapped}${trail}`;
}

/**
 * Splits `a = <init>, b, c = …` at the first depth-0 comma: only the first
 * initialiser belongs to the wrapped declarator, the rest are further
 * declarators of the same list.
 */
function splitFirstInitializer(text: string): [string, string] {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      return [text.slice(0, index).trimEnd(), text.slice(index)];
    }
  }
  return [text, ''];
}

function rewriteRawHlslStatements(text: string): string {
  text = rewriteRawMul(text);
  // Names the body declares as int keep their integer literals: `n = 0`
  // and `n < 6` on an `int n` are valid GLSL as written and invalid with
  // float literals.
  const intNames = new Set<string>();
  for (const match of text.matchAll(
    /\bint\s+([A-Za-z_]\w*(?:\s*(?:=[^,;]*)?,\s*[A-Za-z_]\w*)*)/gu,
  )) {
    for (const name of (match[1] ?? '').split(',')) {
      const bare = name.split('=')[0]?.trim();
      if (bare) intNames.add(bare);
    }
  }
  // hlsl2glsl drops some `int` declarations (loop counters); the scratch
  // hoister in feedback-manager-shared.ts then declares a name int when
  // every bare assignment to it is an integer literal. Same rule here, so
  // the rewrite does not erase that signal.
  const literalOnly = new Map<string, boolean>();
  for (const match of text.matchAll(
    /(?:^|[;{}])\s*([A-Za-z_]\w*)\s*=(?!=)\s*([^;{}]+)/gu,
  )) {
    const name = match[1] ?? '';
    const isIntLiteral = /^-?\d+\s*$|^int\s*\(/u.test(match[2] ?? '');
    literalOnly.set(name, (literalOnly.get(name) ?? true) && isIntLiteral);
  }
  for (const [name, onlyInts] of literalOnly) {
    if (onlyInts && !/^q(?:[1-9]|[12]\d|3[0-2])$/u.test(name)) {
      intNames.add(name);
    }
  }
  const intNamesPattern =
    intNames.size > 0
      ? new RegExp(`\\b(?:${[...intNames].join('|')})\\b`, 'u')
      : null;
  const touchesInt = (segment: string) =>
    intNamesPattern !== null && intNamesPattern.test(segment);
  return text
    .split(/(;)/u)
    .map((segment) => {
      if (segment === ';') return segment;
      const braceIndex = Math.max(
        segment.lastIndexOf('{'),
        segment.lastIndexOf('}'),
      );
      const out = segment.replace(/\boutput\b/gu, 'milkdropOutput');
      const head = out.slice(0, braceIndex + 1);
      let statement = out.slice(braceIndex + 1);
      if (
        !/\bint\b|\bbool\b|\bfor\s*\(|\bwhile\b|\[|#/u.test(statement) &&
        !touchesInt(statement)
      ) {
        statement = statement.replace(
          /(?<![\w.])(?<![eE][-+])(\d+)(?![\w.])/gu,
          '$1.0',
        );
      }
      const scalarDecl = statement.match(
        /^(\s*(?:const\s+)?float\s+[A-Za-z_]\w*\s*=\s*)([\s\S]+?)(\s*)$/u,
      );
      if (scalarDecl) {
        const [init, rest] = splitFirstInitializer(scalarDecl[2] ?? '');
        return `${head}${scalarDecl[1]}milkdropScalar(${init})${rest}${scalarDecl[3]}`;
      }
      // `float3 noise = tex2D(…) + 1` narrows a float4 in HLSL. GLSL allows
      // constructing a vector from a wider one (and splatting a scalar), so
      // wrapping the initialiser in the declared type restores that.
      const vectorDecl = statement.match(
        /^(\s*(?:const\s+)?(vec[234])\s+[A-Za-z_]\w*\s*=\s*)([\s\S]+?)(\s*)$/u,
      );
      if (!vectorDecl) return `${head}${statement}`;
      const [init, rest] = splitFirstInitializer(vectorDecl[3] ?? '');
      return `${head}${vectorDecl[1]}${vectorDecl[2]}(${init})${rest}${vectorDecl[4]}`;
    })
    .join('');
}

const RELATIONAL_OP_HELPERS: Readonly<Record<string, string>> = {
  '>=': 'milkdropGe',
  '<=': 'milkdropLe',
  '>': 'milkdropGt',
  '<': 'milkdropLt',
};

function findTopLevelRelationalOp(
  expr: string,
): { op: string; index: number } | null {
  let depth = 0;
  for (let index = 0; index < expr.length; index += 1) {
    const ch = expr[index];
    if (ch === '(' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth -= 1;
      continue;
    }
    if (depth !== 0) continue;
    if (ch === ',' || ch === ';' || ch === '?' || ch === ':') return null;
    if (
      (ch === '&' && expr[index + 1] === '&') ||
      (ch === '|' && expr[index + 1] === '|')
    ) {
      return null;
    }
    const two = expr.slice(index, index + 2);
    if (two === '>=' || two === '<=') {
      return { op: two, index };
    }
    if (ch === '>' || ch === '<') {
      return { op: ch, index };
    }
  }
  return null;
}

/**
 * Rewrites HLSL numeric `!x` and parenthesized relational comparisons
 * (`(pads <= -.1) * mask`, `(texture2D(noiseTex, …) - .8 >= 0.0)`) into
 * `milkdropNot` / `milkdropGe` / `milkdropLe` / `milkdropGt` / `milkdropLt`
 * on non-control-flow statements.
 */
function rewriteRawLogicalNotAndComparisons(
  statement: string,
  declaredTypes: ReadonlyMap<string, string>,
): string {
  if (/\b(?:if|while|for|bool|int|const)\b|\?|&&|\|\||#/u.test(statement)) {
    return statement;
  }
  // If assigning directly to a declared `bool` local (`boolVar = (a > b)`),
  // keep the GLSL boolean expression as-is.
  const lhsName = statement.match(/^\s*([A-Za-z_]\w*)\s*=(?!=)/u)?.[1];
  if (lhsName && declaredTypes.get(lhsName) === 'bool') {
    return statement;
  }
  let out = statement.replace(
    /(?<![!=<>])!\s*([A-Za-z_]\w*(?:\.[xyzwrgba]+)?)/gu,
    (match, target: string) => {
      const root = target.split('.')[0] ?? '';
      if (declaredTypes.get(root) === 'bool') return match;
      return `milkdropNot(${target})`;
    },
  );
  // Walk balanced parenthesized groups inside-out via a single forward scan
  // that rewrites any `(lhs op rhs)` containing a top-level relational op.
  let changed = true;
  let guard = 0;
  while (changed && guard < 16) {
    changed = false;
    guard += 1;
    let index = 0;
    while (index < out.length) {
      if (out[index] !== '(') {
        index += 1;
        continue;
      }
      // Skip function call argument lists (`foo(...)`); only rewrite grouping
      // parens `(a >= b)`.
      const prevChar = index > 0 ? out[index - 1] : '';
      if (/[A-Za-z0-9_]/u.test(prevChar)) {
        index += 1;
        continue;
      }
      let depth = 1;
      let close = index + 1;
      for (; close < out.length; close += 1) {
        if (out[close] === '(') depth += 1;
        else if (out[close] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) break;
      const inner = out.slice(index + 1, close);
      const found = findTopLevelRelationalOp(inner);
      if (found) {
        const helper = RELATIONAL_OP_HELPERS[found.op];
        const lhs = inner.slice(0, found.index).trim();
        const rhs = inner.slice(found.index + found.op.length).trim();
        if (helper && lhs && rhs) {
          const replacement = `${helper}(${lhs}, ${rhs})`;
          out = `${out.slice(0, index)}${replacement}${out.slice(close + 1)}`;
          index += replacement.length;
          changed = true;
          continue;
        }
      }
      index += 1;
    }
  }
  return out;
}

function isBinaryPlusMinus(expr: string, index: number): boolean {
  let prev = index - 1;
  while (prev >= 0 && /\s/u.test(expr[prev] ?? '')) prev -= 1;
  if (prev < 0) return false;
  const ch = expr[prev] ?? '';
  // Scientific notation exponent (`1e-5`, `2E+3`): not a binary operator.
  if (
    (ch === 'e' || ch === 'E') &&
    prev > 0 &&
    /[0-9.]/u.test(expr[prev - 1] ?? '')
  ) {
    return false;
  }
  return /[A-Za-z0-9_)\]]/u.test(ch);
}

function splitTopLevelBinary(
  expr: string,
  ops: ReadonlySet<string>,
): { left: string; op: string; right: string } | null {
  let parenDepth = 0;
  let bracketDepth = 0;
  let matchIndex = -1;
  let matchOp = '';
  for (let index = 0; index < expr.length; index += 1) {
    const ch = expr[index] ?? '';
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (parenDepth === 0 && bracketDepth === 0 && ops.has(ch)) {
      if ((ch === '+' || ch === '-') && !isBinaryPlusMinus(expr, index)) {
        continue;
      }
      // Keep the rightmost top-level operator for left-associative grouping.
      matchIndex = index;
      matchOp = ch;
    }
  }
  if (matchIndex < 0) return null;
  const left = expr.slice(0, matchIndex).trim();
  const right = expr.slice(matchIndex + 1).trim();
  if (!left || !right) return null;
  return { left, op: matchOp, right };
}

const ADD_SUB_OPS = new Set(['+', '-']);
const MUL_DIV_OPS = new Set(['*', '/', '%']);

function rewriteRawMixedVectorExpression(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed) return expr;

  const addSub = splitTopLevelBinary(trimmed, ADD_SUB_OPS);
  if (addSub) {
    const left = rewriteRawMixedVectorExpression(addSub.left);
    const right = rewriteRawMixedVectorExpression(addSub.right);
    const helper = addSub.op === '+' ? 'milkdropAdd' : 'milkdropSub';
    return `${helper}(${left}, ${right})`;
  }

  const mulDiv = splitTopLevelBinary(trimmed, MUL_DIV_OPS);
  if (mulDiv) {
    const left = rewriteRawMixedVectorExpression(mulDiv.left);
    const right = rewriteRawMixedVectorExpression(mulDiv.right);
    if (mulDiv.op === '*') {
      return `milkdropMul(${left}, ${right})`;
    }
    if (mulDiv.op === '%') {
      return `mod(${left}, ${right})`;
    }
    return `(${left} / ${right})`;
  }

  // Recurse into parenthesized subexpressions and function call arguments,
  // leaving array index `[...]` untouched.
  let out = '';
  let index = 0;
  while (index < trimmed.length) {
    const ch = trimmed[index] ?? '';
    if (ch === '[') {
      let depth = 1;
      let close = index + 1;
      for (; close < trimmed.length; close += 1) {
        if (trimmed[close] === '[') depth += 1;
        else if (trimmed[close] === ']') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      out += trimmed.slice(index, close + 1);
      index = close + 1;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let close = index + 1;
      for (; close < trimmed.length; close += 1) {
        if (trimmed[close] === '(') depth += 1;
        else if (trimmed[close] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) {
        out += trimmed.slice(index);
        break;
      }
      const inner = trimmed.slice(index + 1, close);
      // Split depth-0 commas (for function calls) and rewrite each argument.
      const parts: string[] = [];
      let argDepth = 0;
      let argStart = 0;
      for (let cursor = 0; cursor < inner.length; cursor += 1) {
        const c = inner[cursor];
        if (c === '(' || c === '[') argDepth += 1;
        else if ((c === ')' || c === ']') && argDepth > 0) argDepth -= 1;
        else if (c === ',' && argDepth === 0) {
          parts.push(inner.slice(argStart, cursor));
          argStart = cursor + 1;
        }
      }
      parts.push(inner.slice(argStart));
      const rewritten = parts
        .map((part) => rewriteRawMixedVectorExpression(part))
        .join(', ');
      out += `(${rewritten})`;
      index = close + 1;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

function rewriteRawMixedVectorStatement(
  statement: string,
  intNames: ReadonlySet<string>,
): string {
  if (
    /\b(?:if|while|for|bool|int|const|return)\b|\?|&&|\|\||#|==|!=|<=|>=|[<>]/u.test(
      statement,
    )
  ) {
    return statement;
  }
  if (intNames.size > 0) {
    for (const id of statement.matchAll(/\b([A-Za-z_]\w*)\b/gu)) {
      if (intNames.has(id[1] ?? '')) return statement;
    }
  }
  // Only rewrite statements that actually contain `+`, `-`, `*`, or `%`.
  if (!/[+\-*%]/u.test(statement)) return statement;
  // Match either an assignment (`lhs = rhs`, `lhs += rhs`, …) or a single
  // typed variable initializer (`vec3 x = rhs`).
  const assignMatch = statement.match(
    /^(\s*(?:(?:float|vec[234]|mat[234])\s+)?[A-Za-z_]\w*(?:\.[A-Za-z]+)?\s*(?:=|\+=|-=|\*=|\/=)(?!=)\s*)([\s\S]+?)(\s*)$/u,
  );
  if (!assignMatch) return statement;
  const [, prefix, rhs, suffix] = assignMatch;
  // Skip multi-declarator lists (`float a = 1, b = 2`) where top-level comma
  // separates declarators rather than function args.
  const [firstInit, rest] = splitFirstInitializer(rhs ?? '');
  if (rest) return statement;
  return `${prefix}${rewriteRawMixedVectorExpression(firstInit)}${suffix}`;
}

function wrapRawTexture2dCoords(statement: string): string {
  if (!/\btexture2D\s*\(/u.test(statement)) return statement;
  const pattern = /\btexture2D\s*\(/gu;
  let out = statement;
  let match = pattern.exec(out);
  while (match) {
    const openParen = match.index + match[0].length - 1;
    let depth = 1;
    let comma = -1;
    let close = openParen + 1;
    for (; close < out.length; close += 1) {
      const ch = out[close];
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') {
        depth -= 1;
        if (depth === 0) break;
      } else if (ch === ',' && depth === 1 && comma === -1) {
        comma = close;
      }
    }
    if (depth === 0 && comma !== -1) {
      const coord = out.slice(comma + 1, close).trim();
      if (
        coord &&
        !/^vec2\s*\(/u.test(coord) &&
        !/^sampleUv\s*\(/u.test(coord)
      ) {
        const replacement = ` vec2(${coord})`;
        out = `${out.slice(0, comma + 1)}${replacement}${out.slice(close)}`;
        pattern.lastIndex = comma + 1 + replacement.length;
        match = pattern.exec(out);
        continue;
      }
    }
    pattern.lastIndex = openParen + 1;
    match = pattern.exec(out);
  }
  return out;
}

/**
 * The last HLSL→GLSL step for an extracted native body, for the GLSL the
 * WebGL backend executes only: rewriteRawIntrinsics, then HLSL logical/
 * relational/mixed-vector coercions and wrapTypedAssignment on every statement
 * (declarations hoisted from above shader_body included, so their types are
 * known). The statement parser feeding WebGPU reads extractNativeShaderBody's
 * output as it was — its executor implements lerp/saturate/frac itself and has
 * no milkdrop* overload sets, and its loop unrolling matches the unwrapped
 * forms.
 */
function shadowMutatedUniformRegisters(glsl: string): string {
  // MilkDrop HLSL bodies occasionally assign to `q1..q32` as scratch
  // (`q25 = (q22 >= 1) * q15`), which GLSL rejects because `#define q25 _qg.x`
  // expands to a read-only uniform. Shadow any written `qN` with a mutable
  // local seeded from the uniform's initial value.
  const mutated = new Set<string>();
  for (const match of glsl.matchAll(
    /\b(q(?:[1-9]|[12]\d|3[0-2]))\s*(?:=|\+=|-=|\*=|\/=)(?!=)/gu,
  )) {
    if (match[1]) mutated.add(match[1]);
  }
  if (mutated.size === 0) return glsl;
  const { globals, body } = splitShaderGlobalsAndBody(glsl);
  const shadowDecls: string[] = [];
  let rewrittenBody = body;
  for (const name of [...mutated].sort()) {
    const localName = `milkdropLocal_${name}`;
    shadowDecls.push(`float ${localName} = ${name};`);
    rewrittenBody = rewrittenBody.replace(
      new RegExp(`\\b${name}\\b`, 'gu'),
      localName,
    );
  }
  const combinedBody = `${shadowDecls.join('\n')}\n${rewrittenBody}`;
  return globals ? `${globals}\n${combinedBody}` : combinedBody;
}

function wrapSingleFloatHelperCalls(glsl: string): string {
  // HLSL implicitly truncates a vector argument passed to a user-defined
  // `float` parameter (`vec3 lavcol(float t)` called as `lavcol(ret * 2.0)`).
  const singleFloatHelpers = new Set<string>();
  for (const match of glsl.matchAll(
    /\b(?:float|vec[234]|mat[234]|int|bool|void)\s+([A-Za-z_]\w*)\s*\(\s*float\s+[A-Za-z_]\w*\s*\)\s*\{/gu,
  )) {
    if (match[1]) singleFloatHelpers.add(match[1]);
  }
  if (singleFloatHelpers.size === 0) return glsl;
  const { globals, body } = splitShaderGlobalsAndBody(glsl);
  let rewrittenBody = body;
  for (const helperName of singleFloatHelpers) {
    const pattern = new RegExp(`\\b${helperName}\\s*\\(`, 'gu');
    let match = pattern.exec(rewrittenBody);
    while (match) {
      const openParen = match.index + match[0].length - 1;
      let depth = 1;
      let close = openParen + 1;
      for (; close < rewrittenBody.length; close += 1) {
        const ch = rewrittenBody[close];
        if (ch === '(' || ch === '[') depth += 1;
        else if (ch === ')' || ch === ']') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth === 0) {
        const arg = rewrittenBody.slice(openParen + 1, close).trim();
        if (arg && !/^milkdropScalar\s*\(/u.test(arg)) {
          const replacement = `milkdropScalar(${arg})`;
          rewrittenBody = `${rewrittenBody.slice(0, openParen + 1)}${replacement}${rewrittenBody.slice(close)}`;
          pattern.lastIndex = openParen + 1 + replacement.length;
          match = pattern.exec(rewrittenBody);
          continue;
        }
      }
      pattern.lastIndex = openParen + 1;
      match = pattern.exec(rewrittenBody);
    }
  }
  return globals ? `${globals}\n${rewrittenBody}` : rewrittenBody;
}

export function finishRawGlslForWebGl(body: string): string {
  const glsl = shadowMutatedUniformRegisters(rewriteRawIntrinsics(body));
  const declaredTypes = collectDeclaredValueTypes(glsl);
  const intNames = new Set<string>();
  for (const match of glsl.matchAll(
    /\bint\s+([A-Za-z_]\w*(?:\s*(?:=[^,;]*)?,\s*[A-Za-z_]\w*)*)/gu,
  )) {
    for (const name of (match[1] ?? '').split(',')) {
      const bare = name.split('=')[0]?.trim();
      if (bare) intNames.add(bare);
    }
  }
  const transformed = glsl
    .split(/(;)/u)
    .map((segment) => {
      if (segment === ';') return segment;
      const braceIndex = Math.max(
        segment.lastIndexOf('{'),
        segment.lastIndexOf('}'),
      );
      const head = segment.slice(0, braceIndex + 1);
      let stmt = rewriteRawLogicalNotAndComparisons(
        segment.slice(braceIndex + 1),
        declaredTypes,
      );
      stmt = rewriteRawMixedVectorStatement(stmt, intNames);
      stmt = wrapRawTexture2dCoords(stmt);
      const assignment = wrapTypedAssignment(stmt, declaredTypes);
      return `${head}${assignment ?? stmt}`;
    })
    .join('');
  return wrapSingleFloatHelperCalls(transformed);
}

// Slices the body of a `shader_body { … }` block by scanning to the closing
// brace that matches the block's opening brace, counting nested braces so
// if/for blocks stay intact. Content after the closing brace (trailing
// statements, comments, a second shader_body block) belongs to the preset
// text outside the body and must never be folded into the executable GLSL.
function extractShaderBodyBlock(
  shaderText: string,
  openBrace: number,
): string | null {
  let depth = 1;
  let inLineComment = false;
  for (let index = openBrace + 1; index < shaderText.length; index += 1) {
    const char = shaderText[index];
    if (inLineComment) {
      if (char === '\n' || char === '\r') {
        inLineComment = false;
      }
      continue;
    }
    if (char === '/' && shaderText[index + 1] === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return shaderText.slice(openBrace + 1, index);
      }
    }
  }
  return null;
}

const LOCAL_DECLARATION_TYPES =
  '(?:const\\s+)?(?:float[234]?|int|uint|bool|vec[234]|mat[234]|float[234]x[234])';

/** Names declared at the top level of a body (not inside a nested block). */
function topLevelDeclaredNames(body: string): Set<string> {
  let topLevel = '';
  let depth = 0;
  for (const char of body) {
    if (char === '{') depth += 1;
    else if (char === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) topLevel += char;
  }
  const names = new Set<string>();
  // The whole declarator list to its `;`: `float2 z, y;` redeclares y too.
  const pattern = new RegExp(
    `(?:^|[;\\n])\\s*${LOCAL_DECLARATION_TYPES}\\s+([^;]*)`,
    'gu',
  );
  for (const match of topLevel.matchAll(pattern)) {
    let depth = 0;
    let start = 0;
    const list = match[1] ?? '';
    const declarators: string[] = [];
    for (let index = 0; index < list.length; index += 1) {
      const char = list[index];
      if (char === '(' || char === '[') depth += 1;
      else if (char === ')' || char === ']') depth -= 1;
      else if (char === ',' && depth === 0) {
        declarators.push(list.slice(start, index));
        start = index + 1;
      }
    }
    declarators.push(list.slice(start));
    for (const declarator of declarators) {
      const name = declarator.match(/^\s*([A-Za-z_]\w*)/u)?.[1];
      if (name) names.add(name);
    }
  }
  return names;
}

/**
 * A declaration hoisted from above shader_body, minus the names the body
 * declares again itself. HLSL lets the body's local shadow the global; once
 * both land in one GLSL scope the second is a redefinition error.
 */
function withoutRedeclaredNames(
  line: string,
  bodyDeclared: ReadonlySet<string>,
): string | null {
  const list = line.match(
    /^((?:const\s+)?\w+\s+)([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)+)$/u,
  );
  if (list) {
    const kept = (list[2] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => !bodyDeclared.has(name));
    return kept.length > 0 ? `${list[1]}${kept.join(', ')}` : null;
  }
  const single = line.match(/^(?:const\s+)?\w+\s+([A-Za-z_]\w*)/u)?.[1];
  return single && bodyDeclared.has(single) ? null : line;
}

function expandSimplePrefixDefines(
  text: string,
  defines: ReadonlyArray<readonly [string, string]>,
): string {
  let out = text;
  for (const [name, replacement] of defines) {
    out = out.replace(new RegExp(`\\b${name}\\b`, 'gu'), replacement);
  }
  return out;
}

export function extractNativeShaderBody(shaderText: string) {
  const markerMatch = shaderText.match(/\bshader_body\s*\{/iu);
  if (!markerMatch || markerMatch.index === undefined) {
    return null;
  }
  const marker = markerMatch.index;
  const openBrace = marker + markerMatch[0].length - 1;
  const rawPrefix = shaderText.slice(0, marker);
  // Expand simple object-like `#define sat saturate` aliases from above
  // `shader_body` so both prefix helper functions and the body resolve them
  // (preset shader lines may be joined with spaces rather than newlines).
  const simpleDefines: Array<readonly [string, string]> = [];
  const prefixNoDefines = rawPrefix.replace(
    /#define\s+([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\b/gu,
    (_match, name: string, replacement: string) => {
      simpleDefines.push([name, replacement]);
      return '';
    },
  );
  const { globals: extractedPrefixFunctions, body: prefix } =
    splitShaderGlobalsAndBody(prefixNoDefines);
  // Some MilkDrop presets lose a standalone closing `}` line before
  // `shader_body` when lines are joined; balance any unclosed function braces
  // so `splitShaderGlobalsAndBody` does not swallow `shader_body` downstream.
  let rawPrefixFunctions = extractedPrefixFunctions;
  if (rawPrefixFunctions) {
    let braceBalance = 0;
    for (const ch of rawPrefixFunctions) {
      if (ch === '{') braceBalance += 1;
      else if (ch === '}') braceBalance -= 1;
    }
    if (braceBalance > 0) {
      rawPrefixFunctions = `${rawPrefixFunctions}${'\n}'.repeat(braceBalance)}`;
    }
  }
  const rawBody =
    extractShaderBodyBlock(shaderText, openBrace) ??
    shaderText.slice(openBrace + 1);
  const bodyDeclared = topLevelDeclaredNames(rawBody);

  const normalizedPrefixFunctions = rawPrefixFunctions
    ? normalizeHlslToGlsl(
        expandSimplePrefixDefines(rawPrefixFunctions, simpleDefines),
      )
    : '';
  const globalVarLines: string[] = [];

  const declarations = prefix
    .split(/[\r\n;]+/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('uniform '))
    // HLSL `static` (and `static const`) globals become plain locals of the
    // body: the qualifier has no GLSL meaning there, and `const` would reject
    // the uniform reads their initialisers make (`float2x2 ofs =
    // float2x2(texsize.z, …)`, `float3 CamPos = float3(q28, …)`).
    .map((line) => line.replace(/^static\s+(?:const\s+)?/u, ''))
    .filter((line) =>
      /^(?:const\s+)?(?:float|int|uint|bool|vec[234]|mat[234]|float[234](?:x[234])?)\s+(?:[a-z_][a-z0-9_]*(?:\s*\[\s*\d+\s*\])?(?:\s*=.+)?|[a-z_]\w*(?:\s*,\s*[a-z_]\w*)+)$/iu.test(
        line,
      ),
    )
    // Through the same normaliser as the body: these are HLSL too, and a
    // raw \`float2 rs;\` hoisted above the body was a GLSL syntax error that
    // failed the whole program (15 cream-of-the-crop presets).
    .map((line) => withoutRedeclaredNames(line, bodyDeclared))
    .filter((line): line is string => line !== null)
    .map((line) => {
      const normalized = normalizeHlslToGlsl(
        expandSimplePrefixDefines(line, simpleDefines),
      );
      // If a hoisted helper function above `shader_body` references this
      // variable, declare it at global scope (without non-constant
      // initializer, which GLSL ES 1.00 forbids at global scope) and keep
      // only the assignment inside `main()`.
      if (normalizedPrefixFunctions) {
        const initDecl = normalized.match(
          /^(?:const\s+)?(float|int|uint|bool|vec[234]|mat[234])\s+([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/u,
        );
        if (
          initDecl &&
          new RegExp(`\\b${initDecl[2]}\\b`, 'u').test(
            normalizedPrefixFunctions,
          )
        ) {
          globalVarLines.push(
            `/* milkdrop-global */ ${initDecl[1]} ${initDecl[2]};`,
          );
          return `  ${initDecl[2]} = ${initDecl[3]};`;
        }
      }
      return `  ${normalized};`;
    });
  const body = normalizeHlslToGlsl(
    expandSimplePrefixDefines(rawBody, simpleDefines),
  );

  // Collapse whitespace/empty statements introduced when multiple raw
  // shader chunks are concatenated by the parser.
  const statements = body
    .split(';')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const normalizedBody =
    statements.length > 0 ? `${statements.join(';\n')};` : '';

  const prefixPreamble = [
    ...globalVarLines,
    ...(normalizedPrefixFunctions ? [normalizedPrefixFunctions] : []),
  ];

  if (!normalizedBody) {
    return declarations.length > 0 || prefixPreamble.length > 0
      ? [...prefixPreamble, ...declarations].join('\n')
      : null;
  }

  return [...prefixPreamble, ...declarations, normalizedBody].join('\n');
}

export function splitShaderGlobalsAndBody(glsl: string): {
  globals: string;
  body: string;
} {
  const globalVarDecls: string[] = [];
  const cleanedGlsl = glsl.replace(
    /^\/\* milkdrop-global \*\/\s*([^\n]+)$/gmu,
    (_m, decl: string) => {
      globalVarDecls.push(decl.trim());
      return '';
    },
  );
  // Matches function declarations by their header: an optional `const`, a
  // scalar/vector/matrix return type, the function name, and the opening
  // paren of the argument list. The argument list is scanned separately (it
  // can contain nested parens, e.g. `vec2 foo(vec2(0.0))`), and a following
  // `{` confirms it is a declaration rather than a stray typed expression.
  const funcHeaderRegex =
    /\b(?:const\s+)?(?:float[234]|vec[234]|mat[234]|double|float|int|uint|bool|void)\s+[a-zA-Z_]\w*\s*\(/gu;
  const ranges: Array<[number, number]> = [];
  let match: RegExpExecArray | null = funcHeaderRegex.exec(cleanedGlsl);
  while (match !== null) {
    const start = match.index;
    // Walk to the paren that closes this candidate's argument list, counting
    // nested parens so `foo(vec2(a, b))` is consumed as one argument list.
    let parenDepth = 0;
    let parenClose = match.index + match[0].length;
    let closed = false;
    for (; parenClose < cleanedGlsl.length; parenClose += 1) {
      const char = cleanedGlsl[parenClose];
      if (char === '(') {
        parenDepth += 1;
      } else if (char === ')') {
        if (parenDepth === 0) {
          closed = true;
          break;
        }
        parenDepth -= 1;
      }
    }
    if (!closed) {
      match = funcHeaderRegex.exec(cleanedGlsl);
      continue;
    }
    let brace = parenClose + 1;
    while (brace < cleanedGlsl.length && /\s/u.test(cleanedGlsl[brace] ?? '')) {
      brace += 1;
    }
    if (cleanedGlsl[brace] !== '{') {
      match = funcHeaderRegex.exec(cleanedGlsl);
      continue;
    }
    let depth = 1;
    let end = brace + 1;
    while (depth > 0 && end < cleanedGlsl.length) {
      if (cleanedGlsl[end] === '{') depth++;
      else if (cleanedGlsl[end] === '}') depth--;
      end++;
    }
    ranges.push([start, end]);
    match = funcHeaderRegex.exec(cleanedGlsl);
  }
  if (ranges.length === 0 && globalVarDecls.length === 0) {
    return { globals: '', body: glsl };
  }
  const globals = [
    ...globalVarDecls,
    ...ranges.map(([s, e]) => cleanedGlsl.slice(s, e).trim()),
  ].join('\n');
  const bodyParts: string[] = [];
  let lastEnd = 0;
  for (const [s, e] of ranges) {
    bodyParts.push(cleanedGlsl.slice(lastEnd, s));
    lastEnd = e;
  }
  bodyParts.push(cleanedGlsl.slice(lastEnd));
  const body = bodyParts
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  return { globals, body };
}

function applyShaderAstStatement({
  statement,
  controls,
  expressions,
  shaderEnv,
  shaderValueEnv,
  shaderExpressionEnv,
  hasNativeBody,
}: {
  statement: MilkdropShaderStatement;
  controls: MilkdropShaderControls;
  expressions: MilkdropShaderControlExpressions;
  shaderEnv: Record<string, number>;
  shaderValueEnv: ShaderRuntimeEnv;
  shaderExpressionEnv: ShaderExpressionEnv;
  hasNativeBody: boolean;
}) {
  const key = statement.target.toLowerCase();
  const operator = statement.operator;
  const resolvedExpression = resolveShaderExpressionIdentifiers(
    statement.expression,
    shaderExpressionEnv,
  );

  if (
    hasUnsupportedVolumeSample(resolvedExpression) &&
    !(
      key === 'warp_texture_source' ||
      (hasNativeBody && (key === 'shader_body' || key === 'ret'))
    )
  ) {
    return false;
  }

  const scalarResult = () =>
    evaluateShaderScalarResult(
      resolvedExpression,
      shaderValueEnv,
      shaderEnv,
      shaderExpressionEnv,
    );
  const vec2Result = () =>
    evaluateShaderVectorResult(
      resolvedExpression,
      2,
      shaderValueEnv,
      shaderEnv,
      shaderExpressionEnv,
    );
  const vec3Result = () =>
    evaluateShaderVectorResult(
      resolvedExpression,
      3,
      shaderValueEnv,
      shaderEnv,
      shaderExpressionEnv,
    );

  if (
    statement.declaration === 'mat2' ||
    statement.declaration === 'mat3' ||
    statement.declaration === 'mat4'
  ) {
    // An initialized matrix local (`mat2 r = mat2(0.7, -0.7, 0.7, 0.7)`) has
    // no scalar-control meaning, and the four-scalar mat2 form used to be
    // swallowed by the heuristic line matcher as if it were a control,
    // leaving the direct program to read a name that was never assigned.
    // Record the expression and let the statement stay on the direct
    // program, where the node executor builds the matrix.
    shaderExpressionEnv[key] = statement.expression;
    return true;
  }

  if (
    (statement.declaration === 'vec2' || statement.declaration === 'vec3') &&
    key !== 'uv' &&
    key !== 'tint' &&
    key !== 'ret' &&
    key !== 'shader_body'
  ) {
    const evaluatedValue = evaluateMilkdropShaderExpression(
      resolvedExpression,
      shaderValueEnv,
      shaderEnv,
    );
    if (!evaluatedValue) {
      return false;
    }
    shaderValueEnv[key] = evaluatedValue;
    shaderExpressionEnv[key] = statement.expression;
    return true;
  }

  if (key === 'texture_source') {
    const source =
      resolvedExpression.type === 'identifier'
        ? normalizeShaderSamplerName(resolvedExpression.name)
        : parseShaderSamplerSource(statement.rawValue);
    if (!source) {
      return false;
    }
    if (source === 'main') {
      controls.textureLayer.source = 'none';
      controls.textureLayer.mode = 'none';
      return true;
    }
    if (!isAuxShaderSamplerName(source)) {
      return false;
    }
    controls.textureLayer.source = source;
    if (controls.textureLayer.mode === 'none') {
      controls.textureLayer.mode = 'mix';
    }
    return true;
  }

  if (key === 'texture_mode') {
    const mode =
      resolvedExpression.type === 'identifier'
        ? normalizeShaderTextureBlendMode(resolvedExpression.name)
        : parseShaderTextureBlendMode(statement.rawValue);
    if (!mode) {
      return false;
    }
    controls.textureLayer.mode = mode;
    return true;
  }

  if (key === 'warp_texture_source') {
    const source =
      resolvedExpression.type === 'identifier'
        ? normalizeShaderSamplerName(resolvedExpression.name)
        : parseShaderSamplerSource(statement.rawValue);
    if (!source || !isAuxShaderSamplerName(source)) {
      return false;
    }
    controls.warpTexture.source = source;
    return true;
  }

  if (key === 'uv') {
    if (operator === '=') {
      const transform = analyzeShaderUvTransform(resolvedExpression);
      if (
        transform &&
        applyMainUvTransformControls({
          transform,
          controls,
          expressions,
          shaderEnv,
        })
      ) {
        shaderValueEnv.uv = {
          kind: 'vec2',
          value: [0, 0],
        };
        shaderExpressionEnv[key] = statement.expression;
        return true;
      }
    }

    const directVec = vec2Result();
    if ((operator === '+=' || operator === '-=') && directVec) {
      const sign = operator === '-=' ? -1 : 1;
      const nextX = applyShaderControlValue(
        '=',
        controls.offsetX,
        expressions.offsetX,
        directVec.values[0] * sign,
        directVec.expressions[0] ?? null,
      );
      const nextY = applyShaderControlValue(
        '=',
        controls.offsetY,
        expressions.offsetY,
        directVec.values[1] * sign,
        directVec.expressions[1] ?? null,
      );
      controls.offsetX = nextX.value;
      controls.offsetY = nextY.value;
      expressions.offsetX = nextX.expression;
      expressions.offsetY = nextY.expression;
      shaderEnv.offset_x = nextX.value;
      shaderEnv.offset_y = nextY.value;
      shaderEnv.dx = nextX.value;
      shaderEnv.dy = nextY.value;
      shaderValueEnv.uv = {
        kind: 'vec2',
        value: [nextX.value, nextY.value],
      };
      return true;
    }

    if (
      operator === '=' &&
      resolvedExpression.type === 'binary' &&
      ['+', '-'].includes(resolvedExpression.operator) &&
      isShaderUvIdentifier(resolvedExpression.left)
    ) {
      const offset = evaluateShaderVectorResult(
        resolvedExpression.right,
        2,
        shaderValueEnv,
        shaderEnv,
        shaderExpressionEnv,
      );
      if (offset) {
        const sign = resolvedExpression.operator === '-' ? -1 : 1;
        const nextX = applyShaderControlValue(
          '=',
          controls.offsetX,
          expressions.offsetX,
          offset.values[0] * sign,
          offset.expressions[0] ?? null,
        );
        const nextY = applyShaderControlValue(
          '=',
          controls.offsetY,
          expressions.offsetY,
          offset.values[1] * sign,
          offset.expressions[1] ?? null,
        );
        controls.offsetX = nextX.value;
        controls.offsetY = nextY.value;
        expressions.offsetX = nextX.expression;
        expressions.offsetY = nextY.expression;
        shaderEnv.offset_x = nextX.value;
        shaderEnv.offset_y = nextY.value;
        shaderEnv.dx = nextX.value;
        shaderEnv.dy = nextY.value;
        shaderValueEnv.uv = {
          kind: 'vec2',
          value: [nextX.value, nextY.value],
        };
        return true;
      }
    }
  }

  if (key === 'tint') {
    const tint = vec3Result();
    if (tint) {
      const nextR = applyShaderControlValue(
        operator,
        controls.tint.r,
        expressions.tint.r,
        tint.values[0],
        tint.expressions[0] ?? null,
      );
      const nextG = applyShaderControlValue(
        operator,
        controls.tint.g,
        expressions.tint.g,
        tint.values[1],
        tint.expressions[1] ?? null,
      );
      const nextB = applyShaderControlValue(
        operator,
        controls.tint.b,
        expressions.tint.b,
        tint.values[2],
        tint.expressions[2] ?? null,
      );
      controls.tint = {
        r: nextR.value,
        g: nextG.value,
        b: nextB.value,
      };
      expressions.tint = {
        r: nextR.expression,
        g: nextG.expression,
        b: nextB.expression,
      };
      shaderEnv.tint_r = nextR.value;
      shaderEnv.tint_g = nextG.value;
      shaderEnv.tint_b = nextB.value;
      return true;
    }
  }

  if (key === 'texture_offset' || key === 'texture_scroll') {
    const offset = vec2Result();
    const scalar = offset ? null : scalarResult();
    if (offset) {
      const nextX = applyShaderControlValue(
        operator,
        controls.textureLayer.offsetX,
        expressions.textureLayer.offsetX,
        offset.values[0],
        offset.expressions[0] ?? null,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.textureLayer.offsetY,
        expressions.textureLayer.offsetY,
        offset.values[1],
        offset.expressions[1] ?? null,
      );
      controls.textureLayer.offsetX = nextX.value;
      controls.textureLayer.offsetY = nextY.value;
      expressions.textureLayer.offsetX = nextX.expression;
      expressions.textureLayer.offsetY = nextY.expression;
      return true;
    }
    if (scalar) {
      const nextX = applyShaderControlValue(
        operator,
        controls.textureLayer.offsetX,
        expressions.textureLayer.offsetX,
        scalar.value,
        scalar.expression,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.textureLayer.offsetY,
        expressions.textureLayer.offsetY,
        scalar.value,
        scalar.expression,
      );
      controls.textureLayer.offsetX = nextX.value;
      controls.textureLayer.offsetY = nextY.value;
      expressions.textureLayer.offsetX = nextX.expression;
      expressions.textureLayer.offsetY = nextY.expression;
      return true;
    }
  }

  if (key === 'texture_scale') {
    const scale = vec2Result();
    const scalar = scale ? null : scalarResult();
    if (scale) {
      const nextX = applyShaderControlValue(
        operator,
        controls.textureLayer.scaleX,
        expressions.textureLayer.scaleX,
        scale.values[0],
        scale.expressions[0] ?? null,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.textureLayer.scaleY,
        expressions.textureLayer.scaleY,
        scale.values[1],
        scale.expressions[1] ?? null,
      );
      controls.textureLayer.scaleX = nextX.value;
      controls.textureLayer.scaleY = nextY.value;
      expressions.textureLayer.scaleX = nextX.expression;
      expressions.textureLayer.scaleY = nextY.expression;
      return true;
    }
    if (scalar) {
      const nextX = applyShaderControlValue(
        operator,
        controls.textureLayer.scaleX,
        expressions.textureLayer.scaleX,
        scalar.value,
        scalar.expression,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.textureLayer.scaleY,
        expressions.textureLayer.scaleY,
        scalar.value,
        scalar.expression,
      );
      controls.textureLayer.scaleX = nextX.value;
      controls.textureLayer.scaleY = nextY.value;
      expressions.textureLayer.scaleX = nextX.expression;
      expressions.textureLayer.scaleY = nextY.expression;
      return true;
    }
  }

  if (key === 'warp_texture_offset' || key === 'warp_texture_scroll') {
    const offset = vec2Result();
    const scalar = offset ? null : scalarResult();
    if (offset) {
      const nextX = applyShaderControlValue(
        operator,
        controls.warpTexture.offsetX,
        expressions.warpTexture.offsetX,
        offset.values[0],
        offset.expressions[0] ?? null,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.warpTexture.offsetY,
        expressions.warpTexture.offsetY,
        offset.values[1],
        offset.expressions[1] ?? null,
      );
      controls.warpTexture.offsetX = nextX.value;
      controls.warpTexture.offsetY = nextY.value;
      expressions.warpTexture.offsetX = nextX.expression;
      expressions.warpTexture.offsetY = nextY.expression;
      return true;
    }
    if (scalar) {
      const nextX = applyShaderControlValue(
        operator,
        controls.warpTexture.offsetX,
        expressions.warpTexture.offsetX,
        scalar.value,
        scalar.expression,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.warpTexture.offsetY,
        expressions.warpTexture.offsetY,
        scalar.value,
        scalar.expression,
      );
      controls.warpTexture.offsetX = nextX.value;
      controls.warpTexture.offsetY = nextY.value;
      expressions.warpTexture.offsetX = nextX.expression;
      expressions.warpTexture.offsetY = nextY.expression;
      return true;
    }
  }

  if (key === 'warp_texture_scale') {
    const scale = vec2Result();
    const scalar = scale ? null : scalarResult();
    if (scale) {
      const nextX = applyShaderControlValue(
        operator,
        controls.warpTexture.scaleX,
        expressions.warpTexture.scaleX,
        scale.values[0],
        scale.expressions[0] ?? null,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.warpTexture.scaleY,
        expressions.warpTexture.scaleY,
        scale.values[1],
        scale.expressions[1] ?? null,
      );
      controls.warpTexture.scaleX = nextX.value;
      controls.warpTexture.scaleY = nextY.value;
      expressions.warpTexture.scaleX = nextX.expression;
      expressions.warpTexture.scaleY = nextY.expression;
      return true;
    }
    if (scalar) {
      const nextX = applyShaderControlValue(
        operator,
        controls.warpTexture.scaleX,
        expressions.warpTexture.scaleX,
        scalar.value,
        scalar.expression,
      );
      const nextY = applyShaderControlValue(
        operator,
        controls.warpTexture.scaleY,
        expressions.warpTexture.scaleY,
        scalar.value,
        scalar.expression,
      );
      controls.warpTexture.scaleX = nextX.value;
      controls.warpTexture.scaleY = nextY.value;
      expressions.warpTexture.scaleX = nextX.expression;
      expressions.warpTexture.scaleY = nextY.expression;
      return true;
    }
  }

  if (key === 'ret' || key === 'shader_body') {
    const directSample = getShaderSampleInfo(resolvedExpression);
    if (directSample && directSample.source === 'main') {
      return true;
    }

    if (
      directSample &&
      directSample.source !== 'main' &&
      directSample.source !== 'none'
    ) {
      if (!isAuxShaderSamplerName(directSample.source)) {
        return false;
      }
      controls.textureLayer.mode = 'replace';
      controls.textureLayer.amount = 1;
      expressions.textureLayer.amount = createLiteralExpression(1);
      applyTextureLayerSample(controls, expressions, directSample);
      return true;
    }

    if (
      resolvedExpression.type === 'binary' &&
      resolvedExpression.operator === '*' &&
      (isShaderSampleRgbExpression(resolvedExpression.left) ||
        isShaderSampleRgbExpression(resolvedExpression.right))
    ) {
      const scaleNode = isShaderSampleRgbExpression(resolvedExpression.left)
        ? resolvedExpression.right
        : resolvedExpression.left;
      const colorScale = evaluateShaderVectorResult(
        scaleNode,
        3,
        shaderValueEnv,
        shaderEnv,
        shaderExpressionEnv,
      );
      if (colorScale) {
        const nextR = applyShaderControlValue(
          operator,
          controls.colorScale.r,
          expressions.colorScale.r,
          colorScale.values[0],
          colorScale.expressions[0] ?? null,
        );
        const nextG = applyShaderControlValue(
          operator,
          controls.colorScale.g,
          expressions.colorScale.g,
          colorScale.values[1],
          colorScale.expressions[1] ?? null,
        );
        const nextB = applyShaderControlValue(
          operator,
          controls.colorScale.b,
          expressions.colorScale.b,
          colorScale.values[2],
          colorScale.expressions[2] ?? null,
        );
        controls.colorScale = {
          r: nextR.value,
          g: nextG.value,
          b: nextB.value,
        };
        expressions.colorScale = {
          r: nextR.expression,
          g: nextG.expression,
          b: nextB.expression,
        };
        shaderEnv.r = nextR.value;
        shaderEnv.g = nextG.value;
        shaderEnv.b = nextB.value;
        return true;
      }

      const scalarScale = evaluateShaderScalarResult(
        scaleNode,
        shaderValueEnv,
        shaderEnv,
        shaderExpressionEnv,
      );
      if (scalarScale) {
        (['r', 'g', 'b'] as const).forEach((channel) => {
          const next = applyShaderControlValue(
            operator,
            controls.colorScale[channel],
            expressions.colorScale[channel],
            scalarScale.value,
            scalarScale.expression,
          );
          controls.colorScale[channel] = next.value;
          expressions.colorScale[channel] = next.expression;
          shaderEnv[channel] = next.value;
        });
        return true;
      }
    }

    if (
      resolvedExpression.type === 'call' &&
      resolvedExpression.name.toLowerCase() === 'mix' &&
      resolvedExpression.args.length >= 3
    ) {
      // Canonical: mix(main, aux, amount)
      const isArg0Main = isShaderSampleRgbExpression(
        resolvedExpression.args[0] as MilkdropShaderExpressionNode,
      );
      // Swapped: mix(aux, main, amount) — treat as mix(main, aux, 1-amount)
      const isArg1Main =
        !isArg0Main &&
        isShaderSampleRgbExpression(
          resolvedExpression.args[1] as MilkdropShaderExpressionNode,
        );

      if (isArg0Main || isArg1Main) {
        const baseSampleArg = isArg0Main
          ? (resolvedExpression.args[0] as MilkdropShaderExpressionNode)
          : (resolvedExpression.args[1] as MilkdropShaderExpressionNode);
        const baseSample = getShaderSampleInfo(baseSampleArg);
        const rawAmount = evaluateShaderScalarResult(
          resolvedExpression.args[2] as MilkdropShaderExpressionNode,
          shaderValueEnv,
          shaderEnv,
          shaderExpressionEnv,
        );
        // When args are swapped (mix(aux, main, t)) the effective amount is (1-t)
        const amount =
          rawAmount && isArg1Main
            ? {
                value: 1 - rawAmount.value,
                expression: rawAmount.expression
                  ? ({
                      type: 'binary' as const,
                      operator: '-' as const,
                      left: createLiteralExpression(1),
                      right: rawAmount.expression,
                    } as MilkdropExpressionNode)
                  : null,
              }
            : rawAmount;
        if (amount && baseSample?.source === 'main') {
          const targetNode = isArg0Main
            ? (resolvedExpression.args[1] as MilkdropShaderExpressionNode)
            : (resolvedExpression.args[0] as MilkdropShaderExpressionNode);
          const auxSample = getShaderSampleInfo(targetNode);
          if (
            auxSample &&
            auxSample.source !== 'main' &&
            auxSample.source !== 'none'
          ) {
            if (!isAuxShaderSamplerName(auxSample.source)) {
              return false;
            }
            controls.textureLayer.mode = 'mix';
            controls.textureLayer.amount = amount.value;
            expressions.textureLayer.amount = amount.expression;
            applyTextureLayerSample(controls, expressions, auxSample);
            return true;
          }
          if (
            targetNode.type === 'binary' &&
            targetNode.operator === '*' &&
            (isShaderSampleRgbExpression(targetNode.left) ||
              isShaderSampleRgbExpression(targetNode.right))
          ) {
            const scaleNode = isShaderSampleRgbExpression(targetNode.left)
              ? targetNode.right
              : targetNode.left;
            const scale = evaluateShaderScalarResult(
              scaleNode,
              shaderValueEnv,
              shaderEnv,
              shaderExpressionEnv,
            );
            if (scale) {
              const factorExpression = buildTintBlendExpression(
                scale.expression ?? createLiteralExpression(scale.value),
                amount.expression,
              );
              const nextR = applyShaderControlValue(
                operator,
                controls.colorScale.r,
                expressions.colorScale.r,
                1 + (scale.value - 1) * amount.value,
                factorExpression,
              );
              const nextG = applyShaderControlValue(
                operator,
                controls.colorScale.g,
                expressions.colorScale.g,
                1 + (scale.value - 1) * amount.value,
                factorExpression,
              );
              const nextB = applyShaderControlValue(
                operator,
                controls.colorScale.b,
                expressions.colorScale.b,
                1 + (scale.value - 1) * amount.value,
                factorExpression,
              );
              controls.colorScale = {
                r: nextR.value,
                g: nextG.value,
                b: nextB.value,
              };
              expressions.colorScale = {
                r: nextR.expression,
                g: nextG.expression,
                b: nextB.expression,
              };
              shaderEnv.r = nextR.value;
              shaderEnv.g = nextG.value;
              shaderEnv.b = nextB.value;
              return true;
            }
          }
          const invertedSample =
            extractShaderInvertedSampleExpression(targetNode);
          if (invertedSample) {
            if (invertedSample === 'main') {
              const next = applyShaderControlValue(
                operator,
                controls.invertBoost,
                expressions.invertBoost,
                amount.value,
                amount.expression,
              );
              controls.invertBoost = next.value;
              expressions.invertBoost = next.expression;
              shaderEnv.invert = next.value;
              return true;
            }
            if (!isAuxShaderSamplerName(invertedSample.source)) {
              return false;
            }
            controls.textureLayer.mode = 'mix';
            controls.textureLayer.amount = amount.value;
            expressions.textureLayer.amount = amount.expression;
            applyTextureLayerSample(controls, expressions, invertedSample, {
              inverted: true,
            });
            return true;
          }
          if (isShaderSolarizeSampleExpression(targetNode)) {
            const next = applyShaderControlValue(
              operator,
              controls.solarizeBoost,
              expressions.solarizeBoost,
              amount.value,
              amount.expression,
            );
            controls.solarizeBoost = next.value;
            expressions.solarizeBoost = next.expression;
            shaderEnv.solarize = next.value;
            return true;
          }
          const tint = evaluateShaderVectorResult(
            targetNode,
            3,
            shaderValueEnv,
            shaderEnv,
            shaderExpressionEnv,
          );
          if (tint) {
            const nextR = applyShaderControlValue(
              operator,
              controls.tint.r,
              expressions.tint.r,
              1 + (tint.values[0] - 1) * amount.value,
              buildTintBlendExpression(
                tint.expressions[0] ?? null,
                amount.expression,
              ),
            );
            const nextG = applyShaderControlValue(
              operator,
              controls.tint.g,
              expressions.tint.g,
              1 + (tint.values[1] - 1) * amount.value,
              buildTintBlendExpression(
                tint.expressions[1] ?? null,
                amount.expression,
              ),
            );
            const nextB = applyShaderControlValue(
              operator,
              controls.tint.b,
              expressions.tint.b,
              1 + (tint.values[2] - 1) * amount.value,
              buildTintBlendExpression(
                tint.expressions[2] ?? null,
                amount.expression,
              ),
            );
            controls.tint = {
              r: nextR.value,
              g: nextG.value,
              b: nextB.value,
            };
            expressions.tint = {
              r: nextR.expression,
              g: nextG.expression,
              b: nextB.expression,
            };
            shaderEnv.tint_r = nextR.value;
            shaderEnv.tint_g = nextG.value;
            shaderEnv.tint_b = nextB.value;
            return true;
          }
        }
      }
    }

    if (
      resolvedExpression.type === 'binary' &&
      resolvedExpression.operator === '+' &&
      (isShaderMainSampleExpression(resolvedExpression.left) ||
        isShaderMainSampleExpression(resolvedExpression.right))
    ) {
      const auxNode = isShaderMainSampleExpression(resolvedExpression.left)
        ? resolvedExpression.right
        : resolvedExpression.left;
      const auxSample = extractScaledShaderSampleExpression(auxNode);
      if (auxSample) {
        if (!isAuxShaderSamplerName(auxSample.sample.source)) {
          return false;
        }
        controls.textureLayer.mode = 'add';
        controls.textureLayer.amount = auxSample.amountValue;
        expressions.textureLayer.amount = auxSample.amountExpression;
        applyTextureLayerSample(controls, expressions, auxSample.sample);
        return true;
      }
    }

    if (
      resolvedExpression.type === 'binary' &&
      resolvedExpression.operator === '*' &&
      (isShaderMainSampleExpression(resolvedExpression.left) ||
        isShaderMainSampleExpression(resolvedExpression.right))
    ) {
      const auxNode = isShaderMainSampleExpression(resolvedExpression.left)
        ? resolvedExpression.right
        : resolvedExpression.left;
      const auxSample = extractScaledShaderSampleExpression(auxNode);
      if (auxSample) {
        if (!isAuxShaderSamplerName(auxSample.sample.source)) {
          return false;
        }
        controls.textureLayer.mode = 'multiply';
        controls.textureLayer.amount = auxSample.amountValue;
        expressions.textureLayer.amount = auxSample.amountExpression;
        applyTextureLayerSample(controls, expressions, auxSample.sample);
        return true;
      }
    }

    if (
      resolvedExpression.type === 'binary' &&
      resolvedExpression.operator === '-' &&
      isShaderMainSampleExpression(resolvedExpression.left)
    ) {
      // Only main - aux*amount is meaningful (not aux - main)
      const auxSample = extractScaledShaderSampleExpression(
        resolvedExpression.right,
      );
      if (auxSample) {
        if (!isAuxShaderSamplerName(auxSample.sample.source)) {
          return false;
        }
        controls.textureLayer.mode = 'subtract';
        controls.textureLayer.amount = auxSample.amountValue;
        expressions.textureLayer.amount = auxSample.amountExpression;
        applyTextureLayerSample(controls, expressions, auxSample.sample);
        return true;
      }
    }
  } // end if (key === 'ret' || key === 'shader_body')

  const numeric = scalarResult();
  if (
    numeric &&
    applyShaderScalarAliasControl(
      {
        controls,
        expressions,
        shaderEnv,
      },
      key,
      operator,
      numeric,
    )
  ) {
    return true;
  }

  const evaluatedValue = evaluateMilkdropShaderExpression(
    resolvedExpression,
    shaderValueEnv,
    shaderEnv,
  );
  const baseKey = key.split('.')[0] ?? key;
  if (
    baseKey === 'uv' ||
    baseKey === 'ret' ||
    baseKey === 'shader_body' ||
    baseKey === 'tint' ||
    isKnownShaderScalarKey(baseKey)
  ) {
    return false;
  }
  if (!evaluatedValue) {
    return false;
  }
  shaderValueEnv[key] = evaluatedValue;
  shaderExpressionEnv[key] = statement.expression;
  if (isShaderScalarValue(evaluatedValue)) {
    shaderEnv[key] = evaluatedValue.value;
  }
  return true;
}

function applyShaderProgramHeuristicLine({
  key,
  operator,
  rawValue,
  controls,
  expressions,
  shaderEnv,
}: {
  key: string;
  operator: '=' | '+=' | '-=' | '*=' | '/=';
  rawValue: string;
  controls: MilkdropShaderControls;
  expressions: MilkdropShaderControlExpressions;
  shaderEnv: Record<string, number>;
}) {
  const normalizedValue = normalizeShaderSyntax(rawValue)
    .replace(/\s+/gu, '')
    .toLowerCase();
  const numeric = parseShaderScalar(rawValue, shaderEnv);

  if (
    applyShaderHeuristicControlStatement({
      key,
      operator,
      rawValue,
      numeric,
      controls,
      expressions,
      shaderEnv,
    })
  ) {
    return true;
  }

  if (key === 'shader_body' && isIdentityTextureSampleExpression(rawValue)) {
    return true;
  }

  const uvOffset =
    key === 'uv'
      ? operator === '+=' || operator === '-='
        ? parseShaderVec2Constructor(rawValue, shaderEnv)
        : null
      : null;
  if (key === 'uv' && uvOffset) {
    const xSign = operator === '-=' ? -1 : 1;
    const ySign = operator === '-=' ? -1 : 1;
    const nextX = applyShaderControlValue(
      '=',
      controls.offsetX,
      expressions.offsetX,
      uvOffset.value.x * xSign,
      uvOffset.expressions.x,
    );
    const nextY = applyShaderControlValue(
      '=',
      controls.offsetY,
      expressions.offsetY,
      uvOffset.value.y * ySign,
      uvOffset.expressions.y,
    );
    controls.offsetX = nextX.value;
    controls.offsetY = nextY.value;
    expressions.offsetX = nextX.expression;
    expressions.offsetY = nextY.expression;
    shaderEnv.offset_x = nextX.value;
    shaderEnv.offset_y = nextY.value;
    shaderEnv.dx = nextX.value;
    shaderEnv.dy = nextY.value;
    return true;
  }

  const offsetMatch = normalizedValue.match(/^uv([+-])vec2\((.+),(.+)\)$/u);
  if (key === 'uv' && operator === '=' && offsetMatch) {
    const xScalar = parseShaderScalar(offsetMatch[2] ?? '', shaderEnv);
    const yScalar = parseShaderScalar(offsetMatch[3] ?? '', shaderEnv);
    if (!xScalar || !yScalar) {
      return false;
    }
    const xSign = offsetMatch[1] === '-' ? -1 : 1;
    const ySign = offsetMatch[1] === '-' ? -1 : 1;
    const nextX = applyShaderControlValue(
      '=',
      controls.offsetX,
      expressions.offsetX,
      xScalar.value * xSign,
      xScalar.expression,
    );
    const nextY = applyShaderControlValue(
      '=',
      controls.offsetY,
      expressions.offsetY,
      yScalar.value * ySign,
      yScalar.expression,
    );
    controls.offsetX = nextX.value;
    controls.offsetY = nextY.value;
    expressions.offsetX = nextX.expression;
    expressions.offsetY = nextY.expression;
    shaderEnv.offset_x = nextX.value;
    shaderEnv.offset_y = nextY.value;
    shaderEnv.dx = nextX.value;
    shaderEnv.dy = nextY.value;
    return true;
  }

  const uvAffineMatch = normalizedValue.match(
    /^\(uv-0\.5\)([*/])([^+]+)\+0\.5([+-])vec2\((.+),(.+)\)$/u,
  );
  if (key === 'uv' && operator === '=' && uvAffineMatch) {
    const zoomScalar = parseShaderScalar(uvAffineMatch[2] ?? '', shaderEnv);
    const offset = parseShaderVec2List(
      `${uvAffineMatch[4]}, ${uvAffineMatch[5]}`,
      shaderEnv,
    );
    if (!zoomScalar || !offset) {
      return false;
    }
    const offsetSign = uvAffineMatch[3] === '-' ? -1 : 1;
    // `(uv-0.5)*z+0.5` scales the sampling coordinate by z (zoom control 1/z,
    // zoom out for z>1); `(uv-0.5)/z+0.5` scales by 1/z (zoom control z, zoom
    // in for z>1). Mirrors applyMainUvTransformControls' 1/scale convention.
    const zoomValue =
      uvAffineMatch[1] === '*' && zoomScalar.value !== 0
        ? 1 / zoomScalar.value
        : zoomScalar.value;
    const nextZoom = applyShaderControlValue(
      '=',
      controls.zoom,
      expressions.zoom,
      zoomValue,
      zoomScalar.expression,
    );
    const nextX = applyShaderControlValue(
      '=',
      controls.offsetX,
      expressions.offsetX,
      offset.value.x * offsetSign,
      offset.expressions.x,
    );
    const nextY = applyShaderControlValue(
      '=',
      controls.offsetY,
      expressions.offsetY,
      offset.value.y * offsetSign,
      offset.expressions.y,
    );
    controls.zoom = nextZoom.value;
    controls.offsetX = nextX.value;
    controls.offsetY = nextY.value;
    expressions.zoom = nextZoom.expression;
    expressions.offsetX = nextX.expression;
    expressions.offsetY = nextY.expression;
    shaderEnv.zoom = nextZoom.value;
    shaderEnv.scale = nextZoom.value;
    shaderEnv.offset_x = nextX.value;
    shaderEnv.offset_y = nextY.value;
    shaderEnv.dx = nextX.value;
    shaderEnv.dy = nextY.value;
    return true;
  }

  if (key !== 'ret' && key !== 'shader_body') {
    return false;
  }

  if (isIdentityTextureSampleExpression(rawValue)) {
    return true;
  }

  const scaleMatch = normalizedValue.match(
    /^tex2d\(sampler_main,uv\)\.rgb\*(.+)$/u,
  );
  if (scaleMatch) {
    const scalar = parseShaderScalar(scaleMatch[1] ?? '', shaderEnv);
    if (!scalar) {
      return false;
    }
    const channels: Array<'r' | 'g' | 'b'> = ['r', 'g', 'b'];
    channels.forEach((channel) => {
      const next = applyShaderControlValue(
        operator,
        controls.colorScale[channel],
        expressions.colorScale[channel],
        scalar.value,
        scalar.expression,
      );
      controls.colorScale[channel] = next.value;
      expressions.colorScale[channel] = next.expression;
      shaderEnv[channel] = next.value;
    });
    return true;
  }

  const powMatch = normalizedValue.match(
    /^pow\(tex2d\(sampler_main,uv\)\.rgb,vec3\((.+)\)\)$/u,
  );
  if (powMatch) {
    const scalar = parseShaderScalar(powMatch[1] ?? '', shaderEnv);
    if (!scalar || scalar.value === 0) {
      return false;
    }
    const gammaValue = 1 / scalar.value;
    shaderEnv.gammaadj = gammaValue;
    return true;
  }

  const vecScaleMatch = normalizedValue.match(
    /^tex2d\(sampler_main,uv\)\.rgb\*vec3\((.+),(.+),(.+)\)$/u,
  );
  if (vecScaleMatch) {
    const tint = parseShaderTintList(
      `${vecScaleMatch[1]}, ${vecScaleMatch[2]}, ${vecScaleMatch[3]}`,
      shaderEnv,
    );
    if (!tint) {
      return false;
    }
    const nextR = applyShaderControlValue(
      operator,
      controls.colorScale.r,
      expressions.colorScale.r,
      tint.value.r,
      tint.expressions.r,
    );
    const nextG = applyShaderControlValue(
      operator,
      controls.colorScale.g,
      expressions.colorScale.g,
      tint.value.g,
      tint.expressions.g,
    );
    const nextB = applyShaderControlValue(
      operator,
      controls.colorScale.b,
      expressions.colorScale.b,
      tint.value.b,
      tint.expressions.b,
    );
    controls.colorScale = {
      r: nextR.value,
      g: nextG.value,
      b: nextB.value,
    };
    expressions.colorScale = {
      r: nextR.expression,
      g: nextG.expression,
      b: nextB.expression,
    };
    shaderEnv.r = nextR.value;
    shaderEnv.g = nextG.value;
    shaderEnv.b = nextB.value;
    return true;
  }

  const mixPattern = parseShaderSampleMixPattern(rawValue);
  if (mixPattern) {
    const amount = parseShaderScalar(mixPattern.amount, shaderEnv);
    if (!amount) {
      return false;
    }
    const invertLeft = isIdentityTextureSampleExpression(mixPattern.left);
    const invertRight =
      mixPattern.right === '1.0-tex2d(sampler_main,uv).rgb' ||
      mixPattern.right === '1-tex2d(sampler_main,uv).rgb';
    if (invertLeft && invertRight) {
      const next = applyShaderControlValue(
        operator,
        controls.invertBoost,
        expressions.invertBoost,
        amount.value,
        amount.expression,
      );
      controls.invertBoost = next.value;
      expressions.invertBoost = next.expression;
      shaderEnv.invert = next.value;
      return true;
    }

    const solarizeRight =
      mixPattern.right === 'abs(tex2d(sampler_main,uv).rgb-0.5)*1.5' ||
      mixPattern.right === 'abs(tex2d(sampler_main,uv).rgb-vec3(0.5))*1.5';
    if (invertLeft && solarizeRight) {
      const next = applyShaderControlValue(
        operator,
        controls.solarizeBoost,
        expressions.solarizeBoost,
        amount.value,
        amount.expression,
      );
      controls.solarizeBoost = next.value;
      expressions.solarizeBoost = next.expression;
      shaderEnv.solarize = next.value;
      return true;
    }

    const tintVec = parseShaderVec3Constructor(mixPattern.right, shaderEnv);
    if (invertLeft && tintVec) {
      const nextR = applyShaderControlValue(
        operator,
        controls.tint.r,
        expressions.tint.r,
        1 + (tintVec.value.r - 1) * amount.value,
        tintVec.expressions.r,
      );
      const nextG = applyShaderControlValue(
        operator,
        controls.tint.g,
        expressions.tint.g,
        1 + (tintVec.value.g - 1) * amount.value,
        tintVec.expressions.g,
      );
      const nextB = applyShaderControlValue(
        operator,
        controls.tint.b,
        expressions.tint.b,
        1 + (tintVec.value.b - 1) * amount.value,
        tintVec.expressions.b,
      );
      controls.tint = {
        r: nextR.value,
        g: nextG.value,
        b: nextB.value,
      };
      expressions.tint = {
        r: nextR.expression,
        g: nextG.expression,
        b: nextB.expression,
      };
      shaderEnv.tint_r = nextR.value;
      shaderEnv.tint_g = nextG.value;
      shaderEnv.tint_b = nextB.value;
      return true;
    }
  }

  if (
    normalizedValue === '1.0-tex2d(sampler_main,uv).rgb' ||
    normalizedValue === '1-tex2d(sampler_main,uv).rgb'
  ) {
    const next = applyShaderControlValue(
      operator,
      controls.invertBoost,
      expressions.invertBoost,
      1,
      createLiteralExpression(1),
    );
    controls.invertBoost = next.value;
    expressions.invertBoost = next.expression;
    shaderEnv.invert = next.value;
    return true;
  }

  if (
    normalizedValue === 'abs(tex2d(sampler_main,uv).rgb-0.5)*1.5' ||
    normalizedValue === 'abs(tex2d(sampler_main,uv).rgb-vec3(0.5))*1.5'
  ) {
    const next = applyShaderControlValue(
      operator,
      controls.solarizeBoost,
      expressions.solarizeBoost,
      1,
      createLiteralExpression(1),
    );
    controls.solarizeBoost = next.value;
    expressions.solarizeBoost = next.expression;
    shaderEnv.solarize = next.value;
    return true;
  }

  return false;
}

// `extractShaderControls` runs on every frame via the VM's post-effects
// builder, but the text->AST half of it depends only on the shader source,
// which is fixed for the lifetime of a preset. These caches hold that half so
// a preset with pixel-shader sections is tokenised once instead of 60x/sec.
// Only the expression *evaluation* below stays per-frame, since it reads the
// live `env`. Cached statement nodes are frozen before exposure so one
// consumer cannot corrupt every later analysis of the same source.
const MAX_CACHED_SHADER_SOURCES = 64;
const MAX_CACHED_SHADER_LINES = 4096;

type ShaderSourcePrep = {
  nativeShaderBody: string | null;
  normalized: string[];
};

const shaderSourcePrepCache = new Map<string, ShaderSourcePrep>();
const shaderStatementCache = new Map<string, MilkdropShaderStatement | null>();

function freezeCachedValue<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  for (const nestedValue of Object.values(value)) {
    freezeCachedValue(nestedValue);
  }
  return Object.freeze(value);
}

function evictOldest(cache: Map<string, unknown>, limit: number) {
  while (cache.size > limit) {
    const oldest = cache.keys().next();
    if (oldest.done) {
      return;
    }
    cache.delete(oldest.value);
  }
}

function prepareShaderSource(shaderText: string): ShaderSourcePrep {
  // The branch desugar is a session flag, and a prepared source is only valid
  // for the setting it was prepared under, so the setting is part of the key
  // rather than something a flag flip has to remember to invalidate.
  const cacheKey = `${isShaderBranchDesugarEnabled() ? '1' : '0'}\u0000${shaderText}`;
  const cached = shaderSourcePrepCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const nativeShaderBody = extractNativeShaderBody(shaderText);
  // Branches have no place in the statement model, so a body that branches
  // used to be unparseable — WebGPU fell back to uniform-only controls while
  // WebGL ran the raw GLSL. Flattening `if`/`else` into masked assignments
  // first keeps those presets on the direct path; the raw GLSL WebGL executes
  // is extracted from the original text and is untouched by this.
  const inlinedBody = nativeShaderBody
    ? inlineShaderHelpers(nativeShaderBody)
    : null;
  const statementBody = inlinedBody
    ? (desugarShaderBranches(inlinedBody) ?? inlinedBody)
    : null;
  const prep: ShaderSourcePrep = {
    nativeShaderBody,
    normalized: statementBody
      ? statementBody
          .split(/;\n?/u)
          .map((line) =>
            line
              .replace(/\/\/.*$/u, '')
              .replace(/\n/g, ' ')
              .replace(/\s+/g, ' ')
              .trim(),
          )
          .filter(Boolean)
      : shaderText
          .split(/[\r\n;]+/u)
          .map((line) => line.replace(/\/\/.*$/u, '').trim())
          .filter(Boolean),
  };
  shaderSourcePrepCache.set(cacheKey, prep);
  evictOldest(shaderSourcePrepCache, MAX_CACHED_SHADER_SOURCES);
  return prep;
}

function parseShaderStatementCached(line: string) {
  if (shaderStatementCache.has(line)) {
    return shaderStatementCache.get(line) ?? null;
  }
  const parsed = freezeCachedValue(parseMilkdropShaderStatement(line));
  shaderStatementCache.set(line, parsed);
  evictOldest(shaderStatementCache, MAX_CACHED_SHADER_LINES);
  return parsed;
}

export function clearShaderAnalysisCaches() {
  shaderSourcePrepCache.clear();
  shaderStatementCache.clear();
}

const MATRIX_DECLARATION_PATTERN =
  /^(?:const\s+)?(mat[234])\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/u;

/** A bare type declaration with no initializer: `mat3 a`, `vec3 ret_1`, `float x`, etc. */
const BARE_TYPED_DECLARATION_PATTERN =
  /^(mat[234]|vec[234]|float[234]|float|int|bool)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*$/u;

type MatrixLocalKind = 'mat2' | 'mat3' | 'mat4';

function isVectorOrMatrixKind(kind: string): boolean {
  return /^(?:vec|mat|float)[234]$/u.test(kind);
}

/** Names declared `mat2`/`mat3`/`mat4` anywhere in this body, by size. */
function collectMatrixLocals(lines: string[]): Map<string, MatrixLocalKind> {
  const locals = new Map<string, MatrixLocalKind>();
  for (const line of lines) {
    const match = line.match(MATRIX_DECLARATION_PATTERN);
    if (!match) {
      continue;
    }
    const kind = match[1] as MatrixLocalKind;
    for (const name of (match[2] ?? '').split(',')) {
      locals.set(name.trim(), kind);
    }
  }
  return locals;
}

/** `0`, `1u`, `int(2)`, `uint(0)` — the index shapes the executor resolves. */
const LITERAL_MATRIX_INDEX_PATTERN = /^(?:u?int\s*\(\s*)?\d+u?\s*\)?$/iu;

/**
 * True for an assignment that writes one element of a matrix local at an
 * index the WebGPU node executor cannot resolve — `M[i] = v` where `i` is a
 * loop variable or any other runtime expression. The executor keeps a matrix
 * as its column vectors and turns `M[int(0)].x = s` into a swizzle write on
 * column 0, which needs the column to be known when the node graph is built.
 * The statement grammar parses the runtime-index form too, but only the
 * raw-GLSL backend can execute it, so it is recorded as unparsed and the
 * preset falls back to WebGL for that body.
 *
 * Literal-index writes on every matrix size run directly: mat2 is packed as a
 * vec4 of its columns, mat3/mat4 carry their columns explicitly (see
 * shaderMatrix in feedback-manager-webgpu-shader-values.ts). Every matrix element write
 * in the bundled corpus — 180 of them, all `M[i].c = qNN` on a mat3 — uses a
 * literal index.
 */
function isUnexecutableMatrixElementAssignment(
  target: string,
  matrixLocals: Map<string, MatrixLocalKind>,
): boolean {
  const bracket = target.indexOf('[');
  if (bracket <= 0) {
    return false;
  }
  if (!matrixLocals.has(target.slice(0, bracket).trim())) {
    return false;
  }
  const close = target.indexOf(']', bracket);
  const index = target.slice(bracket + 1, close < 0 ? undefined : close).trim();
  return !LITERAL_MATRIX_INDEX_PATTERN.test(index);
}

const NON_SCALAR_SHADER_CONTROL_KEYS = new Set([
  'tint',
  'texture_source',
  'texture_mode',
  'warp_texture_source',
]);

export function extractShaderControls(
  shaderText: string | null,
  env: Record<string, number> = DEFAULT_MILKDROP_STATE,
) {
  if (!shaderText) {
    return {
      controls: createDefaultShaderControls(),
      expressions: createDefaultShaderControlExpressions(),
      unsupportedLines: [],
      supported: false,
      statements: [],
      directProgramStatements: [],
      directProgramLines: [],
      directProgramRequired: false,
      hasNativeBody: false,
      nativeBodyUnparsedLines: [],
    };
  }

  const { nativeShaderBody, normalized } = prepareShaderSource(shaderText);

  const controls = createDefaultShaderControls();
  const expressions = createDefaultShaderControlExpressions();
  const shaderEnv: Record<string, number> = {
    ...env,
    ...controls.colorScale,
    tint_r: controls.tint.r,
    tint_g: controls.tint.g,
    tint_b: controls.tint.b,
  };
  const shaderValueEnv: ShaderRuntimeEnv = {
    uv: {
      kind: 'vec2',
      value: [0, 0],
    },
  };
  const shaderExpressionEnv: ShaderExpressionEnv = {};
  const unsupportedLines: string[] = [];
  const statements: MilkdropShaderStatement[] = [];
  const directProgramStatements: MilkdropShaderStatement[] = [];
  const directProgramLines: string[] = [];
  let directProgramRequired = false;
  // Names the body declares for itself (`float3 dx = …`). A declaration makes
  // the name a shader local, so when it collides with a per-frame control
  // name (dx, dy, zoom, rot, r/g/b) its statements go to the direct program
  // and not to the controls. Consuming them as controls dropped the local
  // from the program, and every later `dx.y` read the scalar offsetX uniform
  // instead: a "scalar swizzle" compile error on WebGL, ~70 presets. Other
  // declared locals keep the normal path, which also tracks their values
  // for control expressions that read them.
  const declaredLocalNames = new Set<string>();
  // Scalars a .milk body declares under a control's name (`float r = 2;`).
  // The control dialect still reads them, so the uniform-only stand-in keeps
  // working where the shader cannot run, but their statements also go to the
  // direct program: kept out of it, every later `* r` read the colorScale.r
  // control instead of the local, and was right only while that control
  // happened to hold 2 (9 cotc presets).
  const dialectScalarLocals = new Set<string>();

  // When processing a native shader_body, parse failures don't make the
  // raw GLSL invalid — WebGL can still execute it. Unparseable lines only
  // affect whether the WebGPU TSL path can do direct execution. Track them
  // separately so unsupportedLines stays clean for native bodies.
  const nativeBodyUnparsedLines: string[] = [];
  const trackUnsupported = (line: string) => {
    if (nativeShaderBody) {
      nativeBodyUnparsedLines.push(line);
    } else {
      unsupportedLines.push(line);
    }
  };

  const matrixLocals = collectMatrixLocals(normalized);
  // The split form of the same declaration — `float3 dx, dy;` above
  // shader_body, `dx = …` below — never reaches the parsed-declaration check
  // further down, because the bare line is not a statement. Collected up
  // front so every later write to the name is already known to be a local.
  for (const line of normalized) {
    const bare = line.match(BARE_TYPED_DECLARATION_PATTERN);
    if (bare && (nativeShaderBody || isVectorOrMatrixKind(bare[1] ?? ''))) {
      for (const name of (bare[2] ?? '').split(',')) {
        declaredLocalNames.add(name.trim().toLowerCase());
      }
    }
  }

  let supportedLineCount = 0;
  normalized.forEach((line) => {
    const parsedStatement = parseShaderStatementCached(line);
    if (parsedStatement) {
      if (
        isUnexecutableMatrixElementAssignment(
          parsedStatement.target,
          matrixLocals,
        )
      ) {
        // The statement parser accepts `tmpvar_1[i] = v` for any index
        // expression, but the WebGPU node executor can only write a column
        // it can name at graph-build time. Recording the runtime-index form
        // as unparsed is what keeps the preset honest: WebGL still runs the
        // raw GLSL, which handles the write fine, and WebGPU drops back to
        // the uniform-only approximation instead of silently losing the
        // statement. (Before matrices had a representation at all, a body
        // full of mat3 element writes — martin-city-of-shadows — compiled to
        // a 44641-member WGSL uniform struct and took the GPU process down;
        // that is the failure this gate originally existed to stop.)
        trackUnsupported(line);
        return;
      }
      statements.push(parsedStatement);
      const localBaseName =
        parsedStatement.target.toLowerCase().split('.')[0] ?? '';
      // A vector or matrix declaration is always a local: controls are
      // scalars. A scalar declaration is a local only inside shader_body —
      // in the control dialect `float dx = 0.02; dx += …` is how an author
      // sets the dx control. (The compiler strips shader_body from preset
      // text before this point, so for .milk shaders the type is what
      // decides: `float3 dx` is caught, `float zoom = …` is not.)
      const declaration = parsedStatement.declaration;
      if (declaration !== null) {
        if (nativeShaderBody || /^(?:vec|mat)[234]$/u.test(declaration)) {
          declaredLocalNames.add(localBaseName);
        } else {
          dialectScalarLocals.add(localBaseName);
        }
      }
      const isDialectScalarLocal = dialectScalarLocals.has(localBaseName);
      if (
        declaredLocalNames.has(localBaseName) &&
        !shouldRetainDirectProgramContextStatement(localBaseName)
      ) {
        // Still evaluated, so later control expressions that read the local
        // (`ret = tex * scale` deriving colorScale from `vec3 scale`) see its
        // value — but into throwaway control objects, because a local never
        // writes the per-frame control it happens to share a name with.
        applyShaderAstStatement({
          statement: parsedStatement,
          controls: createDefaultShaderControls(),
          expressions: createDefaultShaderControlExpressions(),
          shaderEnv,
          shaderValueEnv,
          shaderExpressionEnv,
          hasNativeBody: Boolean(nativeShaderBody),
        });
        directProgramStatements.push(parsedStatement);
        directProgramLines.push(line);
        supportedLineCount += 1;
        return;
      }
      const requiresDirectProgram = shouldEmitDirectProgramStatement(
        parsedStatement.target,
      );
      const retainsDirectProgramContext =
        shouldRetainDirectProgramContextStatement(parsedStatement.target);
      const prefersDirectProgram = shouldPreferDirectProgramExecution(
        parsedStatement.target,
        parsedStatement.expression,
      );
      const pushDirectProgramStatement = () => {
        directProgramStatements.push(parsedStatement);
        directProgramLines.push(line);
        if (prefersDirectProgram || requiresDirectProgram) {
          directProgramRequired = true;
        }
      };
      if (
        applyShaderAstStatement({
          statement: parsedStatement,
          controls,
          expressions,
          shaderEnv,
          shaderValueEnv,
          shaderExpressionEnv,
          hasNativeBody: Boolean(nativeShaderBody),
        })
      ) {
        if (
          retainsDirectProgramContext ||
          prefersDirectProgram ||
          isDialectScalarLocal ||
          shouldEmitDirectProgramStatement(parsedStatement.target)
        ) {
          pushDirectProgramStatement();
        }
        supportedLineCount += 1;
        return;
      }
      if (
        applyShaderProgramHeuristicLine({
          key: parsedStatement.target.toLowerCase(),
          operator: parsedStatement.operator,
          rawValue: parsedStatement.rawValue,
          controls,
          expressions,
          shaderEnv,
        })
      ) {
        if (
          prefersDirectProgram ||
          requiresDirectProgram ||
          isDialectScalarLocal
        ) {
          pushDirectProgramStatement();
        }
        supportedLineCount += 1;
        return;
      }
      if (
        isUnsupportedParsedShaderStatement({
          statement: parsedStatement,
          shaderEnv,
          shaderValueEnv,
          shaderExpressionEnv,
        })
      ) {
        trackUnsupported(line);
        return;
      }
      if (requiresDirectProgram) {
        pushDirectProgramStatement();
        directProgramRequired = true;
        supportedLineCount += 1;
        return;
      }
      if (retainsDirectProgramContext || isDialectScalarLocal) {
        pushDirectProgramStatement();
        supportedLineCount += 1;
        return;
      }
      supportedLineCount += 1;
      return;
    }

    const fallbackAssignment = line.match(
      /^(?:(?:const|float|vec2|vec3|float2|float3)\s+)?([a-z_][a-z0-9_]*)\s*(=|\+=|-=|\*=|\/=)\s*(.+)$/iu,
    );
    if (!fallbackAssignment) {
      // A bare typed declaration (`mat3 tmpvar_1`, `vec3 ret_1`) has to leave a
      // statement behind. For matrices, its element writes come next
      // (`tmpvar_1[int(0)].x = q20`), and the WebGPU node executor needs to
      // know the matrix's size before the first of those to pick the right column
      // layout. For vectors, uninitialized reads (like `mix(ret_1, ...)`) or
      // swizzle writes must not be misidentified as unbound per-frame scalar
      // registers. Seeding `tmpvar_1 = kind(0.0)` or `ret_1 = vec3(0.0)` gives
      // them their declared types and initial values.
      // Translated (non-native) bodies seed vectors and matrices too: the
      // declared width is otherwise lost, and the hoister and emitter guess
      // it from the first write — `float2 fraction;` then
      // `fraction = float2(…)/(…)` was hoisted as a float (23 corpus stages).
      const bareDeclaration = line.match(BARE_TYPED_DECLARATION_PATTERN);
      const typedDeclaration =
        bareDeclaration &&
        (nativeShaderBody || isVectorOrMatrixKind(bareDeclaration[1] ?? ''))
          ? bareDeclaration
          : null;
      if (typedDeclaration) {
        const rawKind = typedDeclaration[1] ?? 'float';
        const kind =
          rawKind.startsWith('float') && rawKind.length === 6
            ? `vec${rawKind.slice(5)}`
            : rawKind;
        for (const name of (typedDeclaration[2] ?? '').split(',')) {
          const seeded =
            kind === 'float' || kind === 'int' || kind === 'bool'
              ? `${name.trim()} = 0.0`
              : `${name.trim()} = ${kind}(0.0)`;
          const seededStatement = parseShaderStatementCached(seeded);
          if (seededStatement) {
            // Both lists, so the direct program still covers every parsed
            // statement: ir.ts reads a length mismatch between them as "the
            // direct program is partial, keep the control fallback".
            statements.push(seededStatement);
            directProgramStatements.push(seededStatement);
            directProgramLines.push(seeded);
          }
        }
        return;
      }
      // Pure GLSL declarations (e.g. `vec2 tmpvar_1`, `vec4 tmpvar_2`) carry
      // no executable logic — silently skip them instead of marking them
      // unsupported. This lets native shader_body lines flow through the
      // statement parser so the WebGPU TSL path can execute them.
      if (
        /^(?:float|int|bool|vec[234]|mat[234]|float2|float3|float4)\s+[a-z_]\w*(?:\s*,\s*[a-z_]\w*)*\s*$/iu.test(
          line,
        )
      ) {
        return;
      }
      // Bare declaration tails (e.g. `vec2 tmpvar_2;` split such that the type
      // was consumed by a prior statement) carry no executable logic.
      if (/^[a-z_]\w*\s*$/u.test(line)) {
        return;
      }
      // Control-flow lines (if/else/braces) don't translate to the TSL
      // statement model — branching is unsupported, and the parser splits the
      // body on `;` so an `if (...) { stmt` segment swallows the branch body
      // into the structural line. Record them so native bodies are classified
      // as not WebGPU-direct-executable and fall back to WebGL's raw GLSL
      // instead of silently dropping the branch statements.
      if (
        /^\}\s*(?:else\s*\{.*)?$/u.test(line) ||
        /^if\s*\(.*\)\s*\{.*$/u.test(line) ||
        /^else\s*\{.*$/u.test(line)
      ) {
        if (nativeShaderBody) {
          nativeBodyUnparsedLines.push(line);
        } else {
          trackUnsupported(line);
        }
        return;
      }
      // For native shader bodies, parse failures don't invalidate the raw
      // GLSL — they only mean the TSL path can't execute that line. Track
      // separately so WebGL keeps direct execution via rawGlsl.
      if (nativeShaderBody) {
        nativeBodyUnparsedLines.push(line);
        return;
      }
      trackUnsupported(line);
      return;
    }
    const key = fallbackAssignment[1]?.toLowerCase() ?? '';
    const operator =
      (fallbackAssignment[2] as '=' | '+=' | '-=' | '*=' | '/=') ?? '=';
    const rawValue = fallbackAssignment[3]?.trim() ?? '';

    if (
      applyShaderProgramHeuristicLine({
        key,
        operator,
        rawValue,
        controls,
        expressions,
        shaderEnv,
      })
    ) {
      supportedLineCount += 1;
      return;
    }
    const numeric = parseShaderScalar(rawValue, shaderEnv);
    if (
      !isKnownShaderScalarKey(key) &&
      !NON_SCALAR_SHADER_CONTROL_KEYS.has(key)
    ) {
      if (numeric !== null) {
        const currentValue = shaderEnv[key] ?? 0;
        const next = applyShaderExpressionOperator(
          operator,
          currentValue,
          null,
          numeric.value,
          numeric.expression,
        );
        shaderEnv[key] = next.value;
        supportedLineCount += 1;
        return;
      }
      if (parsedStatement) {
        directProgramStatements.push(parsedStatement);
        directProgramLines.push(line);
        return;
      }
      trackUnsupported(line);
      return;
    }
    switch (key) {
      case 'tint': {
        const tint = parseShaderTintList(rawValue, shaderEnv);
        if (tint) {
          const nextR = applyShaderExpressionOperator(
            operator,
            controls.tint.r,
            expressions.tint.r,
            tint.value.r,
            tint.expressions.r,
          );
          const nextG = applyShaderExpressionOperator(
            operator,
            controls.tint.g,
            expressions.tint.g,
            tint.value.g,
            tint.expressions.g,
          );
          const nextB = applyShaderExpressionOperator(
            operator,
            controls.tint.b,
            expressions.tint.b,
            tint.value.b,
            tint.expressions.b,
          );
          controls.tint = {
            r: nextR.value,
            g: nextG.value,
            b: nextB.value,
          };
          expressions.tint = {
            r: nextR.expression,
            g: nextG.expression,
            b: nextB.expression,
          };
          shaderEnv.tint_r = nextR.value;
          shaderEnv.tint_g = nextG.value;
          shaderEnv.tint_b = nextB.value;
          supportedLineCount += 1;
          return;
        }
        break;
      }
    }
    trackUnsupported(line);
  });

  return {
    controls,
    expressions,
    unsupportedLines,
    supported:
      supportedLineCount > 0 &&
      unsupportedLines.length === 0 &&
      !directProgramRequired,
    statements,
    directProgramStatements,
    directProgramLines,
    directProgramRequired,
    hasNativeBody: Boolean(nativeShaderBody),
    nativeBodyUnparsedLines,
  };
}

export function evaluateMilkdropShaderControlProgram({
  warp,
  comp,
  env,
}: {
  warp: string | null;
  comp: string | null;
  env: Record<string, number>;
}) {
  const warpAnalysis = extractShaderControls(warp, env);
  const compAnalysis = extractShaderControls(comp, env);
  return mergeShaderControlAnalysis(warpAnalysis, compAnalysis).controls;
}
