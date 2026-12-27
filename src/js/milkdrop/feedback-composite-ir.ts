/**
 * Declarative IR for MilkDrop's display composite pass, and its GLSL emitter.
 *
 * The WebGL ShaderMaterial template (`feedback-shader-library.ts`) and the
 * WebGPU TSL node graph (`feedback-manager-webgpu-composite-nodes.ts`) used to
 * hand-mirror the same display chain: echo, hue/saturation/contrast, comp
 * program injection, overlay texture, the MilkDrop curves, darken center,
 * vignette, chromatic aberration, red-blue stereo and gamma. Nothing failed
 * when the two drifted, and they did drift (vignette mixed by the raw amount
 * on WebGL and by a 0/1 step on WebGPU, chromatic aberration clamped its
 * amount on WebGL and not on WebGPU, the curve guards differed).
 *
 * This module is the single source for that chain. `MILKDROP_COMPOSITE_CHAIN`
 * is a typed statement list over a handful of value types; `emit` turns it
 * into GLSL text and `feedback-composite-tsl.ts` turns the same list into TSL
 * nodes. The only backend-specific step is `compProgram`, which is where each
 * backend splices in the preset's own comp body (GLSL text injection on WebGL,
 * AST evaluation into TSL on WebGPU).
 *
 * This module is deliberately free of `three` imports: `feedback-shader-library.ts`
 * is on the eager bundle path and must not pull the TSL bundle in.
 */

type CompositeValueType = 'bool' | 'float' | 'vec2' | 'vec3' | 'vec4';

type CompositeNumericType = Exclude<CompositeValueType, 'bool'>;

export type CompositeExpr =
  | { kind: 'number'; type: 'float'; value: number }
  | { kind: 'uniform'; type: CompositeNumericType; name: string }
  | { kind: 'input'; type: CompositeNumericType; name: string }
  | { kind: 'var'; type: CompositeValueType; name: string }
  | {
      kind: 'swizzle';
      type: CompositeValueType;
      source: CompositeExpr;
      components: string;
    }
  | {
      kind: 'construct';
      type: 'vec2' | 'vec3' | 'vec4';
      args: CompositeExpr[];
    }
  | {
      kind: 'binary';
      type: CompositeValueType;
      op: string;
      left: CompositeExpr;
      right: CompositeExpr;
    }
  | {
      kind: 'call';
      type: CompositeValueType;
      name: string;
      args: CompositeExpr[];
    }
  | { kind: 'sampleInternal'; type: 'vec4'; uv: CompositeExpr }
  | {
      kind: 'sampleAux';
      type: 'vec4';
      source: CompositeExpr;
      dimension: CompositeExpr;
      uv: CompositeExpr;
      slice: CompositeExpr;
    }
  | {
      kind: 'hueRotate';
      type: 'vec3';
      color: CompositeExpr;
      angle: CompositeExpr;
    };

export type CompositeStmt =
  | {
      kind: 'let';
      name: string;
      type: CompositeValueType;
      value: CompositeExpr;
    }
  | {
      kind: 'var';
      name: string;
      type: CompositeValueType;
      value: CompositeExpr;
    }
  | { kind: 'assign'; name: string; value: CompositeExpr }
  | {
      kind: 'if';
      cond: CompositeExpr;
      body: CompositeStmt[];
      otherwise?: CompositeStmt[];
    }
  | { kind: 'compProgram' };

// ─── Builders ──────────────────────────────────────────────────────

const num = (value: number): CompositeExpr => ({
  kind: 'number',
  type: 'float',
  value,
});

const uniform = (
  name: string,
  type: CompositeNumericType = 'float',
): CompositeExpr => ({ kind: 'uniform', type, name });

const input = (
  name: string,
  type: CompositeNumericType = 'vec2',
): CompositeExpr => ({ kind: 'input', type, name });

const ref = (name: string, type: CompositeValueType): CompositeExpr => ({
  kind: 'var',
  type,
  name,
});

function swizzleType(components: string): CompositeValueType {
  switch (components.length) {
    case 1:
      return 'float';
    case 2:
      return 'vec2';
    case 3:
      return 'vec3';
    default:
      return 'vec4';
  }
}

const sw = (source: CompositeExpr, components: string): CompositeExpr => ({
  kind: 'swizzle',
  type: swizzleType(components),
  source,
  components,
});

const vec2 = (...args: CompositeExpr[]): CompositeExpr => ({
  kind: 'construct',
  type: 'vec2',
  args,
});

