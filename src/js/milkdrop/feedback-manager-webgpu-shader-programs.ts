/**
 * Runs a preset's shader statements and per-pixel equations into TSL nodes, and
 * applies its warp and comp programs.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { collectTargetWidths } from 'milkdrop-toolchain/src/compiler/shader-analysis-glsl.ts';
import { TSL } from 'three/webgpu';
import { createLogger } from '../core/logger.ts';
import {
  getShaderEnvValue,
  type ShaderNodeEnv,
  setShaderEnvValue,
} from './feedback-manager-webgpu-shader-env.ts';
import {
  compileShaderExpressionNode,
  screenSampleUvNode,
} from './feedback-manager-webgpu-shader-expressions.ts';
import {
  applyShaderBinaryNode,
  buildDirectShaderSwizzleValue,
  coerceShaderValue,
  coerceToShaderMatrix,
  type DirectShaderSwizzleComponent,
  getDirectShaderSwizzleComponentNode,
  isShaderMatrixKind,
  MATRIX_COMPONENT_INDEX,
  makeShaderValue,
  parseShaderIndex,
  resolveShaderSwizzle,
  type ShaderNodeValue,
  setMat2Column,
  setMat2Component,
  setMatrixColumn,
  setMatrixComponent,
  shaderFloat,
  shaderMat2Column,
  shaderMatrixColumn,
  shaderMatrixSize,
  shaderValueFromNode,
} from './feedback-manager-webgpu-shader-values.ts';
import type {
  MilkdropFeedbackCompositeState,
  MilkdropShaderProgramPayload,
  MilkdropShaderStatement,
} from './types';

const { atan, float, length, uv, vec2, vec3, vec4 } = TSL;

const tslLog = createLogger('MilkdropTSL');

function assignShaderTarget(
  env: ShaderNodeEnv,
  statement: MilkdropShaderStatement,
  value: ShaderNodeValue,
) {
  const rawTarget = statement.target.toLowerCase();
  const target =
    rawTarget === 'return' ? (env.values.has('ret') ? 'ret' : 'uv') : rawTarget;
  const segments = target.split('.');
  const baseKey = segments[0] ?? target;

  // Matrix column writes (`M[int(0)] = ...`, `M[1u].x = ...`) build up a
  // matrix column-by-column; treat them as component writes into the stored
  // columns instead of opaque per-index env keys.
  const indexedMatch = /^([a-z_][a-z0-9_]*)\[([^\]]+)\]$/i.exec(
    segments[0] ?? '',
  );
  const matrixName = indexedMatch?.[1] ?? null;
  const matrixValue = matrixName
    ? getShaderEnvValue(env, matrixName, { bindPerFrameVariable: false })
    : null;
  // The matrix's size comes from the value already in the env: shader
  // analysis seeds every bare `matN name;` declaration with `name =
  // matN(0.0)`, so the first element write finds the right kind waiting. A
  // write with nothing seeded is treated as the mat2 it always was.
  const matrixKind =
    matrixValue && isShaderMatrixKind(matrixValue.kind)
      ? matrixValue.kind
      : 'mat2';
  const matrixIndex = indexedMatch ? parseShaderIndex(indexedMatch[2]) : null;
  if (
    indexedMatch &&
    (matrixIndex === null || matrixIndex >= shaderMatrixSize(matrixKind))
  ) {
    return;
  }
  const indexedComponent =
    indexedMatch && segments.length > 1
      ? (() => {
          const property = segments[1]?.toLowerCase();
          return property && property.length === 1
            ? MATRIX_COMPONENT_INDEX[property]
            : undefined;
        })()
      : undefined;
  if (
    indexedMatch &&
    segments.length > 1 &&
    (indexedComponent === undefined ||
      indexedComponent >= shaderMatrixSize(matrixKind))
  ) {
    return;
  }

  // A write never binds a per-frame register: the base lookup is only for
  // compound assignment and swizzle writes into an existing value. For an
  // indexed target the previous value is the column, or the component of
  // it, read out of the stored matrix — `M[0] += v` has to add to the
  // column, not replace it, and the env holds the matrix under `M`, not
  // `M[0]`.
  const baseValue = indexedMatch
    ? matrixValue && matrixIndex !== null
      ? (() => {
          const column =
            matrixKind === 'mat2'
              ? shaderMat2Column(matrixValue, matrixIndex)
              : shaderMatrixColumn(
                  coerceToShaderMatrix(matrixValue, matrixKind),
                  matrixIndex,
                );
          return indexedComponent === undefined
            ? column
            : buildDirectShaderSwizzleValue(
                column,
                (['x', 'y', 'z', 'w'] as const)[indexedComponent] ?? 'x',
              );
        })()
      : null
    : getShaderEnvValue(env, baseKey, { bindPerFrameVariable: false });
  // `uv.y *= 0.38` works on the component, not on the whole vector: the
  // product of the vector would put uv.x * 0.38 in uv.y.
  const operand =
    baseValue && !indexedMatch && segments.length > 1
      ? buildDirectShaderSwizzleValue(baseValue, segments[1] ?? '')
      : baseValue;
  const nextValue =
    statement.operator === '=' || !operand
      ? value
      : applyShaderBinaryNode(
          statement.operator.slice(0, -1) as '+' | '-' | '*' | '/',
          operand,
          value,
        );

  if (indexedMatch && matrixName && matrixIndex !== null) {
    const index = matrixIndex;
    if (segments.length === 1) {
      setShaderEnvValue(
        env,
        matrixName,
        matrixKind === 'mat2'
          ? setMat2Column(matrixValue, index, nextValue)
          : setMatrixColumn(matrixKind, matrixValue, index, nextValue),
      );
      return;
    }
    const component = indexedComponent as number;
    setShaderEnvValue(
      env,
      matrixName,
      matrixKind === 'mat2'
        ? setMat2Component(
            matrixValue,
            index,
            component === 0 ? 'x' : 'y',
            nextValue,
          )
        : setMatrixComponent(
            matrixKind,
            matrixValue,
            index,
            component,
            nextValue,
          ),
    );
    return;
  }

  if (segments.length === 1) {
    setShaderEnvValue(env, baseKey, nextValue);
    return;
  }

  const property = segments[1]?.toLowerCase();
  if (!property) {
    return;
  }

  // A swizzle assignment can target a variable that only has a bare
  // declaration (`vec2 tmpvar_2;` — no initializer). The declaration carries
  // no executable value, so without materializing the vector here the
  // assignment is dropped and every dependent statement cascades into a null
  // expression. Size the zero vector from the swizzle: w → vec4, z → vec3,
  // otherwise vec2.
  const requiredKind = resolveSwizzleAssignmentKind(property);
  if (!requiredKind) {
    return;
  }
  let base = baseValue;
  if (!base) {
    base = shaderValueFromNode(
      requiredKind === 'vec4'
        ? vec4(0, 0, 0, 0)
        : requiredKind === 'vec3'
          ? vec3(0, 0, 0)
          : vec2(0, 0),
      requiredKind,
    );
  }

  if (base.kind === 'scalar') {
    return;
  }

  // A vector built up component-by-component can outgrow its first swizzle
  // (`.xy` then `.z`); take the union of both sizes so the later component
  // isn't dropped.
  const effectiveKind =
    base.kind === 'vec4' || requiredKind === 'vec4'
      ? 'vec4'
      : base.kind === 'vec3' || requiredKind === 'vec3'
        ? 'vec3'
        : 'vec2';

  const swizzle = resolveShaderSwizzle(effectiveKind, property);
  if (!swizzle) {
    return;
  }
  if (new Set(swizzle.components).size !== swizzle.components.length) {
    return;
  }
  const parent = coerceShaderValue(base, effectiveKind).node.toVar();
  const assignedValue = coerceShaderValue(nextValue, swizzle.kind);
  swizzle.components.forEach((component, index) => {
    const targetNode =
      component === 'x'
        ? parent.x
        : component === 'y'
          ? parent.y
          : component === 'z'
            ? parent.z
            : parent.w;
    const sourceNode =
      swizzle.kind === 'scalar'
        ? assignedValue.node
        : getDirectShaderSwizzleComponentNode(
            assignedValue,
            (['x', 'y', 'z', 'w'][index] ??
              'x') as DirectShaderSwizzleComponent,
          );
    targetNode.assign(sourceNode);
  });
  setShaderEnvValue(env, baseKey, shaderValueFromNode(parent, effectiveKind));
}

/**
 * Vector size implied by a swizzle-assignment property. `w`/`a` need a vec4,
 * `z`/`b` need at least a vec3, everything else fits in a vec2.
 */
