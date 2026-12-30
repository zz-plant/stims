/**
 * Flattens `if`/`else` blocks in a native `shader_body` into masked
 * assignments, so shader text that branches can still be executed statement by
 * statement.
 *
 * The direct-execution statement model has no control flow: every line is one
 * assignment, evaluated in order. Presets that branch (Conway-style cellular
 * automata, thresholded colour picks) therefore had no WebGPU path at all —
 * WebGL runs their raw GLSL, while WebGPU dropped to uniform-only "controls",
 * which approximates a neighbour-tap CA as a smear. Measured over the bundled
 * corpus (2026-09-02), 154 of the 168 shader presets that WebGPU cannot
 * execute directly with shipped defaults are unblocked by this rewrite; the
 * 14 left were `while (true)` bodies and loops with a runtime trip count.
 *
 * Each branch statement becomes `target = if(mask, value, target)`, where the
 * mask is the branch condition normalized to 0/1 and multiplied through nested
 * branches. Masks are exactly 0 or 1 (`step` of a comparison, products and
 * `1 - m` of those), and the then/else masks of one branch are exact
 * complements, so the sequential rewrite reproduces the branch's semantics.
 *
 * `if(...)` compiles to a `mix`, NOT a select, so the untaken side is
 * evaluated and blended: a NaN or infinity produced there poisons the result
 * even under a zero mask. Nothing in the bundled corpus puts a NaN source
 * inside a branch arm, but a body that did would render wrong rather than be
 * refused, and this rewrite would be the reason.
 *
 * `for` loops whose trip count is known at compile time are unrolled first:
 * the body is emitted once per iteration with the induction variable replaced
 * by its literal value, so the branch flattening above then applies to each
 * copy. A bound that is a local assigned a plain literal earlier in the body
 * counts as known — `depth = 3; for (i = 0; i < depth; i++)` is a common
 * shape. So is the `while (true) { if (!(n < 30 && more)) { break; } … n++; }`
 * hlsl2glsl writes for a loop with an early stop: the counter bounds it, and
 * whatever else can end it masks the iterations that follow. Unrolling took the bundled corpus from 1161 to 1182 of the 1201
 * shader presets running directly on WebGPU.
 *
 * Anything outside the supported grammar — any other `while`, `discard`, statements
 * that are not assignments, loops whose trip count depends on runtime state,
 * or an unroll that would exceed the statement budget — returns null, and the
 * caller keeps the existing behaviour: the body stays unparsed, and the preset
 * falls back to raw GLSL on WebGL. A matrix element write (`M[int(0)].x = s`)
 * is an assignment like any other and is masked the same way; the node
 * executor reads the target back as a column swizzle.
 *
 * ON BY DEFAULT, behind the `shaderBranchDesugar` flag
 * (`?milkdrop-webgpu-branch-desugar=0` to disable, or the matching
 * `stims:experiments:` localStorage key). Disabled, this returns null for
 * every body and both classification and rendering fall back to raw GLSL /
 * scalar controls.
 *
 * The last WebGPU executor blocker — `simplexTex3D` initializing to a
 * `RedFormat` placeholder (`shared3DPlaceholderRed`), which made TSL type
 * `sampleNoiseVolume(...)` as `f32` and fail WGSL compilation before the async
 * PNG loaded, plus routing `sampleNoiseVolume` through `simplex` instead of
 * the RGBA `noisevol` 3D volume — is now fixed in
 * `feedback-manager-webgpu-composite.ts` and `feedback-manager-webgpu-shader-expressions.ts`.
 */

/**
 * Gate state for the whole module. A plain module-level boolean rather than a
 * parameter because the decision is per session, not per body, and every
 * caller between the runtime and here would otherwise have to thread it
 * through.
 *
 * Any worker that compiles presets has to be told if the session overrides
 * the default; `editor-worker.ts` exposes `setShaderBranchDesugar` for that,
 * and `editor-session.ts` pushes the value across before the worker's first
 * compile.
 */
let branchDesugarEnabled = true;

export function setShaderBranchDesugarEnabled(enabled: boolean): void {
  branchDesugarEnabled = enabled;
}

export function isShaderBranchDesugarEnabled(): boolean {
  return branchDesugarEnabled;
}

const REJECTED_KEYWORDS = /\b(?:do|switch|case|return|discard|continue)\b/u;

