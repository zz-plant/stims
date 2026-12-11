/**
 * Original-versus-folded execution (#1778).
 *
 * The folder runs before every evaluation tier, so interpreter/JIT/backend
 * agreement cannot catch a rewrite they all inherit. These tests evaluate the
 * authored, unfolded tree as the reference and require the folded tree to
 * leave the same observable state: the expression's value (compared with
 * `Object.is`, so signed zero and NaN count), every variable, the RNG state
 * and the megabuf/gmegabuf contents.
 *
 * Supported EEL semantics the folder must preserve, as the CPU interpreter
 * implements them:
 * - Assignment is an expression. `q1 = 5` nested anywhere writes `q1`, and a
 *   reduction that drops its operand drops the write.
 * - `rand()` and `randint()` advance one shared RNG state per call, in program
 *   order. Dropping a call shifts every later draw.
 * - `megabuf(i) = v` and `gmegabuf(i) = v` are writes; reads are pure.
 * - `if(c, a, b)`, `?:`, `&&` and `||` evaluate only the taken branch.
 * - Arithmetic is IEEE double. Intermediates are not clamped: `exp(1000)` is
 *   Infinity inside an expression, and only `^`, `pow()`, an assignment and the
 *   statement result clamp a non-finite value to 0. Signed zero is
 *   observable through `atan2()`, and NaN through comparisons.
 */
import { describe, expect, test } from 'bun:test';
import {
  foldExpression,
  foldProgramBlock,
} from '../src/compiler/ast-constant-fold.ts';
import {
  EEL_RNG_DIVISOR,
  EEL_RNG_INCREMENT,
  EEL_RNG_MULTIPLIER,
  type EelEvalHelpers,
} from '../src/compiler/eel-function-table.ts';
import {
  evaluateMilkdropExpression,
  parseMilkdropExpression,
} from '../src/expression.ts';
import type { MilkdropExpressionNode } from '../src/types.ts';

type Observation = {
  value: number;
  env: Record<string, number>;
  rngState: number;
  megabuf: [number, number][];
  gmegabuf: [number, number][];
};

function parse(source: string): MilkdropExpressionNode {
  const parsed = parseMilkdropExpression(source, 1);
  expect(parsed.diagnostics).toEqual([]);
  if (!parsed.value) throw new Error(`failed to parse ${source}`);
  return parsed.value;
}

function run(
  node: MilkdropExpressionNode,
  env: Record<string, number>,
): Observation {
  const state = { ...env };
  let rngState = 12345;
  const megabuf = new Map<number, number>();
  const gmegabuf = new Map<number, number>();
  const helpers: EelEvalHelpers = {
    nextRandom: () => {
      rngState =
        (Math.imul(rngState, EEL_RNG_MULTIPLIER) + EEL_RNG_INCREMENT) >>> 0;
      return rngState / EEL_RNG_DIVISOR;
    },
    megabuf: (index) => megabuf.get(Math.trunc(index)) ?? 0,
    gmegabuf: (index) => gmegabuf.get(Math.trunc(index)) ?? 0,
    megabufWrite: (index, value) => megabuf.set(index, value),
    gmegabufWrite: (index, value) => gmegabuf.set(index, value),
  };
  const value = evaluateMilkdropExpression(node, state, helpers);
  return {
    value,
    env: state,
    rngState,
    megabuf: [...megabuf.entries()].sort((a, b) => a[0] - b[0]),
    gmegabuf: [...gmegabuf.entries()].sort((a, b) => a[0] - b[0]),
  };
}

function expectSameObservation(
  source: string,
  env: Record<string, number> = {},
) {
  const original = parse(source);
  const folded = foldExpression(original);
  const reference = run(original, env);
  const actual = run(folded, env);
  // Object.is distinguishes -0 from 0 and treats NaN as equal to itself.
  expect({ source, value: Object.is(actual.value, reference.value) }).toEqual({
    source,
    value: true,
  });
  expect(actual.env).toEqual(reference.env);
  expect(actual.rngState).toBe(reference.rngState);
  expect(actual.megabuf).toEqual(reference.megabuf);
  expect(actual.gmegabuf).toEqual(reference.gmegabuf);
}

function expectFoldsTo(source: string, expected: string) {
  expect(foldExpression(parse(source))).toEqual(parse(expected));
}