function resolveSwizzleAssignmentKind(
  property: string,
): 'vec2' | 'vec3' | 'vec4' | null {
  const normalized = property.toLowerCase();
  if (
    normalized.length === 0 ||
    [...normalized].some((entry) => !'xyzwabrg'.includes(entry))
  ) {
    return null;
  }
  if ([...normalized].some((entry) => entry === 'w' || entry === 'a')) {
    return 'vec4';
  }
  if ([...normalized].some((entry) => entry === 'z' || entry === 'b')) {
    return 'vec3';
  }
  return 'vec2';
}

/**
 * Execute a direct shader program statement by statement against `env`,
 * building the TSL node for each right-hand side and assigning it to the
 * statement's target. Exported for the headless executor tests: they run a
 * body through this and inspect the value kinds the env ends up holding.
 */
export function runShaderProgram(
  statements: MilkdropShaderStatement[],
  env: ShaderNodeEnv,
) {
  const widths = resolveTargetWidths(statements);
  const unresolved = new Set<string>();
  const programEnv: ShaderNodeEnv = { ...env, unresolvedNames: unresolved };
  const dropped: string[] = [];
  statements.forEach((statement) => {
    unresolved.clear();
    const value = compileShaderExpressionNode(statement.expression, programEnv);
    if (!value) {
      const names = [...unresolved].filter((name) => !name.endsWith('tex'));
      dropped.push(
        names.length > 0
          ? `${statement.target} (unresolved: ${names.join(', ')})`
          : statement.target,
      );
      return;
    }
    assignShaderTarget(
      env,
      statement,
      fitValueToTarget(value, widths.get(statement.target)),
    );
  });
  // A skipped statement can take the whole picture with it: a warp body that
  // loses its `ret` line repeats the last frame until it is flat black or
  // white. Runs once per node-graph build, like the per-pixel warning below.
  if (dropped.length > 0) {
    tslLog.warn(
      `Dropped ${dropped.length}/${statements.length} shader statement(s): ${dropped.join('; ')}`,
    );
  }
}