const vec3 = (...args: CompositeExpr[]): CompositeExpr => ({
  kind: 'construct',
  type: 'vec3',
  args,
});

function binaryType(
  op: string,
  left: CompositeExpr,
  right: CompositeExpr,
): CompositeValueType {
  if (
    op === '&&' ||
    op === '||' ||
    op === '==' ||
    op === '!=' ||
    op === '<' ||
    op === '<=' ||
    op === '>' ||
    op === '>='
  ) {
    return 'bool';
  }
  if (left.type !== 'float' && left.type !== 'bool') return left.type;
  if (right.type !== 'float' && right.type !== 'bool') return right.type;
  return 'float';
}

const bin = (
  op: string,
  left: CompositeExpr,
  right: CompositeExpr,
): CompositeExpr => ({
  kind: 'binary',
  type: binaryType(op, left, right),
  op,
  left,
  right,
});

const add = (left: CompositeExpr, right: CompositeExpr) =>
  bin('+', left, right);
const sub = (left: CompositeExpr, right: CompositeExpr) =>
  bin('-', left, right);
const mul = (left: CompositeExpr, right: CompositeExpr) =>
  bin('*', left, right);
const div = (left: CompositeExpr, right: CompositeExpr) =>
  bin('/', left, right);

const and = (left: CompositeExpr, right: CompositeExpr) =>
  bin('&&', left, right);
const or = (left: CompositeExpr, right: CompositeExpr) =>
  bin('||', left, right);
const gt = (left: CompositeExpr, right: CompositeExpr) => bin('>', left, right);
const gte = (left: CompositeExpr, right: CompositeExpr) =>
  bin('>=', left, right);
const lt = (left: CompositeExpr, right: CompositeExpr) => bin('<', left, right);

const fn = (
  name: string,
  type: CompositeValueType,
  args: CompositeExpr[],
): CompositeExpr => ({ kind: 'call', type, name, args });

const sampleInternal = (uv: CompositeExpr): CompositeExpr => ({
  kind: 'sampleInternal',
  type: 'vec4',
  uv,
});

const sampleAux = (
  source: CompositeExpr,
  dimension: CompositeExpr,
  uv: CompositeExpr,
  slice: CompositeExpr,
): CompositeExpr => ({
  kind: 'sampleAux',
  type: 'vec4',
  source,
  dimension,
  uv,
  slice,
});

const hueRotate = (
  color: CompositeExpr,
  angle: CompositeExpr,
): CompositeExpr => ({
  kind: 'hueRotate',
  type: 'vec3',
  color,
  angle,
});

const letStmt = (
  name: string,
  type: CompositeValueType,
  value: CompositeExpr,
): CompositeStmt => ({ kind: 'let', name, type, value });

const varStmt = (
  name: string,
  type: CompositeValueType,
  value: CompositeExpr,
): CompositeStmt => ({ kind: 'var', name, type, value });

const assign = (name: string, value: CompositeExpr): CompositeStmt => ({
  kind: 'assign',
  name,
  value,
});

const ifStmt = (
  cond: CompositeExpr,
  body: CompositeStmt[],
  otherwise?: CompositeStmt[],
): CompositeStmt =>
  otherwise
    ? { kind: 'if', cond, body, otherwise }
    : { kind: 'if', cond, body };

const compProgram = (): CompositeStmt => ({ kind: 'compProgram' });

// ─── The chain ─────────────────────────────────────────────────────

/**
 * `nVideoEchoOrientation` bit 0 flips x, bit 1 flips y. The floor form is
 * MilkDrop's `mod(orientation, 2.0)` / `mod(orientation, 4.0)` written out, so
 * both emitters produce the same arithmetic.
 */
function videoEchoOrientation(
  uv: CompositeExpr,
  orientation: CompositeExpr,
): CompositeExpr {
  const flipU = fn('step', 'float', [
    num(0.5),
    sub(
      orientation,
      mul(fn('floor', 'float', [div(orientation, num(2))]), num(2)),
    ),
  ]);
  const flipV = fn('step', 'float', [
    num(1.5),
    sub(
      orientation,
      mul(fn('floor', 'float', [div(orientation, num(4))]), num(4)),
    ),
  ]);
  return vec2(
    fn('mix', 'float', [sw(uv, 'x'), sub(num(1), sw(uv, 'x')), flipU]),
    fn('mix', 'float', [sw(uv, 'y'), sub(num(1), sw(uv, 'y')), flipV]),
  );
}