/**
 * Unrolling budgets. A trip count of 64 covers every bounded shader loop in
 * the bundled corpus (the largest is 16) with room to spare, while the 2048
 * statement ceiling keeps a pathological body from turning into a shader that
 * takes seconds to compile — the widest real unroll emits 224 statements.
 * Both are refusals, never truncations: a body that exceeds either falls back
 * to raw GLSL rather than rendering a partial loop.
 */
const MAX_LOOP_TRIP_COUNT = 64;
const MAX_LOOP_NESTING = 2;
const MAX_UNROLLED_STATEMENTS = 2048;

// The target admits one index (`M[int(0)]`, `M[1u].x`) so a matrix element
// write inside a branch can be masked like any other assignment; the node
// executor reads `M[int(0)].x` back as a column swizzle. A double index has
// no read form the executor resolves and stays outside the grammar.
const ASSIGNMENT_PATTERN =
  /^(?:(?:const|highp|mediump|lowp)\s+)*(?:(float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|float2|float3|float4)\s+)?([A-Za-z_]\w*(?:\[[^\]]+\])?(?:\.[A-Za-z_]\w*)?)\s*(=|\+=|-=|\*=|\/=)\s*([\s\S]+)$/u;

/** Guards against pathological nesting producing unreadable mask products. */
const MAX_BRANCH_DEPTH = 4;

type Cursor = { pos: number };

/**
 * Tracks what each variable has been declared as and whether it already holds
 * a value, so a masked assignment never reads a variable that was declared but
 * never assigned — the statement model has no notion of an uninitialized
 * local, and reading one drops the whole statement.
 */
type DesugarScope = {
  declaredTypes: Map<string, string>;
  assigned: Set<string>;
  /**
   * Locals whose current value is a plain numeric literal, so a loop bound
   * naming one can still be resolved at compile time. Any other assignment to
   * the name drops it back to unknown.
   */
  constValues: Map<string, number>;
  /**
   * The range a computed local can hold, where its expression says so. Lets a
   * loop whose bound is decided at run time still be unrolled whole.
   */
  ranges: Map<string, ValueRange>;
  /** How many unrolled loops the current statement sits inside. */
  loopDepth: number;
};

const ZERO_BY_TYPE: Record<string, string> = {
  float: '0.0',
  int: '0.0',
  bool: '0.0',
  vec2: 'vec2(0.0, 0.0)',
  float2: 'vec2(0.0, 0.0)',
  vec3: 'vec3(0.0, 0.0, 0.0)',
  float3: 'vec3(0.0, 0.0, 0.0)',
  vec4: 'vec4(0.0, 0.0, 0.0, 0.0)',
  float4: 'vec4(0.0, 0.0, 0.0, 0.0)',
  mat2: 'mat2(0.0)',
  mat3: 'mat3(0.0)',
  mat4: 'mat4(0.0)',
};

const BARE_DECLARATION_PATTERN =
  /^(float|int|bool|vec[234]|mat[234]|float[234])\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)$/u;

function recordDeclaration(statement: string, scope: DesugarScope): boolean {
  const match = statement.match(BARE_DECLARATION_PATTERN);
  if (!match) {
    return false;
  }
  const [, type, names] = match;
  for (const name of (names ?? '').split(',')) {
    scope.declaredTypes.set(name.trim(), type ?? 'float');
  }
  return true;
}

const NUMERIC_LITERAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