/**
 * The width of every variable a program writes. On top of what the GLSL
 * emitter can prove, a first write of a plain number is a float: the compiler
 * seeds each bare `float n1, n2;` declaration that way, and without it
 * `n1 = GetPixel(uv)` would turn the float into a vec3.
 */
function resolveTargetWidths(statements: MilkdropShaderStatement[]) {
  const widths = collectTargetWidths(statements);
  const seen = new Set<string>();
  for (const { target, operator, expression } of statements) {
    const name = target.split('.')[0] ?? target;
    if (
      !seen.has(name) &&
      name === target &&
      !widths.has(name) &&
      operator === '=' &&
      expression.type === 'literal'
    ) {
      widths.set(name, 1);
    }
    seen.add(name);
  }
  return widths;
}

const TARGET_KINDS = ['scalar', 'vec2', 'vec3', 'vec4'] as const;

/**
 * HLSL fits a value to the variable it is written to: `ret = lum(ret)` is
 * grey in all three channels, `float b = GetBlur1(uv)` keeps the first
 * component. WebGL gets the same from the vecN(...)/milkdropScalar(...)
 * wrappers generateGlslFromShaderStatements writes around each assignment.
 */
function fitValueToTarget(
  value: ShaderNodeValue,
  width: 1 | 2 | 3 | 4 | undefined,
): ShaderNodeValue {
  return width === undefined || isShaderMatrixKind(value.kind)
    ? value
    : coerceShaderValue(value, TARGET_KINDS[width - 1] ?? 'scalar');
}