function buildMilkdropCompositeChain(): CompositeStmt[] {
  const vUv = input('vUv', 'vec2');
  const color = ref('color', 'vec3');

  const curveAmount = (flag: string, boost: string) =>
    fn('clamp', 'float', [
      fn('max', 'float', [uniform(flag), uniform(boost)]),
      num(0),
      num(1),
    ]);

  return [
    // The feedback-blend pass already built this frame's internal image
    // (warped feedback + geometry). This pass is display-only, matching
    // MilkDrop: nothing computed here feeds the next frame.
    varStmt('color', 'vec3', sw(sampleInternal(vUv), 'rgb')),

    // MilkDrop's video echo is a display effect: the frame is drawn a second
    // time, zoomed by fVideoEchoZoom and flipped per nVideoEchoOrientation,
    // blended over the first by fVideoEchoAlpha. Skipping the sample when the
    // echo is off keeps the common case free.
    ifStmt(gte(uniform('videoEchoAlpha'), num(0.0001)), [
      letStmt(
        'echoUv',
        'vec2',
        videoEchoOrientation(
          add(
            div(
              sub(vUv, vec2(num(0.5))),
              fn('max', 'float', [uniform('videoEchoZoom'), num(0.0001)]),
            ),
            vec2(num(0.5)),
          ),
          uniform('videoEchoOrientation'),
        ),
      ),
      letStmt('echo', 'vec3', sw(sampleInternal(ref('echoUv', 'vec2')), 'rgb')),
      assign(
        'color',
        fn('mix', 'vec3', [
          color,
          ref('echo', 'vec3'),
          fn('clamp', 'float', [uniform('videoEchoAlpha'), num(0), num(1)]),
        ]),
      ),
    ]),

    // Uniform branch: skip the sin/cos + mat3 build when no hue shift is
    // active (the common case) — mobile GPUs run transcendentals on a slow
    // special-function unit.
    ifStmt(gt(fn('abs', 'float', [uniform('hueShift')]), num(0.0001)), [
      assign('color', hueRotate(color, uniform('hueShift'))),
    ]),

    // Colour adjustments in MilkDrop order, before the comp program.
    assign(
      'color',
      fn('mix', 'vec3', [
        vec3(
          fn('dot', 'float', [color, vec3(num(0.299), num(0.587), num(0.114))]),
        ),
        color,
        uniform('saturation'),
      ]),
    ),
    assign(
      'color',
      fn('clamp', 'vec3', [
        add(mul(sub(color, num(0.5)), uniform('contrast')), num(0.5)),
        vec3(num(0)),
        vec3(num(1)),
      ]),
    ),
    assign('color', mul(color, uniform('colorScale', 'vec3'))),
    assign('color', mul(color, uniform('tint', 'vec3'))),

    // The preset's own comp body runs here, with uv/uv_orig/ret/rad/ang in
    // scope on WebGL and the equivalent TSL env on WebGPU.
    compProgram(),

    // Overlay texture: replace, mix, add, multiply or subtract.
    letStmt(
      'overlayReplace',
      'bool',
      and(
        gt(uniform('overlayTextureMode'), num(0.5)),
        lt(uniform('overlayTextureMode'), num(1.5)),
      ),
    ),
    letStmt(
      'overlayBlend',
      'bool',
      and(
        gte(uniform('overlayTextureMode'), num(1.5)),
        gt(uniform('overlayTextureAmount'), num(0.0001)),
      ),
    ),
    ifStmt(
      and(
        gt(uniform('overlayTextureSource'), num(0.5)),
        or(ref('overlayReplace', 'bool'), ref('overlayBlend', 'bool')),
      ),
      [
        letStmt(
          'overlayUv',
          'vec2',
          add(
            mul(vUv, uniform('overlayTextureScale', 'vec2')),
            uniform('overlayTextureOffset', 'vec2'),
          ),
        ),
        varStmt(
          'overlayColor',
          'vec3',
          sw(
            sampleAux(
              uniform('overlayTextureSource'),
              uniform('overlayTextureSampleDimension'),
              ref('overlayUv', 'vec2'),
              uniform('overlayTextureVolumeSliceZ'),
            ),
            'rgb',
          ),
        ),
        ifStmt(gt(uniform('overlayTextureInvert'), num(0.5)), [
          assign('overlayColor', sub(num(1), ref('overlayColor', 'vec3'))),
        ]),
        letStmt(
          'amount',
          'float',
          fn('clamp', 'float', [
            uniform('overlayTextureAmount'),
            num(0),
            num(1.5),
          ]),
        ),
        ifStmt(
          lt(uniform('overlayTextureMode'), num(1.5)),
          [assign('color', ref('overlayColor', 'vec3'))],
          [
            ifStmt(
              lt(uniform('overlayTextureMode'), num(2.5)),
              [
                assign(
                  'color',
                  fn('mix', 'vec3', [
                    color,
                    ref('overlayColor', 'vec3'),
                    fn('clamp', 'float', [
                      ref('amount', 'float'),
                      num(0),
                      num(1),
                    ]),
                  ]),
                ),
              ],
              [
                ifStmt(
                  lt(uniform('overlayTextureMode'), num(3.5)),
                  [
                    assign(
                      'color',
                      fn('min', 'vec3', [
                        vec3(num(1)),
                        add(
                          color,
                          mul(
                            ref('overlayColor', 'vec3'),
                            ref('amount', 'float'),
                          ),
                        ),
                      ]),
                    ),
                  ],
                  [
                    ifStmt(
                      lt(uniform('overlayTextureMode'), num(4.5)),
                      [
                        assign(
                          'color',
                          mul(
                            color,
                            fn('mix', 'vec3', [
                              vec3(num(1)),
                              ref('overlayColor', 'vec3'),
                              fn('clamp', 'float', [
                                ref('amount', 'float'),
                                num(0),
                                num(1),
                              ]),
                            ]),
                          ),
                        ),
                      ],
                      [
                        assign(
                          'color',
                          fn('max', 'vec3', [
                            vec3(num(0)),
                            sub(
                              color,
                              mul(
                                ref('overlayColor', 'vec3'),
                                ref('amount', 'float'),
                              ),
                            ),
                          ]),
                        ),
                      ],
                    ),
                  ],
                ),
              ],
            ),
          ],
        ),
      ],
    ),

    // MilkDrop's own curves, in MilkDrop's order: brighten = sqrt,
    // darken = square, solarize = c(1-c)4, invert = 1-c. Each curve's boost
    // stays as the mix amount so the audio-reactive modulation rides on top.
    ifStmt(
      or(
        gt(uniform('brighten'), num(0.01)),
        gt(uniform('brightenBoost'), num(0.01)),
      ),
      [
        letStmt('amount', 'float', curveAmount('brighten', 'brightenBoost')),
        assign(
          'color',
          fn('mix', 'vec3', [
            color,
            fn('sqrt', 'vec3', [fn('max', 'vec3', [color, vec3(num(0))])]),
            ref('amount', 'float'),
          ]),
        ),
      ],
    ),
    ifStmt(gt(uniform('darken'), num(0.5)), [
      assign('color', mul(color, color)),
    ]),
    ifStmt(
      or(
        gt(uniform('solarize'), num(0.01)),
        gt(uniform('solarizeBoost'), num(0.01)),
      ),
      [
        letStmt('amount', 'float', curveAmount('solarize', 'solarizeBoost')),
        assign(
          'color',
          fn('mix', 'vec3', [
            color,
            mul(mul(color, sub(num(1), color)), num(4)),
            ref('amount', 'float'),
          ]),
        ),
      ],
    ),
    ifStmt(
      or(
        gt(uniform('invert'), num(0.01)),
        gt(uniform('invertBoost'), num(0.01)),
      ),
      [
        letStmt('amount', 'float', curveAmount('invert', 'invertBoost')),
        assign(
          'color',
          fn('mix', 'vec3', [
            color,
            sub(num(1), color),
            ref('amount', 'float'),
          ]),
        ),
      ],
    ),

    ifStmt(gt(uniform('darkenCenter'), num(0.5)), [
      letStmt(
        'centerDist',
        'float',
        fn('length', 'float', [sub(vUv, vec2(num(0.5)))]),
      ),
      letStmt(
        'centerMask',
        'float',
        fn('clamp', 'float', [
          sub(num(1), mul(ref('centerDist', 'float'), num(1.4))),
          num(0),
          num(1),
        ]),
      ),
      assign(
        'color',
        fn('mix', 'vec3', [
          color,
          mul(color, num(0.97)),
          fn('smoothstep', 'float', [
            num(0),
            num(0.35),
            ref('centerMask', 'float'),
          ]),
        ]),
      ),
    ]),

    ifStmt(gt(uniform('vignette'), num(0.01)), [
      letStmt(
        'dist',
        'float',
        fn('length', 'float', [sub(vUv, vec2(num(0.5)))]),
      ),
      letStmt(
        'vig',
        'float',
        fn('clamp', 'float', [
          sub(
            num(1),
            mul(
              ref('dist', 'float'),
              add(num(1), mul(uniform('vignette'), num(0.8))),
            ),
          ),
          num(0),
          num(1),
        ]),
      ),
      assign(
        'color',
        mul(
          color,
          fn('mix', 'vec3', [
            vec3(num(1)),
            vec3(ref('vig', 'float')),
            fn('clamp', 'float', [uniform('vignette'), num(0), num(1)]),
          ]),
        ),
      ),
    ]),

    ifStmt(gt(uniform('chromaticAberration'), num(0.01)), [
      letStmt(
        'amount',
        'float',
        fn('clamp', 'float', [uniform('chromaticAberration'), num(0), num(1)]),
      ),
      letStmt(
        'dir',
        'vec2',
        mul(mul(sub(vUv, vec2(num(0.5))), ref('amount', 'float')), num(0.02)),
      ),
      letStmt(
        'r',
        'float',
        sw(sampleInternal(add(vUv, ref('dir', 'vec2'))), 'r'),
      ),
      letStmt(
        'b',
        'float',
        sw(sampleInternal(sub(vUv, ref('dir', 'vec2'))), 'b'),
      ),
      assign(
        'color',
        vec3(ref('r', 'float'), sw(color, 'g'), ref('b', 'float')),
      ),
    ]),

    ifStmt(gt(uniform('redBlueStereo'), num(0.5)), [
      letStmt(
        'stereoOffset',
        'float',
        add(num(0.003), mul(uniform('signalEnergy'), num(0.003))),
      ),
      letStmt(
        'stereoShift',
        'vec2',
        vec2(ref('stereoOffset', 'float'), num(0)),
      ),
      letStmt(
        'leftColor',
        'vec3',
        sw(sampleInternal(sub(vUv, ref('stereoShift', 'vec2'))), 'rgb'),
      ),
      letStmt(
        'rightColor',
        'vec3',
        sw(sampleInternal(add(vUv, ref('stereoShift', 'vec2'))), 'rgb'),
      ),
      assign(
        'color',
        fn('mix', 'vec3', [
          color,
          vec3(
            sw(ref('leftColor', 'vec3'), 'r'),
            sw(ref('rightColor', 'vec3'), 'g'),
            sw(ref('rightColor', 'vec3'), 'b'),
          ),
          num(0.85),
        ]),
      ),
    ]),

    // Gamma stays a power at the END of the chain. Butterchurn's composite
    // reads as ret *= gammaAdj immediately after the echo, and moving it
    // there to match cost 260-compshader-noise_lq 0.337 -> 0.916 mismatch
    // against a 0.002-wide noise band. The exponent form is what projectM was
    // measured to do; projectM, not Butterchurn, is this repo's oracle.
    ifStmt(
      gt(fn('abs', 'float', [sub(uniform('gammaAdj'), num(1))]), num(0.0001)),
      [
        assign(
          'color',
          fn('pow', 'vec3', [
            fn('max', 'vec3', [color, vec3(num(0))]),
            vec3(
              div(
                num(1),
                fn('max', 'float', [uniform('gammaAdj'), num(0.0001)]),
              ),
            ),
          ]),
        ),
      ],
    ),
  ];
}