function parseNumericLiteral(text: string): number | null {
  const trimmed = text
    .trim()
    .replace(/^\((.*)\)$/su, '$1')
    .trim();
  if (!NUMERIC_LITERAL_PATTERN.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * Keeps `constValues` in step with the emitted statements. Only an
 * unconditional whole-variable assignment of a literal is knowable; everything
 * else — a masked write, a compound operator, a swizzled target, a computed
 * value — makes the name unknown from here on.
 */
function recordConstValue(
  base: string,
  target: string,
  operator: string,
  value: string,
  mask: string | null,
  scope: DesugarScope,
): void {
  const literal =
    mask === null && operator === '=' && target === base
      ? parseNumericLiteral(value)
      : null;
  if (mask === null && operator === '=' && target === base) {
    scope.ranges.set(base, provableRange(value, scope));
  } else {
    scope.ranges.delete(base);
  }
  if (literal === null) {
    scope.constValues.delete(base);
    return;
  }
  scope.constValues.set(base, literal);
}

type ValueRange = { min: number; max: number };

const UNBOUNDED: ValueRange = { min: -Infinity, max: Infinity };

/** Index of the last top-level `+`, `-` or `*` (sums before products). */
function findBinaryOperator(text: string): number {
  let depth = 0;
  let sum = -1;
  let product = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (depth > 0) {
    } else if (char === '*') {
      product = index;
    } else if (
      (char === '+' || char === '-') &&
      /[\w.)]\s*$/u.test(text.slice(0, index)) &&
      !/(?:^|[^\w])\d+(?:\.\d*)?[eE]$/u.test(text.slice(0, index))
    ) {
      sum = index;
    }
  }
  return sum >= 0 ? sum : product;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * The range an expression must fall in, for the shapes loop bounds take in the
 * corpus: `6.0 + float(q7 >= 50.0)`, `int(clamp(q29, 0.0, 1.0) * 8.0)`.
 * Anything it does not know is unbounded, never guessed.
 */
function provableRange(expression: string, scope: DesugarScope): ValueRange {
  const text = stripOuterParens(expression);
  const literal = parseNumericLiteral(text);
  if (literal !== null) {
    return { min: literal, max: literal };
  }
  if (/^[A-Za-z_]\w*$/u.test(text)) {
    return scope.ranges.get(text) ?? UNBOUNDED;
  }
  if (/^[^()]*(?:<|>)=?[^()]*$/u.test(text)) {
    return { min: 0, max: 1 };
  }
  const at = findBinaryOperator(text);
  if (at > 0) {
    const left = provableRange(text.slice(0, at), scope);
    const right = provableRange(text.slice(at + 1), scope);
    if (text[at] === '+') {
      return { min: left.min + right.min, max: left.max + right.max };
    }
    if (text[at] === '-') {
      return { min: left.min - right.max, max: left.max - right.min };
    }
    const products = [
      left.min * right.min,
      left.min * right.max,
      left.max * right.min,
      left.max * right.max,
    ];
    return products.some(Number.isNaN)
      ? UNBOUNDED
      : { min: Math.min(...products), max: Math.max(...products) };
  }
  const call = text.match(/^(float|int|floor|clamp|max|min)\s*(\([\s\S]*\))$/u);
  if (!call?.[2] || stripOuterParens(call[2]) === call[2]) {
    return UNBOUNDED;
  }
  const args = splitTopLevelCommas(call[2].slice(1, -1)).map((entry) =>
    provableRange(entry, scope),
  );
  const [first = UNBOUNDED, second = UNBOUNDED, third = UNBOUNDED] = args;
  switch (call[1]) {
    case 'clamp':
      return { min: second.min, max: third.max };
    case 'max':
      return {
        min: Math.max(first.min, second.min),
        max: Math.max(first.max, second.max),
      };
    case 'min':
      return {
        min: Math.min(first.min, second.min),
        max: Math.min(first.max, second.max),
      };
    case 'float':
      return first;
    default:
      // int() truncates towards zero and floor() down, both within these.
      return { min: Math.floor(first.min), max: Math.max(first.max, 0) };
  }
}

/** The variable a target writes to, ignoring any index, swizzle or member
 * suffix. */
function targetBaseName(target: string): string {
  return target.split(/[.[]/u)[0] ?? target;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/\/\/[^\n]*/gu, ' ');
}

function skipWhitespace(source: string, cursor: Cursor): void {
  while (cursor.pos < source.length && /\s/u.test(source[cursor.pos] ?? '')) {
    cursor.pos += 1;
  }
}

/**
 * Reads a balanced `(...)`/`{...}` region and returns its inner text, leaving
 * the cursor just past the closing delimiter.
 */
function readBalanced(
  source: string,
  cursor: Cursor,
  open: '(' | '{',
  close: ')' | '}',
): string | null {
  if (source[cursor.pos] !== open) {
    return null;
  }
  let depth = 0;
  const start = cursor.pos;
  while (cursor.pos < source.length) {
    const char = source[cursor.pos];
    if (char === open) {
      depth += 1;
    } else if (char === close) {
      depth -= 1;
      if (depth === 0) {
        const inner = source.slice(start + 1, cursor.pos);
        cursor.pos += 1;
        return inner;
      }
    }
    cursor.pos += 1;
  }
  return null;
}

/** A condition normalized to exactly 0 or 1, so negation stays meaningful. */
function conditionMask(condition: string): string {
  return `step(0.0001, abs(${condition.trim()}))`;
}

function combineMasks(outer: string | null, inner: string): string {
  return outer ? `((${outer}) * (${inner}))` : inner;
}

function negateMask(mask: string): string {
  return `(1.0 - (${mask}))`;
}

function emitStatement(
  statement: string,
  mask: string | null,
  scope: DesugarScope,
  out: string[],
): boolean {
  const trimmed = statement.trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed === 'break') {
    // Only the guard parseGuardedWhile reads itself has a meaning here.
    return false;
  }
  const match = trimmed.match(ASSIGNMENT_PATTERN);
  if (!match) {
    // A declaration with no initializer carries no logic of its own, but its
    // type decides how the variable is initialized if a branch writes to it
    // before anything else does.
    if (recordDeclaration(trimmed, scope)) {
      out.push(trimmed);
      return true;
    }
    // A statement this module cannot rewrite is still a statement. Passing it
    // through unchanged is the only honest option at the top level: the
    // downstream parser may still execute the line or record it as unparsed
    // and send the preset to the raw-GLSL fallback.
    //
    // Dropping it instead was a silent corruption: a body that lost its matrix
    // writes still looked fully parsed, so the preset was classified as
    // directly executable while a mat3 was declared and never assigned. A
    // corpus sweep found 49 presets losing 469 statements this way, every one
    // of them a matrix element write, several rendering black.
    //
    // Under a mask there is no honest pass-through — the statement would run
    // unconditionally — so a branch or loop body refuses instead, and the
    // whole shader falls back.
    if (mask === null && scope.loopDepth === 0) {
      out.push(trimmed);
      return true;
    }
    return false;
  }
  const [, declaration, target, operator, value] = match;
  if (!target || !operator || !value) {
    return false;
  }
  const base = targetBaseName(target);
  recordConstValue(base, target, operator, value, mask, scope);
  if (declaration) {
    // A variable declared inside a branch cannot be read outside it, so
    // computing it unconditionally is safe and keeps later masked assignments
    // to it well-formed.
    scope.declaredTypes.set(base, declaration);
    scope.assigned.add(base);
    out.push(trimmed);
    return true;
  }
  if (!mask) {
    scope.assigned.add(base);
    out.push(trimmed);
    return true;
  }
  if (!scope.assigned.has(base)) {
    // Masked assignment reads the variable's previous value for the untaken
    // case, so it must have one. `bool b; if (c) { b = ...; } else { b = ...; }`
    // is the common shape.
    const zero = ZERO_BY_TYPE[scope.declaredTypes.get(base) ?? 'float'];
    if (!zero) {
      return false;
    }
    out.push(`${base} = ${zero}`);
    scope.assigned.add(base);
  }
  const nextValue =
    operator === '='
      ? `(${value.trim()})`
      : `(${target}) ${operator[0]} (${value.trim()})`;
  out.push(`${target} = if(${mask}, ${nextValue}, ${target})`);
  return true;
}

