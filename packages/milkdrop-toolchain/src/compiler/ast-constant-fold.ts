/**
 * AST Constant Folding & Algebraic Simplification Pass
 *
 * Performs compile-time optimizations over EEL2 expression trees before
 * JIT/WGSL code emission:
 *
 * - **Literal folding:** `2 * 3.14159265` → `6.2831853`
 * - **Pure intrinsic folding:** `sqrt(4)` → `2`, `abs(-1.5)` → `1.5`
 * - **Identity reduction:** `x * 1` → `x`, `x - 0` → `x`, `x ^ 0` → `1`
 *   (only the reductions that are exact for every double; see `foldBinary`)
 *
 * Operates on `MilkdropExpressionNode` trees produced by the EEL2 parser.
 * Must not mutate the original tree — returns a new (or the same) node.
 *
 * The pass is idempotent and can be applied to both per-frame and per-pixel
 * program blocks. It does NOT evaluate expressions that reference runtime
 * state (variables, signal fields, registers, rand, megabuf/gmegabuf) —
 * only fully-static subexpressions are folded.
 */

import type { MilkdropExpressionNode } from '../types.ts';
import {
  EEL_BINARY_OPERATORS,
  EEL_UNARY_OPERATORS,
  evaluateEelCall,
  getEelFunctionSpec,
} from './eel-function-table.ts';

/**
 * EEL functions whose value depends only on their arguments and which have no
 * effect. A call to one with all-literal arguments folds by running the
 * runtime's own implementation (`evaluateEelCall`), so the folded value is the
 * value every tier would have computed. Names the runtime does not implement
 * are absent on purpose: the interpreter evaluates them to 0, and folding them
 * to a "better" value would make the folded program disagree with the same
 * call on a runtime argument (#1778).
 *
 * `rand`/`randint` advance the RNG; `megabuf`/`gmegabuf` read mutable
 * buffers. Neither is listed.
 */
const PURE_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'abs',
  'sqrt',
  'invsqrt',
  'pow',
  'mod',
  'fmod',
  'min',
  'max',
  'mix',
  'lerp',
  'floor',
  'ceil',
  'int',
  'sqr',
  'clamp',
  'step',
  'smoothstep',
  'log',
  'log10',
  'exp',
  'sigmoid',
  'sign',
  'equal',
  'above',
  'below',
  'bor',
  'band',
  'bnot',
  'frac',
]);

function isAllLiterals(args: readonly MilkdropExpressionNode[]): boolean {
  return args.every((a) => a.type === 'literal');
}

/**
 * Folding replaces a computation with its value only when that value is
 * finite. EEL does not clamp intermediates (`exp(1000) > 1` is 1 at runtime),
 * so a literal Infinity or NaN would have to survive in the tree for the
 * folded program to agree, and emitters cannot write one. Leaving the
 * expression in place keeps the runtime's answer.
 */
function finiteLiteral(value: number | null): MilkdropExpressionNode | null {
  if (value === null || !Number.isFinite(value)) return null;
  return { type: 'literal', value };
}

/** Try to evaluate a pure function call with literal arguments. */
function tryFoldFunction(
  name: string,
  args: readonly MilkdropExpressionNode[],
): MilkdropExpressionNode | null {
  if (!PURE_FUNCTIONS.has(name) || !getEelFunctionSpec(name)?.interp) {
    return null;
  }
  const values = args.map((a) => (a.type === 'literal' ? a.value : NaN));
  if (values.some((v) => !Number.isFinite(v))) return null;
  return finiteLiteral(evaluateEelCall(name, values, {}));
}

/**
 * True when evaluating `node` can change nothing but its own value: no
 * assignment (including a megabuf/gmegabuf store), no RNG draw, and no call
 * the folder does not know to be pure. Lazy `if` and `&&`/`||` count as
 * effect-free only when every branch is, since a reduction that drops the
 * expression drops whichever branch would have run.
 */
function isEffectFree(node: MilkdropExpressionNode, depth = 0): boolean {
  if (depth > 200) return false;
  switch (node.type) {
    case 'literal':
    case 'identifier':
      return true;
    case 'unary':
      return isEffectFree(node.operand, depth + 1);
    case 'binary':
      return (
        node.operator !== '=' &&
        isEffectFree(node.left, depth + 1) &&
        isEffectFree(node.right, depth + 1)
      );
    case 'call': {
      const name = node.name.toLowerCase();
      const pureCall =
        PURE_FUNCTIONS.has(name) ||
        name === 'if' ||
        name === 'exec2' ||
        name === 'exec3' ||
        name === 'megabuf' ||
        name === 'gmegabuf';
      return pureCall && node.args.every((arg) => isEffectFree(arg, depth + 1));
    }
  }
}