export const MILKDROP_COMPOSITE_CHAIN: readonly CompositeStmt[] =
  buildMilkdropCompositeChain();

// ─── GLSL emitter ──────────────────────────────────────────────────

const GLSL_TYPE: Record<CompositeValueType, string> = {
  bool: 'bool',
  float: 'float',
  vec2: 'vec2',
  vec3: 'vec3',
  vec4: 'vec4',
};

const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
};

function formatGlslNumber(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : `${value}`;
}

function isAssociativePair(parentOp: string, childOp: string): boolean {
  return (
    parentOp === childOp &&
    (parentOp === '+' ||
      parentOp === '*' ||
      parentOp === '&&' ||
      parentOp === '||')
  );
}

function glslChild(
  child: CompositeExpr,
  parentPrecedence: number,
  side: 'left' | 'right',
  parentOp: string,
): string {
  if (child.kind === 'binary') {
    const childPrecedence = BINARY_PRECEDENCE[child.op] ?? 6;
    const needsParens =
      childPrecedence < parentPrecedence ||
      (side === 'right' &&
        childPrecedence === parentPrecedence &&
        !isAssociativePair(parentOp, child.op));
    const text = glslExpr(child);
    return needsParens ? `(${text})` : text;
  }
  return glslExpr(child, parentPrecedence);
}