function parseBranchBody(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  skipWhitespace(source, cursor);
  if (source[cursor.pos] === '{') {
    const inner = readBalanced(source, cursor, '{', '}');
    if (inner === null) {
      return false;
    }
    const innerCursor: Cursor = { pos: 0 };
    if (!parseStatements(inner, innerCursor, mask, depth, scope, out)) {
      return false;
    }
    skipWhitespace(source, cursor);
    if (source[cursor.pos] === ';') {
      cursor.pos += 1;
    }
    return true;
  }
  // Braceless single-statement branch.
  return parseSingleStatement(source, cursor, mask, depth, scope, out);
}

function parseSingleStatement(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  skipWhitespace(source, cursor);
  if (
    source.startsWith('if', cursor.pos) &&
    /\W|^/u.test(source[cursor.pos + 2] ?? ' ')
  ) {
    return parseIf(source, cursor, mask, depth, scope, out);
  }
  if (
    source.startsWith('for', cursor.pos) &&
    /\W|^/u.test(source[cursor.pos + 3] ?? ' ')
  ) {
    return parseFor(source, cursor, mask, depth, scope, out);
  }
  if (/^while\W/u.test(source.slice(cursor.pos, cursor.pos + 6))) {
    return parseGuardedWhile(source, cursor, mask, depth, scope, out);
  }
  const start = cursor.pos;
  while (cursor.pos < source.length) {
    const char = source[cursor.pos];
    if (char === ';') {
      const statement = source.slice(start, cursor.pos);
      cursor.pos += 1;
      return emitStatement(statement, mask, scope, out);
    }
    if (char === '{' || char === '}') {
      return false;
    }
    if (char === '(') {
      if (readBalanced(source, cursor, '(', ')') === null) {
        return false;
      }
      continue;
    }
    cursor.pos += 1;
  }
  // Trailing statement with no terminating semicolon.
  return emitStatement(source.slice(start), mask, scope, out);
}