export function runPerPixelProgram(
  statements: NonNullable<
    MilkdropFeedbackCompositeState['perPixelPrograms']
  >['statements'],
  env: ShaderNodeEnv,
) {
  // Collect rather than throw: a statement whose RHS cannot compile is
  // skipped, which is the right fallback — but it has to be visible. Before
  // this, an unbound name nulled the expression, the statement evaporated,
  // and the preset rendered with a silently different warp. 922 bundled
  // presets lost their rad/ang-driven per-pixel warp that way and no log
  // line existed to say so. This runs once per node-graph build (per preset
  // compile), not per frame, so logging here is cheap.
  if (!env.unresolvedNames) {
    env.unresolvedNames = new Set<string>();
  }
  const unresolved = env.unresolvedNames;
  const dropped: string[] = [];
  statements.forEach((statement) => {
    unresolved.clear();
    const value = compileShaderExpressionNode(statement.expression, env);
    if (value) {
      setShaderEnvValue(env, statement.target, value);
    } else {
      dropped.push(
        unresolved.size > 0
          ? `${statement.target} (unresolved: ${[...unresolved].join(', ')})`
          : statement.target,
      );
    }
  });
  if (dropped.length > 0) {
    tslLog.warn(
      `Dropped ${dropped.length}/${statements.length} per-pixel statement(s): ${dropped.join('; ')}`,
    );
  }
}

/**
 * Bind the stage uv and the rad/ang helpers the WebGL warp/composite templates
 * precompute from it. Shader bodies reference rad/ang as ambient values, so
 * without them statements like `(0.02 / (rad + 0.02))` silently drop.
 */
/** The same point with v counted from the other edge. */
function flipV(uvNode: any) {
  return vec2(uvNode.x, float(1).sub(uvNode.y));
}

/**
 * The environment a preset's warp or comp body runs in.
 *
 * MilkDrop's shader coordinates run down the screen: uv.y is 0 at the top,
 * and v = 0 is the top row of every texture. Everything outside the body
 * counts up from the bottom, so the body gets a flipped `uv` and `uv_orig`,
 * and each of its texture reads flips back. The WebGL templates do the same
 * through MILKDROP_PRESET_TEXTURE_HELPERS (feedback-shader-library.ts).
 */
function createPresetStageEnv(
  env: ShaderNodeEnv,
  uvNode: any,
  sampleMainNode?: (uvNode: any) => any,
): ShaderNodeEnv {
  const stageEnv: ShaderNodeEnv = {
    ...env,
    values: new Map(env.values),
    sampleMainNode:
      sampleMainNode && ((coord: any) => sampleMainNode(flipV(coord))),
    sampleUvNode: ((coord: any, wrap: any) =>
      env.sampleUvNode(flipV(coord), wrap)) as ShaderNodeEnv['sampleUvNode'],
    sampleUploadedUvNode: (coord: any, wrap: any) =>
      screenSampleUvNode(flipV(coord), wrap),
    sampleAuxTextureNode: {
      ...env.sampleAuxTextureNode,
      sampleStatic: (source, dimension, coord, sliceZ) =>
        env.sampleAuxTextureNode.sampleStatic(
          source,
          dimension,
          // Noise volumes have no top row to agree about.
          dimension === '3d' ? coord : flipV(coord),
          sliceZ,
        ),
    },
  };
  setShaderStageUvGeometry(stageEnv, flipV(uvNode).toVar());
  return stageEnv;
}

function setShaderStageUvGeometry(env: ShaderNodeEnv, uvNode: any) {
  setShaderEnvValue(env, 'uv', makeShaderValue('vec2', uvNode));
  // The un-transformed screen uv. Converted Butterchurn bodies call it vUv by
  // the time they get here; bodies in MilkDrop's own HLSL still say uv_orig.
  const screenUv = makeShaderValue('vec2', flipV(uv()));
  setShaderEnvValue(env, 'vuv', screenUv);
  setShaderEnvValue(env, 'uv_orig', screenUv);
  const centered = uvNode.sub(0.5);
  setShaderEnvValue(
    env,
    'rad',
    shaderFloat(
      length(
        vec2(
          centered.x.mul(env.uniforms.aspect.x),
          centered.y.mul(env.uniforms.aspect.y),
        ),
      ).mul(2.0),
    ),
  );
  setShaderEnvValue(env, 'ang', shaderFloat(atan(centered.y, centered.x)));
}

/** The meshx/meshy a preset reads where nothing sets a mesh (vm/shared.ts). */
const PER_PIXEL_MESH_SIZE = 48;