function foldUnary(
  operator: string,
  operand: MilkdropExpressionNode,
): MilkdropExpressionNode {
  if (operand.type === 'literal') {
    const interp = EEL_UNARY_OPERATORS[operator]?.interp;
    const folded = interp ? finiteLiteral(interp(operand.value)) : null;
    if (folded) return folded;
  }
  return { type: 'unary', operator: operator as '+' | '-' | '!', operand };
}

const CLOSE_FACTOR = 0.00001;

function foldLiteralBinary(
  operator: string,
  l: number,
  r: number,
): number | null {
  // `&&`/`||` short-circuit in every tier and so have no table entry; with
  // two literals there is nothing to skip.
  if (operator === '&&') {
    return Math.abs(l) > CLOSE_FACTOR && Math.abs(r) > CLOSE_FACTOR ? 1 : 0;
  }
  if (operator === '||') {
    return Math.abs(l) > CLOSE_FACTOR || Math.abs(r) > CLOSE_FACTOR ? 1 : 0;
  }
  const interp = EEL_BINARY_OPERATORS[operator]?.interp;
  return interp ? interp(l, r) : null;
}

/**
 * Identity reductions, restricted to the ones that are exact for every IEEE
 * double the runtime can produce, including -0, NaN and ±Infinity, and that
 * keep every operand's effects (#1778):
 *
 * - `x - (+0) → x`, `x * 1 → x`, `1 * x → x`, `x / 1 → x`: exact.
 * - `x ^ 0 → 1`: `^` clamps, and `v ** 0` is 1 for every v including NaN,
 *   so only the dropped operand's effects matter; it must be effect-free.
 *
 * Rejected, each reproduced in `ast-constant-fold-semantics.test.ts`:
 * - `x + 0`, `0 + x` (-0 + 0 is +0) and `0 - x` (0 - 0 is +0, -(0) is -0):
 *   signed zero is observable through `atan2`.
 * - `x - (-0) → x`: -0 - (-0) is +0.
 * - `x * 0`, `0 * x`: the result is -0 for negative x and NaN for an
 *   overflowed x, and the operand's effects are dropped.
 * - `x ^ 1 → x`: `^` clamps a non-finite base to 0; the bare operand does not.
 * - `0 ^ x → 0`: wrong at x = 0, where the runtime gives 1.
 * - `1 ^ x → 1`: wrong for an overflowed x (1 ** Infinity is NaN, clamped to 0).
 */
function foldBinary(
  operator: string,
  left: MilkdropExpressionNode,
  right: MilkdropExpressionNode,
): MilkdropExpressionNode | null {
  if (left.type === 'literal' && right.type === 'literal') {
    return finiteLiteral(foldLiteralBinary(operator, left.value, right.value));
  }

  if (right.type === 'literal') {
    const r = right.value;
    switch (operator) {
      case '-':
        if (Object.is(r, 0)) return left;
        break;
      case '*':
        if (r === 1) return left;
        break;
      case '/':
        if (r === 1) return left;
        break;
      case '^':
        if (r === 0 && isEffectFree(left)) return { type: 'literal', value: 1 };
        break;
    }
  }

  if (left.type === 'literal' && operator === '*' && left.value === 1) {
    return right;
  }

  return null;
}

const EMPTY_NAMES: ReadonlySet<string> = new Set<string>();

/**
 * Names the program writes to, lowercased. A written name is never treated as
 * a compile-time constant, because a later read of it must see the assigned
 * value rather than the builtin one.
 *
 * Deliberately flow-insensitive: a single assignment anywhere in the block
 * (including inside a loop or conditional body) disqualifies the name for the
 * whole block. Reads that precede the first write lose a fold they could have
 * kept; nothing loses correctness.
 */
export function collectAssignedNames(
  statements: readonly import('../types.ts').MilkdropCompiledStatement[],
  inherited: ReadonlySet<string> = EMPTY_NAMES,
): ReadonlySet<string> {
  const names = new Set<string>(inherited);
  const visitExpression = (node: MilkdropExpressionNode): void => {
    switch (node.type) {
      case 'binary':
        if (node.operator === '=' && node.left.type === 'identifier') {
          names.add(node.left.name.toLowerCase());
        }
        visitExpression(node.left);
        visitExpression(node.right);
        return;
      case 'unary':
        visitExpression(node.operand);
        return;
      case 'call':
        node.args.forEach(visitExpression);
        return;
      default:
    }
  };
  const visitStatement = (
    stmt: import('../types.ts').MilkdropCompiledStatement,
  ): void => {
    if (stmt.control) {
      if (stmt.control.count) visitExpression(stmt.control.count);
      if (stmt.control.condition) visitExpression(stmt.control.condition);
      stmt.control.body.forEach(visitStatement);
      return;
    }
    names.add(stmt.target.toLowerCase());
    if (stmt.targetExpression) visitExpression(stmt.targetExpression);
    visitExpression(stmt.expression);
  };
  statements.forEach(visitStatement);
  return names;
}