type LoopPlan = {
  variable: string;
  values: number[];
  isInt: boolean;
  /**
   * What else must hold for an iteration to run, tested before each one. The
   * first failure ends the loop.
   */
  conditions: string[];
};

const LOOP_INIT_PATTERN =
  /^(?:(?:const|highp|mediump|lowp)\s+)*(?:(int|float)\s+)?([A-Za-z_]\w*)\s*=\s*(.+)$/u;

/** `n`, `float(n)` and `int(n)` all name the induction variable. */
const LOOP_OPERAND_PATTERN =
  /^(?:(?:float|int)\s*\(\s*)?([A-Za-z_]\w*)\s*\)?$/u;

const LOOP_COMPARISONS = ['<=', '>=', '<', '>'] as const;

type Comparison = (typeof LOOP_COMPARISONS)[number];

const FLIPPED: Record<Comparison, Comparison> = {
  '<': '>',
  '>': '<',
  '<=': '>=',
  '>=': '<=',
};

function resolveBound(text: string, scope: DesugarScope): number | null {
  const literal = parseNumericLiteral(text);
  if (literal !== null) {
    return literal;
  }
  const named = text.trim().match(LOOP_OPERAND_PATTERN)?.[1];
  if (!named) {
    return null;
  }
  return scope.constValues.get(named) ?? null;
}

/**
 * Reads a `for (init; cond; update)` header and returns the exact list of
 * values the induction variable takes, or null when any of the three parts
 * falls outside the bounded grammar.
 */
function planLoop(header: string, scope: DesugarScope): LoopPlan | null {
  const parts = header.split(';');
  if (parts.length !== 3) {
    return null;
  }
  const [initText, condText, updateText] = parts as [string, string, string];

  const init = initText.trim().match(LOOP_INIT_PATTERN);
  if (!init) {
    return null;
  }
  const declaredType = init[1];
  const variable = init[2] ?? '';
  const start = resolveBound(init[3] ?? '', scope);
  if (!variable || start === null) {
    return null;
  }

  const comparison = LOOP_COMPARISONS.find((candidate) =>
    condText.includes(candidate),
  );
  if (!comparison) {
    return null;
  }
  const [leftText, rightText, ...extra] = condText.split(comparison);
  if (extra.length > 0 || leftText === undefined || rightText === undefined) {
    return null;
  }
  let operator: Comparison = comparison;
  let boundText = rightText;
  if (leftText.trim().match(LOOP_OPERAND_PATTERN)?.[1] !== variable) {
    // `10 > n` reads the same as `n < 10`.
    if (rightText.trim().match(LOOP_OPERAND_PATTERN)?.[1] !== variable) {
      return null;
    }
    operator = FLIPPED[comparison];
    boundText = leftText;
  }
  const step = parseLoopStep(updateText, variable);
  if (step === null || step === 0) {
    return null;
  }

  const conditions: string[] = [];
  let bound = resolveBound(boundText, scope);
  if (bound === null) {
    // Decided at run time: unroll to the most it can be, and test each step.
    bound =
      step > 0 && operator.startsWith('<')
        ? provableRange(boundText, scope).max
        : Infinity;
    if (!Number.isFinite(bound)) {
      return null;
    }
    conditions.push(condText);
  }

  const values: number[] = [];
  for (let value = start; continues(value, operator, bound); value += step) {
    values.push(value);
    if (values.length > MAX_LOOP_TRIP_COUNT) {
      return null;
    }
  }
  const isInt = declaredType !== 'float' && Number.isInteger(step);
  return { variable, values, isInt, conditions };
}

function continues(
  value: number,
  operator: Comparison,
  bound: number,
): boolean {
  switch (operator) {
    case '<':
      return value < bound;
    case '<=':
      return value <= bound;
    case '>':
      return value > bound;
    default:
      return value >= bound;
  }
}