function glslExpr(expr: CompositeExpr, parentPrecedence = 0): string {
  switch (expr.kind) {
    case 'number':
      return formatGlslNumber(expr.value);
    case 'uniform':
      return expr.name;
    case 'input':
      return expr.name;
    case 'var':
      return expr.name;
    case 'swizzle': {
      const source = glslExpr(expr.source, 7);
      return `${source}.${expr.components}`;
    }
    case 'construct':
      return `${expr.type}(${expr.args.map((arg) => glslExpr(arg)).join(', ')})`;
    case 'binary': {
      const precedence = BINARY_PRECEDENCE[expr.op] ?? 6;
      const left = glslChild(expr.left, precedence, 'left', expr.op);
      const right = glslChild(expr.right, precedence, 'right', expr.op);
      const text = `${left} ${expr.op} ${right}`;
      return precedence < parentPrecedence ? `(${text})` : text;
    }
    case 'call':
      return `${expr.name}(${expr.args.map((arg) => glslExpr(arg)).join(', ')})`;
    case 'sampleInternal':
      return `texture2D(internalTex, sampleUv(${glslExpr(expr.uv)}, textureWrap))`;
    case 'sampleAux':
      return `sampleBoundAuxTexture(overlayTex, ${glslExpr(expr.source)}, ${glslExpr(expr.dimension)}, ${glslExpr(expr.uv)}, ${glslExpr(expr.slice)})`;
    case 'hueRotate':
      return `hueRotate(${glslExpr(expr.color)}, ${glslExpr(expr.angle)})`;
  }
}