/**
 * Seed the four geometry inputs MilkDrop hands every warp-mesh vertex before
 * running the per-pixel block, in MilkDrop's own coordinate space.
 *
 * On WebGPU there is no CPU warp mesh at all -- vm.ts takes the procedural
 * mesh descriptor, buildMeshField returns zero points and setWarpField only
 * exists on the WebGL manager -- so this per-fragment program IS the per-pixel
 * warp path. It used to seed only `x` and `y`, as raw uv(): wrong space, and
 * `rad`/`ang` unbound entirely, which made every statement reading them
 * compile to null and get dropped by runPerPixelProgram.
 *
 * The formula is butterchurn's `runPixelEquations` vertex loop
 * (butterchurn 2.6.7, lib/butterchurn.js:2596-2610), which is the faithful
 * MilkDrop 2 port and is already what this file's shader-stage helper
 * (setShaderStageUvGeometry), the WebGL warp/comp templates
 * (feedback-manager-shared.ts:970, :1161) and the CPU mesh lattice
 * (vm/geometry-builder.ts buildStaticMeshLattice) all use:
 *
 *   x   = xNdc *  0.5 * aspectx + 0.5    // 0 = left,  1 = right
 *   y   = yNdc * -0.5 * aspecty + 0.5    // 0 = TOP,   1 = bottom
 *   rad = sqrt(xNdc^2*aspectx^2 + yNdc^2*aspecty^2)
 *   ang = atan2(yNdc*aspecty, xNdc*aspectx)
 *
 * Three deliberate non-features, all three agreed on by BOTH reference
 * implementations:
 *   1. rad/ang are NOT re-centred on cx/cy. projectM 3.1.12 -- the native
 *      oracle the parity corpus is captured from -- binds `rad` and `ang`
 *      READ-ONLY to origrad/origtheta (BuiltinParams.cpp:396-398), a mesh
 *      built once at init from the fixed screen centre
 *      (PresetFrameIO.cpp:97-98). butterchurn likewise reads cx/cy only in
 *      the sampling transform further down the same loop. A `warpCenter`
 *      uniform would encode a formula neither reference has.
 *   2. aspect is applied to the FIRST power. Squaring it (which happens if
 *      you take the aspect-corrected x/y and multiply by aspect again) is
 *      not what either reference does.
 *   3. ang's y term keeps the y-UP NDC sign -- the opposite sign from the
 *      `y` variable, which is y-down.
 *
 * Known oracle gap, recorded rather than encoded: projectM 3.1.12 drops
 * aspect from rad/ang entirely and normalises by 0.7071067 (1/sqrt2), so its
 * rad is ~1/sqrt2 of MilkDrop's even at square aspect, and its `x`/`y` carry
 * no aspect at all. On the default 1280x720 capture (aspecty = 0.5625) that
 * is a large, irreducible difference for rad-heavy presets. Matching it would
 * break MilkDrop fidelity and split WebGPU from WebGL, so it is not done here.
 */