function parseLoopStep(updateText: string, variable: string): number | null {
  const update = updateText.trim();
  const escaped = variable.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`^(?:\\+\\+${escaped}|${escaped}\\+\\+)$`, 'u').test(update)) {
    return 1;
  }
  if (new RegExp(`^(?:--${escaped}|${escaped}--)$`, 'u').test(update)) {
    return -1;
  }
  const compound = update.match(
    new RegExp(`^${escaped}\\s*([+-])=\\s*(.+)$`, 'u'),
  );
  if (compound) {
    const amount = parseNumericLiteral(compound[2] ?? '');
    return amount === null ? null : compound[1] === '-' ? -amount : amount;
  }
  const assigned = update.match(
    new RegExp(`^${escaped}\\s*=\\s*${escaped}\\s*([+-])\\s*(.+)$`, 'u'),
  );
  if (assigned) {
    const amount = parseNumericLiteral(assigned[2] ?? '');
    return amount === null ? null : assigned[1] === '-' ? -amount : amount;
  }
  return null;
}

function formatLoopValue(value: number, isInt: boolean): string {
  if (isInt) {
    return String(value);
  }
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

/**
 * Replaces whole-identifier uses of the induction variable with its value for
 * this iteration. The lookbehind keeps `foo.n` and `n_2` from matching `n`.
 */
function substituteInductionVariable(
  body: string,
  variable: string,
  value: string,
): string {
  const escaped = variable.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return body.replace(
    new RegExp(`(?<![\\w.$])${escaped}(?![\\w$])`, 'gu'),
    value,
  );
}

/** Reads the loop body text, brace-wrapped or a single statement. */
function readLoopBody(source: string, cursor: Cursor): string | null {
  skipWhitespace(source, cursor);
  if (source[cursor.pos] === '{') {
    const inner = readBalanced(source, cursor, '{', '}');
    if (inner === null) {
      return null;
    }
    skipWhitespace(source, cursor);
    if (source[cursor.pos] === ';') {
      cursor.pos += 1;
    }
    return inner;
  }
  const start = cursor.pos;
  while (cursor.pos < source.length) {
    const char = source[cursor.pos];
    if (char === ';') {
      const statement = source.slice(start, cursor.pos);
      cursor.pos += 1;
      return statement;
    }
    if (char === '{' || char === '}') {
      return null;
    }
    if (char === '(') {
      if (readBalanced(source, cursor, '(', ')') === null) {
        return null;
      }
      continue;
    }
    cursor.pos += 1;
  }
  return null;
}

function parseFor(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  if (scope.loopDepth >= MAX_LOOP_NESTING) {
    return false;
  }
  cursor.pos += 3;
  skipWhitespace(source, cursor);
  const header = readBalanced(source, cursor, '(', ')');
  if (header === null) {
    return false;
  }
  const body = readLoopBody(source, cursor);
  if (body === null) {
    return false;
  }
  const plan = planLoop(header, scope);
  if (!plan) {
    return false;
  }
  if (writesVariable(body, plan.variable)) {
    // The body moves the induction variable itself, so the header's trip count
    // is not the real one.
    return false;
  }

  return unrollLoop(plan, body, mask, depth, scope, out);
}

/** Removes parentheses that wrap the whole of `text`. */
function stripOuterParens(text: string): string {
  let current = text.trim();
  while (current.startsWith('(')) {
    const cursor: Cursor = { pos: 0 };
    const inner = readBalanced(current, cursor, '(', ')');
    if (inner === null || cursor.pos !== current.length) {
      break;
    }
    current = inner.trim();
  }
  return current;
}

/** The operands of a top-level `&&` chain, nested chains included. */
function splitConjuncts(condition: string): string[] {
  const text = stripOuterParens(condition);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (depth === 0 && text.startsWith('&&', index)) {
      parts.push(text.slice(start, index));
      index += 1;
      start = index + 1;
    }
  }
  if (parts.length === 0) {
    return [text];
  }
  parts.push(text.slice(start));
  return parts.flatMap(splitConjuncts);
}

/**
 * hlsl2glsl writes `a && b` as a branch, so that `b` is not evaluated when `a`
 * fails: `bool t; if (a) { t = (b); } else { t = bool(0); }`.
 */
const SHORT_CIRCUIT_PATTERN =
  /^bool\s+(\w+)\s*;\s*if\s*\(([^;{}]*)\)\s*\{\s*\1\s*=([^;{}]*);\s*\}\s*else\s*\{\s*\1\s*=\s*(?:bool\s*\(\s*0\s*\)|false)\s*;\s*\}\s*;?$/u;

const BREAK_GUARD_PATTERN = /\{\s*break\s*;\s*\}\s*;?/u;

type GuardedLoop = LoopPlan & { body: string };