function glslBlock(stmts: readonly CompositeStmt[], indent: string): string[] {
  return stmts.flatMap((stmt) => glslStmt(stmt, indent));
}

function glslIf(
  stmt: Extract<CompositeStmt, { kind: 'if' }>,
  indent: string,
): string[] {
  const lines: string[] = [];
  lines.push(`${indent}if (${glslExpr(stmt.cond)}) {`);
  lines.push(...glslBlock(stmt.body, `${indent}  `));
  let otherwise = stmt.otherwise;
  while (otherwise && otherwise.length === 1 && otherwise[0].kind === 'if') {
    const next = otherwise[0];
    lines.push(`${indent}} else if (${glslExpr(next.cond)}) {`);
    lines.push(...glslBlock(next.body, `${indent}  `));
    otherwise = next.otherwise;
  }
  if (otherwise) {
    lines.push(`${indent}} else {`);
    lines.push(...glslBlock(otherwise, `${indent}  `));
  }
  lines.push(`${indent}}`);
  return lines;
}

function glslStmt(stmt: CompositeStmt, indent: string): string[] {
  switch (stmt.kind) {
    case 'let':
    case 'var':
      return [
        `${indent}${GLSL_TYPE[stmt.type]} ${stmt.name} = ${glslExpr(stmt.value)};`,
      ];
    case 'assign':
      return [`${indent}${stmt.name} = ${glslExpr(stmt.value)};`];
    case 'if':
      return glslIf(stmt, indent);
    case 'compProgram':
      return [
        `${indent}vec2 uv = presetScreenUv;`,
        `${indent}vec2 uv_orig = presetScreenUv;`,
        `${indent}vec3 ret = color;`,
        `${indent}float rad = length(vec2((uv.x - 0.5) * aspect.x, (uv.y - 0.5) * aspect.y)) * 2.0;`,
        `${indent}float ang = atan(uv.y - 0.5, uv.x - 0.5);`,
        '',
        `${indent}// --- DIRECT_COMP_START ---`,
        `${indent}// --- DIRECT_COMP_END ---`,
        '',
        `${indent}color = ret;`,
      ];
  }
}

/**
 * GLSL for the display composite chain, from the first internal-texture
 * sample through the gamma adjustment and the final `gl_FragColor` write.
 * The comp-program markers stay in the output so `injectDirectShaderGlsl`
 * can splice a preset's comp body into the middle of the chain.
 */
export function generateMilkdropCompositeChainGlsl(
  indent = '          ',
): string {
  const lines = glslBlock(MILKDROP_COMPOSITE_CHAIN, indent);
  lines.push(`${indent}gl_FragColor = vec4(color, 1.0);`);
  return lines.join('\n');
}