export function setPerPixelEnvGeometry(
  env: ShaderNodeEnv,
  screenUv: any,
  seedTransformVariables = false,
) {
  const aspectX = env.uniforms.aspect.x;
  const aspectY = env.uniforms.aspect.y;
  const ndcX = screenUv.x.sub(0.5).mul(2);
  const ndcY = screenUv.y.sub(0.5).mul(2);
  const aspectNdcX = ndcX.mul(aspectX);
  const aspectNdcY = ndcY.mul(aspectY);
  const radNode = length(vec2(aspectNdcX, aspectNdcY));
  setShaderEnvValue(env, 'x', shaderFloat(ndcX.mul(0.5).mul(aspectX).add(0.5)));
  setShaderEnvValue(
    env,
    'y',
    shaderFloat(ndcY.mul(-0.5).mul(aspectY).add(0.5)),
  );
  setShaderEnvValue(env, 'rad', shaderFloat(radNode));
  setShaderEnvValue(env, 'ang', shaderFloat(atan(aspectNdcY, aspectNdcX)));
  env.perPixelUv = screenUv;
  // Frame constants of the per-pixel stage alone. Unbound they were per-frame
  // registers nobody sets, so `cos(30 * y) / pixelsx` divided by zero.
  setShaderEnvValue(env, 'aspectx', shaderFloat(aspectX));
  setShaderEnvValue(env, 'aspecty', shaderFloat(aspectY));
  setShaderEnvValue(env, 'pixelsx', shaderFloat(env.uniforms.texsize.x));
  setShaderEnvValue(env, 'pixelsy', shaderFloat(env.uniforms.texsize.y));
  setShaderEnvValue(env, 'meshx', shaderFloat(PER_PIXEL_MESH_SIZE));
  setShaderEnvValue(env, 'meshy', shaderFloat(PER_PIXEL_MESH_SIZE));
  if (seedTransformVariables) {
    // MilkDrop seeds every per-pixel vertex with the frame's cx/cy/sx/sy/
    // zoomexp before running the block (butterchurn runPixelEquations:2610-
    // 2621). Without these the names resolve to nothing -- there is no uniform
    // alias for them -- so `cx = cx + 0.1` compiles to null and the whole
    // statement is silently dropped by runPerPixelProgram.
    //
    // Seeded into the per-pixel env rather than added to the shared uniform
    // alias table on purpose: that table also serves the warp/comp HLSL
    // stages, where `cx`/`sx` are ordinary preset-declared locals and an alias
    // would shadow them.
    const centreScale = env.uniforms.warpCenterScale;
    setShaderEnvValue(env, 'cx', shaderFloat(centreScale.x));
    setShaderEnvValue(env, 'cy', shaderFloat(centreScale.y));
    setShaderEnvValue(env, 'sx', shaderFloat(centreScale.z));
    setShaderEnvValue(env, 'sy', shaderFloat(centreScale.w));
    setShaderEnvValue(
      env,
      'zoomexp',
      shaderFloat(env.uniforms.warpZoomExponent),
    );
  }
  // The zoom exponent reads the GEOMETRIC rad, never the env one: butterchurn's
  // `zoom2V` closes over the outer `rad` local, so a preset writing `rad` in
  // its per-pixel block does not move its own zoom. (transformMeshPoint on the
  // CPU disagrees and re-reads local.rad; butterchurn wins here.)
  return radNode;
}

export function applyDirectWarpProgram(
  program: MilkdropShaderProgramPayload | null,
  env: ShaderNodeEnv,
  currentUv: any,
  samplePreviousFrame?: (uvNode: any) => any,
) {
  if (!program) {
    return null;
  }
  const warpUv = currentUv.toVar();
  const stageEnv = createPresetStageEnv(
    { ...env, nativeBody: Boolean(program.rawGlsl) },
    warpUv,
    samplePreviousFrame,
  );
  // MilkDrop binds sampler_main to the feedback texture in the warp stage
  // (the WebGL warp pass sets currentTex = the previous frame). Initialize
  // ret to that sample so both ret-writing and uv-displacing warp bodies
  // produce the same color output the WebGL warp pass writes to warpTex.
  setShaderEnvValue(
    stageEnv,
    'ret',
    makeShaderValue(
      'vec3',
      samplePreviousFrame
        ? samplePreviousFrame(warpUv)
        : env.uniforms.currentTex.sample(
            env.sampleUvNode(warpUv, env.uniforms.textureWrap),
          ).rgb,
    ),
  );
  runShaderProgram(program.statements, stageEnv);
  return getShaderEnvValue(stageEnv, 'ret')?.node ?? null;
}

export function applyDirectCompProgram(
  program: MilkdropShaderProgramPayload | null,
  env: ShaderNodeEnv,
  compUv: any,
  initialColor: any,
  sampleMainNode?: (uvNode: any) => any,
) {
  if (!program) {
    return initialColor;
  }
  const stageEnv = createPresetStageEnv(
    { ...env, nativeBody: Boolean(program.rawGlsl) },
    compUv,
    sampleMainNode,
  );
  setShaderEnvValue(
    stageEnv,
    'ret',
    makeShaderValue('vec3', initialColor.toVar()),
  );
  runShaderProgram(program.statements, stageEnv);
  return coerceShaderValue(
    getShaderEnvValue(stageEnv, 'ret') ?? makeShaderValue('vec3', initialColor),
    'vec3',
  ).node;
}