/**
 * Reads the loop hlsl2glsl emits for an HLSL `for`/`while`:
 *
 *     while (true) { if (!(n < 30 && more)) { break; } …; n++; }
 *
 * as a counted loop with an extra stop condition. Null unless the counter's
 * whole range is known, since a loop cut short would draw the wrong picture.
 */
function planGuardedLoop(
  source: string,
  scope: DesugarScope,
): GuardedLoop | null {
  const guard = source.match(BREAK_GUARD_PATTERN);
  if (guard?.index === undefined || source.split('break').length !== 2) {
    return null;
  }
  const head = source.slice(0, guard.index);
  const ifIndex = head.lastIndexOf('if');
  const cursor: Cursor = { pos: ifIndex + 2 };
  skipWhitespace(head, cursor);
  const exitText = ifIndex < 0 ? null : readBalanced(head, cursor, '(', ')');
  if (exitText === null || head.slice(cursor.pos).trim()) {
    return null;
  }

  const exit = stripOuterParens(exitText);
  const before = head.slice(0, ifIndex).trim();
  // Each entry is a comparison that keeps the loop going, or one that ends it.
  let conditions: string[];
  let endsLoop = false;
  if (exit.startsWith('!')) {
    const kept = stripOuterParens(exit.slice(1));
    const circuit = before.match(SHORT_CIRCUIT_PATTERN);
    if (circuit && circuit[1] === kept) {
      conditions = [
        ...splitConjuncts(circuit[2] ?? ''),
        ...splitConjuncts(circuit[3] ?? ''),
      ];
    } else if (before) {
      return null;
    } else {
      conditions = splitConjuncts(kept);
    }
  } else if (before) {
    return null;
  } else {
    conditions = [exit];
    endsLoop = true;
  }

  // The counter's step has to be the last thing the body does.
  const rest = source
    .slice(guard.index + guard[0].length)
    .trim()
    .replace(/;$/u, '');
  const lastBreak = rest.lastIndexOf(';');
  const update = rest.slice(lastBreak + 1).trim();
  const body = rest.slice(0, lastBreak + 1);
  const counter = update.match(/^(?:\+\+|--)?([A-Za-z_]\w*)/u)?.[1];
  const start = counter ? scope.constValues.get(counter) : undefined;
  if (!counter || start === undefined || writesVariable(body, counter)) {
    return null;
  }
  const step = parseLoopStep(
    update.replace(
      /^(\w+\s*=)([\s\S]*)$/u,
      (_, target, value) => `${target} ${stripOuterParens(value)}`,
    ),
    counter,
  );
  if (!step) {
    return null;
  }

  for (const [index, condition] of conditions.entries()) {
    const comparison = LOOP_COMPARISONS.find((entry) =>
      condition.includes(entry),
    );
    const [left = '', right = '', ...extra] = comparison
      ? condition.split(comparison)
      : [];
    const bound = resolveBound(right, scope);
    if (
      !comparison ||
      extra.length > 0 ||
      left.trim().match(LOOP_OPERAND_PATTERN)?.[1] !== counter ||
      bound === null
    ) {
      continue;
    }
    const values: number[] = [];
    for (
      let value = start;
      continues(value, comparison, bound) !== endsLoop;
      value += step
    ) {
      values.push(value);
      if (values.length > MAX_LOOP_TRIP_COUNT) {
        return null;
      }
    }
    return {
      variable: counter,
      values,
      isInt:
        scope.declaredTypes.get(counter) === 'int' ||
        /(?:\+\+|--)$/u.test(update),
      conditions: conditions.filter((_, other) => other !== index),
      body,
    };
  }
  return null;
}

function writesVariable(body: string, variable: string): boolean {
  const escaped = variable.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(
    `(?<![\\w.$])${escaped}\\s*(?:[+\\-*/]?=[^=]|\\+\\+|--)`,
    'u',
  ).test(body);
}

/**
 * Emits the body once per iteration with the counter replaced by its value. A
 * stop condition other than the counter becomes a running flag that masks
 * every later iteration, the same way a branch is masked.
 */