describe('constant folding preserves observable state (#1778)', () => {
  describe('operand-eliminating reductions keep side effects', () => {
    test.each([
      ['(q1 = 5) * 0'],
      ['0 * (q1 = 5)'],
      ['(q1 = 5) ^ 0'],
      ['0 ^ (q1 = 5)'],
      ['1 ^ (q1 = 5)'],
      ['(q1 = q2 = 3) * 0 + q1'],
    ])('nested assignment in %s', (source) => {
      expectSameObservation(source, { q1: 1, q2: 1 });
    });

    test.each([
      ['rand(10) * 0'],
      ['0 * randint(10)'],
      ['rand(10) ^ 0'],
      ['1 ^ rand(10)'],
    ])('RNG consumption in %s', (source) => {
      expectSameObservation(source);
    });

    test.each([['(megabuf(2) = 7) * 0'], ['(gmegabuf(3) = 7) ^ 0']])(
      'buffer write in %s',
      (source) => {
        expectSameObservation(source);
      },
    );

    test.each([
      ['if(q1, q2 = 1, q2 = 2) * 0'],
      ['(q1 ? q2 = 1 : q2 = 2) ^ 0'],
      ['(q1 && (q2 = 9)) * 0'],
    ])('lazy branch with an effect in %s', (source) => {
      expectSameObservation(source, { q1: 1, q2: 0 });
      expectSameObservation(source, { q1: 0, q2: 0 });
    });
  });

  describe('runtime values the reduction assumed away', () => {
    test.each([[0], [2], [-1], [0.5]])('0 ^ x at x = %p', (x) => {
      expectSameObservation('0 ^ q1', { q1: x });
    });

    test('signed zero survives x * 0 (atan2 tells -0 from 0)', () => {
      expectSameObservation('atan2(q1 * 0, -1)', { q1: -1 });
      expectSameObservation('atan2(0 * q1, -1)', { q1: -1 });
    });

    test('signed zero survives x + 0 and 0 - x', () => {
      expectSameObservation('atan2(-q1 + 0, -1)', { q1: 0 });
      expectSameObservation('atan2(0 + -q1, -1)', { q1: 0 });
      expectSameObservation('atan2(0 - q1, -1)', { q1: 0 });
    });

    test('subtracting negative zero from negative zero yields positive zero', () => {
      expectSameObservation('atan2(-q1 - -0, -1)', { q1: 0 });
    });

    test('an overflowed operand is not assumed finite', () => {
      // exp(1000) is Infinity mid-expression; Infinity * 0 is NaN.
      expectSameObservation('exp(q1) * 0 < 1', { q1: 1000 });
      // `^` clamps its non-finite result to 0; the bare operand is not clamped.
      expectSameObservation('exp(q1) ^ 1 > 1', { q1: 1000 });
      // 1 ^ Infinity is NaN in IEEE, which `^` clamps to 0.
      expectSameObservation('1 ^ exp(q1)', { q1: 1000 });
    });
  });

  describe('literal folding matches the runtime', () => {
    test('an overflowing literal expression is not clamped early', () => {
      expectSameObservation('exp(1000) > 1');
      expectSameObservation('10 ^ 200 * 10 ^ 200 > 1');
    });

    test.each([
      ['frac(-1.25)'],
      ['frac(2.75)'],
      ['equal(0, 0.00001)'],
      ['sigmoid(1)'],
      ['trunc(2.5)'],
      ['cbrt(8)'],
      ['radical(8, 3)'],
      ['qurgb(1)'],
      ['fmod(7, 3)'],
      ['lerp(0, 10, 0.25)'],
      ['min(3, 1, 2)'],
      ['mod(-7, 3)'],
      ['7 % -3'],
      ['-7 % 0'],
      ['!0.000001'],
      ['0.000001 && 1'],
      ['1 == 1.0000001'],
      ['sqrt(-4)'],
      ['log(0)'],
      ['invsqrt(0)'],
      ['pow(-8, 1/3)'],
    ])('%s', (source) => {
      expectSameObservation(source);
    });
  });

  describe('safe folds are retained', () => {
    test.each([
      ['q1 * 1', 'q1'],
      ['1 * q1', 'q1'],
      ['q1 / 1', 'q1'],
      ['q1 - 0', 'q1'],
      ['q1 ^ 0', '1'],
      ['sin(q1) ^ 0', '1'],
      ['2 * 3', '6'],
      ['sqrt(4) + abs(-1.5)', '3.5'],
      ['q1 * (2 - 1)', 'q1'],
    ])('%s folds to %s', (source, expected) => {
      expectFoldsTo(source, expected);
      expectSameObservation(source, { q1: -0.75 });
    });

    test('pi folds while the preset leaves it alone', () => {
      expect(foldExpression(parse('pi * 2'))).toEqual({
        type: 'literal',
        value: Math.PI * 2,
      });
    });
  });

  test('a folded block leaves the same state as the authored one', () => {
    const sources = [
      'q1 = (q2 = 4) * 0',
      'q3 = rand(5) ^ 0 + rand(5)',
      'q4 = 0 ^ q5',
      'q6 = atan2(q7 * 0, -1)',
    ];
    const statements = sources.map((source) => {
      const [target, ...rest] = source.split('=');
      return {
        target: (target ?? '').trim(),
        expression: parse(rest.join('=')),
        line: 1,
        source,
      };
    });
    const block = { statements, sourceLines: sources } as unknown as Parameters<
      typeof foldProgramBlock
    >[0];
    const folded = foldProgramBlock(block);
    const runBlock = (b: typeof block) => {
      const env: Record<string, number> = { q5: 0, q7: -2 };
      let rngState = 99;
      const helpers: EelEvalHelpers = {
        nextRandom: () => {
          rngState =
            (Math.imul(rngState, EEL_RNG_MULTIPLIER) + EEL_RNG_INCREMENT) >>> 0;
          return rngState / EEL_RNG_DIVISOR;
        },
      };
      for (const stmt of b.statements as unknown as {
        target: string;
        expression: MilkdropExpressionNode;
      }[]) {
        env[stmt.target] = evaluateMilkdropExpression(
          stmt.expression,
          env,
          helpers,
        );
      }
      return { env, rngState };
    };
    const reference = runBlock(block);
    const actual = runBlock(folded);
    expect(actual.rngState).toBe(reference.rngState);
    expect(Object.keys(actual.env).sort()).toEqual(
      Object.keys(reference.env).sort(),
    );
    for (const key of Object.keys(reference.env)) {
      expect({
        key,
        same: Object.is(actual.env[key], reference.env[key]),
      }).toEqual({ key, same: true });
    }
  });
});