/**
 * Recursively fold an expression tree. Returns a (possibly simplified) node.
 * Does not mutate the input.
 */
export function foldExpression(
  node: MilkdropExpressionNode,
  shadowed: ReadonlySet<string> = EMPTY_NAMES,
  depth = 0,
): MilkdropExpressionNode {
  if (depth > 200) {
    return node;
  }
  switch (node.type) {
    case 'literal':
      return node;

    case 'identifier': {
      const name = node.name.toLowerCase();
      // Resolve known constants inline — but only while the preset leaves
      // them alone. MilkDrop lets a program assign `pi`/`e` like any other
      // variable, and presets do (`per_pixel_1=pi=3.14159;`). Inlining the
      // builtin value there would silently ignore the override.
      if (shadowed.has(name)) return node;
      if (name === 'pi') return { type: 'literal', value: Math.PI };
      if (name === 'e') return { type: 'literal', value: Math.E };
      return node;
    }

    case 'unary': {
      const operand = foldExpression(node.operand, shadowed, depth + 1);
      const simplified = foldUnary(node.operator, operand);
      return simplified;
    }

    case 'binary': {
      // Do not fold assignment operators — they have side effects
      if (node.operator === '=') {
        const left = foldExpression(node.left, shadowed, depth + 1);
        const right = foldExpression(node.right, shadowed, depth + 1);
        return { type: 'binary', operator: '=', left, right };
      }

      const left = foldExpression(node.left, shadowed, depth + 1);
      const right = foldExpression(node.right, shadowed, depth + 1);
      const folded = foldBinary(node.operator, left, right);
      if (folded) return folded;
      return { type: 'binary', operator: node.operator, left, right };
    }

    case 'call': {
      const name = node.name.toLowerCase();
      const args = node.args.map((arg) =>
        foldExpression(arg, shadowed, depth + 1),
      );

      // Fold pure functions with all-literal args
      if (isAllLiterals(args)) {
        const folded = tryFoldFunction(name, args);
        if (folded) return folded;
      }

      return { type: 'call', name: node.name, args };
    }
  }
}

/**
 * Fold all expressions in a compiled statement (including the target
 * expression for buffer stores and control-flow sub-statements).
 */
export function foldStatement(
  stmt: import('../types.ts').MilkdropCompiledStatement,
  shadowed: ReadonlySet<string> = EMPTY_NAMES,
): import('../types.ts').MilkdropCompiledStatement {
  const expression = foldExpression(stmt.expression, shadowed);
  const targetExpression = stmt.targetExpression
    ? foldExpression(stmt.targetExpression, shadowed)
    : undefined;
  const control = stmt.control
    ? foldControlFlow(stmt.control, shadowed)
    : undefined;

  if (
    expression === stmt.expression &&
    targetExpression === stmt.targetExpression &&
    control === stmt.control
  ) {
    return stmt;
  }

  return {
    ...stmt,
    expression,
    targetExpression,
    control,
  };
}

function foldControlFlow(
  control: import('../types.ts').MilkdropControlFlowStatement,
  shadowed: ReadonlySet<string> = EMPTY_NAMES,
): import('../types.ts').MilkdropControlFlowStatement {
  const count = control.count
    ? foldExpression(control.count, shadowed)
    : undefined;
  const condition = control.condition
    ? foldExpression(control.condition, shadowed)
    : undefined;
  const body = control.body.map((stmt) => foldStatement(stmt, shadowed));

  if (
    count === control.count &&
    condition === control.condition &&
    body === control.body
  ) {
    return control;
  }

  return { ...control, count, condition, body };
}

/**
 * Fold all expressions in a program block. Returns a new block with simplified
 * expressions; the original is not mutated.
 */
export function foldProgramBlock(
  block: import('../types.ts').MilkdropProgramBlock,
  shadowed: ReadonlySet<string> = EMPTY_NAMES,
): import('../types.ts').MilkdropProgramBlock {
  const blockShadowed = collectAssignedNames(block.statements, shadowed);
  const statements = block.statements.map((stmt) =>
    foldStatement(stmt, blockShadowed),
  );
  if (statements.every((stmt, index) => stmt === block.statements[index])) {
    return block;
  }
  return { ...block, statements };
}