function unrollLoop(
  plan: LoopPlan,
  body: string,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  scope.loopDepth += 1;
  try {
    let running: string | null = null;
    if (plan.conditions.length > 0) {
      running = `${plan.variable}_running`;
      scope.declaredTypes.set(running, 'float');
      scope.assigned.add(running);
      out.push(`${running} = 1.0`);
    }
    for (const value of plan.values) {
      const atThisStep = (text: string) =>
        substituteInductionVariable(
          text,
          plan.variable,
          formatLoopValue(value, plan.isInt),
        );
      for (const condition of plan.conditions) {
        out.push(
          `${running} = ${running} * ${conditionMask(atThisStep(condition))}`,
        );
      }
      if (
        !parseStatements(
          atThisStep(body),
          { pos: 0 },
          running ? combineMasks(mask, running) : mask,
          depth,
          scope,
          out,
        ) ||
        out.length > MAX_UNROLLED_STATEMENTS
      ) {
        return false;
      }
    }
  } finally {
    scope.loopDepth -= 1;
  }
  return true;
}

/** Unrolls a guarded `while (true)`; see planGuardedLoop. */
function parseGuardedWhile(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  if (scope.loopDepth >= MAX_LOOP_NESTING) {
    return false;
  }
  cursor.pos += 'while'.length;
  skipWhitespace(source, cursor);
  if (readBalanced(source, cursor, '(', ')')?.trim() !== 'true') {
    return false;
  }
  const loopSource = readLoopBody(source, cursor);
  const plan = loopSource === null ? null : planGuardedLoop(loopSource, scope);
  // After an early stop the counter's value is known only at run time.
  if (
    !plan ||
    new RegExp(`\\b${plan.variable}\\b`, 'u').test(source.slice(cursor.pos))
  ) {
    return false;
  }
  scope.constValues.delete(plan.variable);
  return unrollLoop(plan, plan.body, mask, depth, scope, out);
}

function parseIf(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  if (depth >= MAX_BRANCH_DEPTH) {
    return false;
  }
  cursor.pos += 2;
  skipWhitespace(source, cursor);
  const condition = readBalanced(source, cursor, '(', ')');
  if (condition === null || !condition.trim()) {
    return false;
  }
  const branchMask = conditionMask(condition);
  if (
    !parseBranchBody(
      source,
      cursor,
      combineMasks(mask, branchMask),
      depth + 1,
      scope,
      out,
    )
  ) {
    return false;
  }
  const afterThen = cursor.pos;
  skipWhitespace(source, cursor);
  if (!source.startsWith('else', cursor.pos)) {
    cursor.pos = afterThen;
    return true;
  }
  cursor.pos += 4;
  return parseBranchBody(
    source,
    cursor,
    combineMasks(mask, negateMask(branchMask)),
    depth + 1,
    scope,
    out,
  );
}

function parseStatements(
  source: string,
  cursor: Cursor,
  mask: string | null,
  depth: number,
  scope: DesugarScope,
  out: string[],
): boolean {
  while (cursor.pos < source.length) {
    skipWhitespace(source, cursor);
    if (cursor.pos >= source.length) {
      return true;
    }
    const char = source[cursor.pos];
    if (char === ';') {
      cursor.pos += 1;
      continue;
    }
    if (char === '}') {
      return false;
    }
    if (char === '{') {
      // A bare block introduces no control flow; flatten it in place.
      if (depth >= MAX_BRANCH_DEPTH) {
        return false;
      }
      const inner = readBalanced(source, cursor, '{', '}');
      if (inner === null) {
        return false;
      }
      if (!parseStatements(inner, { pos: 0 }, mask, depth + 1, scope, out)) {
        return false;
      }
      continue;
    }
    if (!parseSingleStatement(source, cursor, mask, depth, scope, out)) {
      return false;
    }
  }
  return true;
}

/**
 * Rewrites `if`/`else` blocks in a shader body as masked assignments. Returns
 * null when the body has no branches to flatten, or uses a construct outside
 * the supported grammar.
 */
export function desugarShaderBranches(body: string): string | null {
  if (!branchDesugarEnabled) {
    return null;
  }
  if (!/\b(?:if|for|while)\s*\(/u.test(body)) {
    return null;
  }
  const source = stripComments(body);
  if (REJECTED_KEYWORDS.test(source)) {
    return null;
  }
  const out: string[] = [];
  const scope: DesugarScope = {
    declaredTypes: new Map<string, string>(),
    assigned: new Set<string>(),
    constValues: new Map<string, number>(),
    ranges: new Map<string, ValueRange>(),
    loopDepth: 0,
  };
  if (!parseStatements(source, { pos: 0 }, null, 0, scope, out)) {
    return null;
  }
  if (out.length === 0) {
    return null;
  }
  return `${out.join(';\n')};`;
}
