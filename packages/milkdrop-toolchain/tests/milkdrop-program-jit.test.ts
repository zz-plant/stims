import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MilkdropProgramBlock } from '../src/common-types.ts';
import {
  advanceEelRng,
  type EelRngCell,
  MILKDROP_EEL_CLOSE_FACTOR,
  toMilkdropBufferIndex,
} from '../src/compiler/eel-function-table.ts';
import { compileMilkdropPresetSource } from '../src/compiler.ts';
import {
  evaluateMilkdropExpression,
  parseMilkdropStatement,
} from '../src/expression.ts';
import {
  __setJitAvailableForTests,
  compileMilkdropProgram,
  MILKDROP_GMEGABUF_SIZE,
  MILKDROP_MEGABUF_SIZE,
  type MilkdropLoopBudget,
  prewarmMilkdropPrograms,
} from '../src/expression-jit.ts';

type Scope = Record<string, number>;

type RunResult = {
  env: Scope;
  state: Scope;
  registers: Scope;
  locals: Scope | null;
  megabuf: Float32Array;
  gmegabuf: Float32Array;
};

function makeRandom() {
  let seed = 12345;
  return () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

/**
 * Mirrors the statement-at-a-time semantics the VM used before program blocks
 * were compiled as a unit, so the compiled output can be diffed against it.
 */
const INTERPRETER_LOOP_CAP = 2_097_152;

type InterpreterGuard = { value: number };

function executeStatement(
  statement: MilkdropProgramBlock['statements'][number],
  scopes: RunResult,
  helpers: {
    nextRandom: () => number;
    megabuf: (index: number) => number;
    gmegabuf: (index: number) => number;
  },
  guard: InterpreterGuard,
) {
  if (statement.control) {
    const { kind, body } = statement.control;
    if (kind === 'loop') {
      let count = statement.control.count
        ? evaluateMilkdropExpression(
            statement.control.count,
            scopes.env,
            helpers,
          )
        : INTERPRETER_LOOP_CAP;
      count = Math.min(
        INTERPRETER_LOOP_CAP,
        Math.max(0, Math.trunc(count) || 0),
      );
      for (let i = 0; i < count && guard.value < INTERPRETER_LOOP_CAP; i += 1) {
        guard.value += 1;
        for (const inner of body) {
          executeStatement(inner, scopes, helpers, guard);
        }
      }
    } else {
      while (guard.value < INTERPRETER_LOOP_CAP) {
        const cond = statement.control.condition
          ? evaluateMilkdropExpression(
              statement.control.condition,
              scopes.env,
              helpers,
            )
          : 1;
        // Close-factor truthiness, as ns-eel2's repeatwhile stub does.
        if (!(Math.abs(cond) > MILKDROP_EEL_CLOSE_FACTOR)) {
          break;
        }
        guard.value += 1;
        for (const inner of body) {
          executeStatement(inner, scopes, helpers, guard);
        }
      }
    }
    return;
  }

  const { env, state, registers, locals, megabuf, gmegabuf } = scopes;
  const value = evaluateMilkdropExpression(statement.expression, env, helpers);
  const targetIndex = statement.targetExpression
    ? evaluateMilkdropExpression(statement.targetExpression, env, helpers)
    : undefined;

  if (statement.target === 'megabuf' || statement.target === 'gmegabuf') {
    const buffer = statement.target === 'megabuf' ? megabuf : gmegabuf;
    const size =
      statement.target === 'megabuf'
        ? MILKDROP_MEGABUF_SIZE
        : MILKDROP_GMEGABUF_SIZE;
    const normalized = toMilkdropBufferIndex(targetIndex ?? 0);
    if (normalized >= 0 && normalized < size) {
      buffer[normalized] = value;
    }
  } else {
    const normalizedTarget = statement.target.toLowerCase();
    const registerMatch = normalizedTarget.match(/^([qt])(\d+)$/u);
    if (locals && registerMatch?.[1] !== 'q') {
      locals[statement.target] = value;
    } else if (registerMatch) {
      registers[normalizedTarget] = value;
    } else {
      state[statement.target] = value;
    }
  }

  env[statement.target] = value;
}

function runInterpreted(
  block: MilkdropProgramBlock,
  scopes: RunResult,
  rng?: EelRngCell,
): RunResult {
  const nextRandom = rng ? () => advanceEelRng(rng) : makeRandom();
  const helpers = {
    nextRandom,
    megabuf: (index: number) => {
      const normalized = Math.trunc(index);
      return normalized >= 0 && normalized < MILKDROP_MEGABUF_SIZE
        ? (scopes.megabuf[normalized] ?? 0)
        : 0;
    },
    gmegabuf: (index: number) => {
      const normalized = Math.trunc(index);
      return normalized >= 0 && normalized < MILKDROP_GMEGABUF_SIZE
        ? (scopes.gmegabuf[normalized] ?? 0)
        : 0;
    },
  };

  const guard: InterpreterGuard = { value: 0 };
  for (const statement of block.statements) {
    executeStatement(statement, scopes, helpers, guard);
  }

  return scopes;
}

function makeScopes(withLocals: boolean): RunResult {
  const state: Scope = { zoom: 1, rad: 0.5, warp: 0.25, decay: 0.9 };
  const signals: Scope = {
    time: 3.25,
    frame: 7,
    fps: 60,
    bass: 0.6,
    mid: 0.4,
    treb: 0.3,
    bass_att: 0.55,
    q1: 0,
    q2: 0,
  };
  const env: Scope = Object.assign(
    Object.create(null) as Scope,
    signals,
    state,
  );
  return {
    env,
    state,
    registers: { q1: 0, q2: 0, t1: 0, t2: 0 },
    locals: withLocals ? { x: 0.25, y: 0.75, sample: 0.5, t1: 0, t2: 0 } : null,
    megabuf: new Float32Array(MILKDROP_MEGABUF_SIZE),
    gmegabuf: new Float32Array(MILKDROP_GMEGABUF_SIZE),
  };
}

function runCompiled(block: MilkdropProgramBlock, scopes: RunResult) {
  compileMilkdropProgram(block)(
    scopes.env,
    scopes.state,
    scopes.registers,
    scopes.locals,
    scopes.megabuf,
    scopes.gmegabuf,
    makeRandom(),
  );
  return scopes;
}

/** Inline-RNG tier: the compiled body advances the shared cell itself, no
 * draw callable. Mirrors how the VM runs programs in production. */
function runCompiledInline(
  block: MilkdropProgramBlock,
  scopes: RunResult,
  rng: EelRngCell,
) {
  compileMilkdropProgram(block, { rng: 'inline' })(
    scopes.env,
    scopes.state,
    scopes.registers,
    scopes.locals,
    scopes.megabuf,
    scopes.gmegabuf,
    rng,
  );
  return scopes;
}

function expectSameScopes(compiled: RunResult, interpreted: RunResult) {
  expect(compiled.state).toEqual(interpreted.state);
  expect(compiled.registers).toEqual(interpreted.registers);
  expect(compiled.locals).toEqual(interpreted.locals);
  expect({ ...compiled.env }).toEqual({ ...interpreted.env });
  expect(Array.from(compiled.megabuf.subarray(0, 64))).toEqual(
    Array.from(interpreted.megabuf.subarray(0, 64)),
  );
  expect(Array.from(compiled.gmegabuf.subarray(0, 64))).toEqual(
    Array.from(interpreted.gmegabuf.subarray(0, 64)),
  );
}

function blockFromSource(equations: string[], prefix = 'per_frame') {
  const source = [
    'title=JIT Fixture',
    ...equations.map((line, index) => `${prefix}_${index + 1}=${line}`),
  ].join('\n');
  const preset = compileMilkdropPresetSource(source, { id: 'jit-fixture' });
  return prefix === 'per_pixel'
    ? preset.ir.programs.perPixel
    : preset.ir.programs.perFrame;
}

describe('compiled milkdrop programs', () => {
  test('match the interpreter for arithmetic and register routing', () => {
    const block = blockFromSource([
      'q1 = sin(time) * 2 + bass;',
      'q2 = q1 * 0.5 - mid;',
      't1 = above(q1, 0.2) + below(q2, 0.9);',
      'zoom = zoom + 0.1 * rad;',
      'decay = if(bass > 0.5, 0.95, decay);',
    ]);

    expectSameScopes(
      runCompiled(block, makeScopes(false)),
      runInterpreted(block, makeScopes(false)),
    );
  });

  test('match the interpreter when a local scope is active', () => {
    const block = blockFromSource(
      [
        'x = x + 0.05 * sin(time);',
        'y = y * 0.5;',
        't1 = x + y;',
        'q1 = t1 * 2;',
        'zoom = 1 + rad;',
      ],
      'per_pixel',
    );

    expectSameScopes(
      runCompiled(block, makeScopes(true)),
      runInterpreted(block, makeScopes(true)),
    );
  });

  test('does not mirror local writes twice when env and locals share storage', () => {
    const block = blockFromSource(['x = x + 0.05;', 'y = x * 2;'], 'per_pixel');
    const scopes = makeScopes(true);
    const writes = new Map<string, number>();
    const sharedScope = new Proxy(
      { ...scopes.env, ...scopes.locals },
      {
        set(target, property, value) {
          if (typeof property === 'string') {
            writes.set(property, (writes.get(property) ?? 0) + 1);
          }
          return Reflect.set(target, property, value);
        },
      },
    );
    scopes.env = sharedScope;
    scopes.locals = sharedScope;

    runCompiled(block, scopes);

    expect(sharedScope.x).toBeCloseTo(0.3);
    expect(sharedScope.y).toBeCloseTo(0.6);
    expect(writes.get('x')).toBe(1);
    expect(writes.get('y')).toBe(1);
  });

  test('match the interpreter for megabuf and gmegabuf traffic', () => {
    const block = blockFromSource([
      'megabuf(3) = bass * 4;',
      'megabuf(4) = megabuf(3) + 1;',
      'gmegabuf(7) = megabuf(4) * 2;',
      'q1 = gmegabuf(7) + megabuf(3);',
      'megabuf(-1) = 99;',
      'q2 = megabuf(999999);',
    ]);

    expectSameScopes(
      runCompiled(block, makeScopes(false)),
      runInterpreted(block, makeScopes(false)),
    );
  });

  test('match the interpreter for logical helpers and exec2/exec3', () => {
    const block = blockFromSource([
      'q1 = bnot(0) + bnot(3) * 10;',
      'q2 = band(0.5, 0.25) + bor(0, 0) * 10;',
      'q3 = exec2(q1 + 100, q2 + 2);',
      'q4 = exec3(1, 2, q3 + 3);',
      'megabuf(5) = 41;',
      'q5 = exec2(megabuf(5), megabuf(5) + 1);',
    ]);

    const compiled = runCompiled(block, makeScopes(false));
    expectSameScopes(compiled, runInterpreted(block, makeScopes(false)));
    expect(compiled.registers.q1).toBe(1);
    expect(compiled.registers.q2).toBe(1);
    expect(compiled.registers.q3).toBe(3);
    expect(compiled.registers.q4).toBe(6);
    expect(compiled.registers.q5).toBe(42);
  });

  test('match the interpreter for randomness ordering', () => {
    const block = blockFromSource([
      'q1 = rand(10);',
      'q2 = randint(10);',
      't1 = rand(1) + q1;',
    ]);

    expectSameScopes(
      runCompiled(block, makeScopes(false)),
      runInterpreted(block, makeScopes(false)),
    );
  });

  describe('inlined RNG', () => {
    const RNG_SEED = 12345;

    /** Runs one block on both tiers against separately-seeded cells and
     * asserts the two runs agree on scopes AND on the cell they leave
     * behind — the interleaving contract when programs share one VM. */
    function expectInlineAgreement(lines: string[], withLocals = false) {
      const block = blockFromSource(lines);
      const cellJit: EelRngCell = { s: RNG_SEED };
      const cellInterp: EelRngCell = { s: RNG_SEED };
      const compiled = runCompiledInline(
        block,
        makeScopes(withLocals),
        cellJit,
      );
      const interpreted = runInterpreted(
        block,
        makeScopes(withLocals),
        cellInterp,
      );
      expectSameScopes(compiled, interpreted);
      expect(cellJit.s).toBe(cellInterp.s);
      return { compiled, cellJit };
    }

    test('straight-line draws match the interpreter and advance the cell', () => {
      const { compiled, cellJit } = expectInlineAgreement([
        'q1 = rand(10);',
        'q2 = randint(10);',
        't1 = rand(1) + q1;',
        'zoom = rand(5) + randint(6);',
      ]);
      expect(cellJit.s).not.toBe(RNG_SEED);
      expect(compiled.env.zoom).toBeGreaterThanOrEqual(0);
      expect(compiled.env.zoom).toBeLessThan(11);
    });

    test('draws inside loop() match the interpreter, once per iteration', () => {
      const { compiled } = expectInlineAgreement([
        'i = 0;',
        'loop(6, q1 = rand(1001); t1 = t1 + randint(3); i = i + 1;);',
        'q2 = randint(7);',
      ]);
      expect(compiled.registers.q2).toBeGreaterThanOrEqual(0);
      expect(compiled.registers.q2).toBeLessThan(7);
    });

    test('an untaken if() branch draws nothing on either tier', () => {
      const { compiled } = expectInlineAgreement([
        'q1 = if(0, rand(100), 7);',
        'q2 = rand(9);',
        'q3 = if(1, randint(50), -1);',
        't1 = rand(4);',
      ]);
      expect(compiled.registers.q1).toBe(7);
      expect(compiled.registers.q3).toBeGreaterThanOrEqual(0);
      expect(compiled.registers.q3).toBeLessThan(50);
    });

    test('mixed with q-register writes the sequence still matches', () => {
      const { compiled } = expectInlineAgreement([
        'q1 = 2;',
        'q2 = q1 * randint(20);',
        'q3 = rand(q1 + 3);',
        'q4 = q2 + randint(11);',
        't2 = rand(1);',
      ]);
      expect(compiled.registers.q2).toBeGreaterThanOrEqual(0);
      expect(compiled.registers.q2).toBeLessThan(20);
      expect(compiled.registers.q4).toBeGreaterThanOrEqual(0);
    });

    test('the inlined LCG is bit-identical to the closure tier', () => {
      // Same block, same seed: closure mode with a local-seeded callable
      // must produce the same numbers as inline mode with a cell. This pins
      // the inlined constants against the VM's historical LCG expression.
      const lines = [
        'q1 = rand(1001);',
        'q2 = randint(1001);',
        'q3 = rand(2);',
        't1 = rand(1);',
        'zoom = (q4 = rand(5)) + randint(6);',
      ];
      const block = blockFromSource(lines);

      const closureScopes = makeScopes(false);
      let closureSeed = RNG_SEED;
      compileMilkdropProgram(block)(
        closureScopes.env,
        closureScopes.state,
        closureScopes.registers,
        closureScopes.locals,
        closureScopes.megabuf,
        closureScopes.gmegabuf,
        () => {
          closureSeed = (1664525 * closureSeed + 1013904223) >>> 0;
          return closureSeed / 0x100000000;
        },
      );

      const inlineScopes = makeScopes(false);
      runCompiledInline(block, inlineScopes, { s: RNG_SEED });

      for (const key of ['q1', 'q2', 'q3', 'q4', 't1', 'zoom'] as const) {
        expect(inlineScopes.registers[key]).toBe(closureScopes.registers[key]);
        expect(inlineScopes.env[key]).toBe(closureScopes.env[key]);
      }
    });

    test('a shared cell carries the sequence across separate program runs', () => {
      // Two invocations against ONE cell: the state written back by the
      // first run must be the state the second run loads. Compiler code and
      // interpreted code interleave through the same cell in production.
      const first = blockFromSource(['q1 = rand(1001);', 'q2 = randint(31);']);
      const second = blockFromSource(['t1 = rand(3);', 'q3 = randint(5);']);
      const shared: EelRngCell = { s: RNG_SEED };

      const jitScopes = makeScopes(false);
      runCompiledInline(first, jitScopes, shared);
      const afterFirst = shared.s;
      const compiledSecond = runCompiledInline(second, jitScopes, shared);

      const interpScopes = makeScopes(false);
      const replayCell: EelRngCell = { s: RNG_SEED };
      runInterpreted(first, interpScopes, replayCell);
      expect(replayCell.s).toBe(afterFirst);
      runInterpreted(second, interpScopes, replayCell);
      expect(compiledSecond.registers.q3).toBe(interpScopes.registers.q3);
      expect(replayCell.s).toBe(shared.s);
    });

    test('programs that never draw stay untouched by the cell', () => {
      const block = blockFromSource(['q1 = sin(time) + 1;']);
      const cell: EelRngCell = { s: RNG_SEED };
      const scopes = makeScopes(false);
      runCompiledInline(block, scopes, cell);
      expect(cell.s).toBe(RNG_SEED);
      expect(scopes.registers.q1).toBeCloseTo(Math.sin(3.25) + 1, 12);
    });
  });

  describe('repeated-read caching', () => {
    test('a nested store invalidates the cached read of the same variable', () => {
      // x is read twice in one statement, with a store to x between the
      // reads. The second read must see the stored value (6), not the
      // hoisted temp from the first read (5). A stale-cache bug yields 11.
      const block = blockFromSource(['x = 5;', 'y = (x = x + 1) + x;']);
      const compiled = runCompiled(block, makeScopes(false));
      expect(compiled.env.y).toBe(12); // (5+1) + 6
      expect(compiled.env.x).toBe(6);
    });

    test('a conditional store on the right of && cannot poison a later read', () => {
      // The trailing a-read must observe the store when && ran its right
      // side and the original when it short-circuited.
      const taken = blockFromSource(['a = 3; y = a + (1 && (a = 2)) + a;']);
      const takenResult = runCompiled(taken, makeScopes(false));
      expect(takenResult.env.y).toBe(6); // 3 + 1 + 2
      expect(takenResult.env.a).toBe(2);

      const skipped = blockFromSource(['a = 3; y = a + (0 && (a = 2)) + a;']);
      const skippedResult = runCompiled(skipped, makeScopes(false));
      expect(skippedResult.env.y).toBe(6); // 3 + 0 + 3
      expect(skippedResult.env.a).toBe(3);
    });

    test('the untaken if() branch never observes a then-branch temp', () => {
      // `if(c, a, a)` reads a in the condition and in the taken branch; the
      // else-branch read must be emitted fresh (a then-branch temp would be
      // unassigned there and read as NaN).
      const block = blockFromSource(['a = 5; z = if(0, a, a);']);
      const compiled = runCompiled(block, makeScopes(false));
      expect(compiled.env.z).toBe(5);
    });

    test('if() cond-read reuse matches the interpreter across branches', () => {
      // The shifter idiom: hoist the condition's read for the taken branch.
      for (const c of [0, 1, 0.5, -0.5]) {
        const block = blockFromSource(
          ['x = if(c, c, 2 + 8 * rand(1001) * 0.001);'],
          'per_pixel',
        );
        const compiledScopes = makeScopes(true);
        compiledScopes.env.c = c;
        runCompiled(block, compiledScopes);
        const interpretedScopes = makeScopes(true);
        interpretedScopes.env.c = c;
        runInterpreted(block, interpretedScopes);
        expect(compiledScopes.env.x).toBe(interpretedScopes.env.x);
      }
    });
  });

  test('reuses the compiled function for a given block', () => {
    const block = blockFromSource(['q1 = 1;']);
    expect(compileMilkdropProgram(block)).toBe(compileMilkdropProgram(block));
  });

  test('loop() runs its body count times and matches the interpreter', () => {
    const block = blockFromSource([
      'i = 0;',
      'loop(8, megabuf(i) = i * 2; i = i + 1;);',
      'q1 = megabuf(7);',
      'q2 = i;',
    ]);

    const compiled = runCompiled(block, makeScopes(false));
    const interpreted = runInterpreted(block, makeScopes(false));

    expectSameScopes(compiled, interpreted);
    expect(compiled.registers.q1).toBe(14);
    expect(compiled.registers.q2).toBe(8);
    expect(Array.from(compiled.megabuf.subarray(0, 8))).toEqual([
      0, 2, 4, 6, 8, 10, 12, 14,
    ]);
  });

  test('while() terminates on a false condition and matches the interpreter', () => {
    const block = blockFromSource([
      'b = 0;',
      'i = 0;',
      'while(1048576 > b, gmegabuf(i) = 1; i = i + 1; b = b + 1;);',
      'q1 = i;',
      'q2 = gmegabuf(5);',
    ]);

    // A full gmegabuf clear is ~1M iterations and would dominate the test
    // budget, so cap the condition via a small constant instead.
    const blockSmall = blockFromSource([
      'b = 0;',
      'i = 0;',
      'while(16 > b, gmegabuf(i) = 1; i = i + 1; b = b + 1;);',
      'q1 = i;',
      'q2 = gmegabuf(5);',
    ]);

    const compiled = runCompiled(blockSmall, makeScopes(false));
    const interpreted = runInterpreted(blockSmall, makeScopes(false));

    expectSameScopes(compiled, interpreted);
    expect(compiled.registers.q1).toBe(16);
    expect(compiled.registers.q2).toBe(1);
    expect(Array.from(compiled.gmegabuf.subarray(0, 16))).toEqual(
      Array.from(interpreted.gmegabuf.subarray(0, 16)),
    );
    // The large version must still terminate (guard cap), not hang.
    expect(() => runCompiled(block, makeScopes(false))).not.toThrow();
  });

  test('while() tests its condition against the close factor, not exact zero', () => {
    // ns-eel2's repeatwhile stub compares |cond| with g_closefact (1e-5), so a
    // condition that has decayed to 1e-6 is already false: the body never
    // runs. Until the corpus was corrected both tiers spun on exact zero.
    const block = blockFromSource([
      'n = 0.000001;',
      'while(n, n = 0; q1 = 1;);',
      'm = 0.5;',
      'while(m, m = m * 0.001; q2 = q2 + 1;);',
    ]);

    const compiled = runCompiled(block, makeScopes(false));
    const interpreted = runInterpreted(block, makeScopes(false));

    expectSameScopes(compiled, interpreted);
    expect(compiled.registers.q1).toBe(0);
    // 0.5 -> 5e-4 -> 5e-7: two iterations, then the threshold stops it.
    expect(compiled.registers.q2).toBe(2);
  });

  test('an infinite while(1, ...) is broken by the iteration cap', () => {
    const block = blockFromSource(['while(1, q1 = q1 + 1;);']);

    expect(() => runCompiled(block, makeScopes(false))).not.toThrow();
    // The guard stops the loop; q1 stops climbing at the cap rather than
    // running forever.
    const compiled = runCompiled(block, makeScopes(false));
    expect(compiled.registers.q1).toBeLessThanOrEqual(2_097_152);
    expect(compiled.registers.q1).toBeGreaterThan(0);
  });

  test('nested loop inside while matches the interpreter', () => {
    const block = blockFromSource([
      'total = 0;',
      'row = 0;',
      'while(3 > row, col = 0; loop(4, total = total + 1; col = col + 1;); row = row + 1;);',
      'q1 = total;',
      'q2 = row;',
    ]);

    const compiled = runCompiled(block, makeScopes(false));
    const interpreted = runInterpreted(block, makeScopes(false));

    expectSameScopes(compiled, interpreted);
    expect(compiled.registers.q1).toBe(12);
    expect(compiled.registers.q2).toBe(3);
  });
});

describe('local promotion', () => {
  // The JIT keeps a variable in a JS local for the length of a call when
  // every read follows a write made earlier in that call, and stores it back
  // once at the end. Each test runs the JIT and the interpreter tier (the CSP
  // fallback, which stores every assignment as it happens) on their own parse
  // of the same lines and requires every object to end up identical. Calling
  // twice stands for consecutive wave samples or mesh vertices, which share
  // one env object.
  function runTier(
    jit: boolean,
    lines: string[],
    scopes: RunResult,
    calls: number,
  ) {
    const block = parsedBlock(lines);
    __setJitAvailableForTests(jit);
    try {
      const program = compileMilkdropProgram(block);
      for (let call = 0; call < calls; call += 1) {
        program(
          scopes.env,
          scopes.state,
          scopes.registers,
          scopes.locals,
          scopes.megabuf,
          scopes.gmegabuf,
          makeRandom(),
        );
      }
    } finally {
      __setJitAvailableForTests(null);
    }
    return scopes;
  }

  /** Per-point and per-pixel shape: one object is both env and locals. */
  function sharedScopes(extra: Scope = {}): RunResult {
    const scopes = makeScopes(true);
    const shared: Scope = { ...scopes.env, ...scopes.locals, ...extra };
    return { ...scopes, env: shared, locals: shared };
  }

  function expectTiersAgree(lines: string[], extra: Scope = {}, calls = 1) {
    const compiled = runTier(true, lines, sharedScopes(extra), calls);
    const interpreted = runTier(false, lines, sharedScopes(extra), calls);
    expectSameScopes(compiled, interpreted);
    return compiled.env;
  }

  test('a variable read before its first write sees the previous call', () => {
    const env = expectTiersAgree(['b = a + 1', 'a = b * 2'], {}, 2);
    // Call one leaves a = 2, so call two reads it: b = 3, a = 6.
    expect(env.a).toBe(6);
    expect(env.b).toBe(3);
  });

  test('a write inside a loop body does not count after the loop', () => {
    const env = expectTiersAgree(['loop(n, w = 5;);', 'u = w', 'w = 9'], {
      n: 0,
      w: 7,
    });
    expect(env.u).toBe(7);
    expect(env.w).toBe(9);
  });

  test('a variable written only inside a loop that does not run is untouched', () => {
    const env = expectTiersAgree(['loop(n, w = 5; u = w;);'], { n: 0, w: 7 });
    expect(env.w).toBe(7);
    expect('u' in env).toBe(false);
  });

  test('a read spelled differently from its store sees the stored value', () => {
    const env = expectTiersAgree(['sam = bass * 2', 'x = SAM + 1']);
    expect(env.x).toBeCloseTo(2.2);
  });

  test('an assignment nested in an expression is seen by later reads', () => {
    const env = expectTiersAgree(['w = 1', 'y = (w = 3) + w']);
    expect(env.y).toBe(6);
    expect(env.w).toBe(3);
  });

  test('q registers and buffers keep their own stores', () => {
    const env = expectTiersAgree([
      'q1 = bass',
      'x = q1 + 1',
      'megabuf(2) = 5',
      'y = megabuf(2) + 1',
    ]);
    expect(env.q1).toBeCloseTo(0.6);
    expect(env.megabuf).toBe(5);
    expect(env.y).toBe(6);
  });

  test('a promoted variable reaches the env once per call and is never read from it', () => {
    const lines = ['a = bass', 'a = a * 2', 'a = a + 1', 'x = a'];
    const scopes = sharedScopes();
    const reads = new Map<string, number>();
    const writes = new Map<string, number>();
    const count = (map: Map<string, number>, key: string | symbol) => {
      if (typeof key === 'string') map.set(key, (map.get(key) ?? 0) + 1);
    };
    const watched = new Proxy(scopes.env, {
      get(target, key, receiver) {
        count(reads, key);
        return Reflect.get(target, key, receiver);
      },
      set(target, key, value, receiver) {
        count(writes, key);
        return Reflect.set(target, key, value, receiver);
      },
    });
    runTier(true, lines, { ...scopes, env: watched, locals: watched }, 1);

    expect(writes.get('a')).toBe(1);
    expect(reads.get('a') ?? 0).toBe(0);
    expect(watched.a).toBeCloseTo(2.2);
    const interpreted = runTier(false, lines, sharedScopes(), 1);
    expect({ ...scopes.env }).toEqual({ ...interpreted.env });
  });

  test('a read before the first write starts from the env and persists across calls', () => {
    // Call one loads a = 5 from the env, then a = 6 and b = 12. Call two
    // loads a = 6 from the env, then a = 7 and b = 14; call three ends at
    // a = 8, b = 16. Without the entry load every call would restart from 0.
    const lines = ['a = a + 1', 'b = a * 2'];
    const compiled = runTier(true, lines, sharedScopes({ a: 5 }), 3);
    const interpreted = runTier(false, lines, sharedScopes({ a: 5 }), 3);
    expectSameScopes(compiled, interpreted);
    expect(compiled.env.a).toBe(8);
    expect(compiled.env.b).toBe(16);
  });

  test('a read-before-write local picks up a value the host changes between calls', () => {
    const block = parsedBlock(['x = x + 1', 'y = x']);
    const scopes = sharedScopes({ x: 10 });
    const program = compileMilkdropProgram(block);
    const call = () =>
      program(
        scopes.env,
        scopes.state,
        scopes.registers,
        scopes.locals,
        scopes.megabuf,
        scopes.gmegabuf,
        makeRandom(),
      );

    call();
    expect(scopes.env.x).toBe(11);
    expect(scopes.env.y).toBe(11);
    scopes.env.x = 20;
    call();
    expect(scopes.env.x).toBe(21);
    expect(scopes.env.y).toBe(21);
  });

  test('a read-before-write promoted variable reads the env once at entry and writes it once at exit', () => {
    const lines = ['a = a + 1', 'a = a * 2', 'a = a + 3'];
    const scopes = sharedScopes({ a: 5 });
    const reads = new Map<string, number>();
    const writes = new Map<string, number>();
    const count = (map: Map<string, number>, key: string | symbol) => {
      if (typeof key === 'string') map.set(key, (map.get(key) ?? 0) + 1);
    };
    const watched = new Proxy(scopes.env, {
      get(target, key, receiver) {
        count(reads, key);
        return Reflect.get(target, key, receiver);
      },
      set(target, key, value, receiver) {
        count(writes, key);
        return Reflect.set(target, key, value, receiver);
      },
    });
    runTier(true, lines, { ...scopes, env: watched, locals: watched }, 1);

    expect(reads.get('a')).toBe(1);
    expect(writes.get('a')).toBe(1);
    expect(watched.a).toBe(15); // (5 + 1) * 2 + 3
    const interpreted = runTier(false, lines, sharedScopes({ a: 5 }), 1);
    expect({ ...watched }).toEqual({ ...interpreted.env });
  });

  test('a read-before-write local carries through a loop', () => {
    const lines = ['x = x + 1', 'loop(2, x = x + 1;)', 'y = x'];
    const compiled = runTier(true, lines, sharedScopes({ x: 0 }), 2);
    const interpreted = runTier(false, lines, sharedScopes({ x: 0 }), 2);
    expectSameScopes(compiled, interpreted);
    expect(compiled.env.x).toBe(6);
    expect(compiled.env.y).toBe(6);
  });

  test('a promoted pi read before its first write keeps Math.PI when the env has no pi', () => {
    const lines = ['a = pi', 'b = pi * 2', 'pi = 3'];
    const compiled = runTier(true, lines, sharedScopes(), 1);
    const interpreted = runTier(false, lines, sharedScopes(), 1);
    expectSameScopes(compiled, interpreted);
    expect(compiled.env.a).toBeCloseTo(Math.PI);
    expect(compiled.env.b).toBeCloseTo(Math.PI * 2);
    expect(compiled.env.pi).toBe(3);
  });

  test('q and t registers written in a block stay in locals and write back once', () => {
    const lines = ['q1 = q1 + 1', 't1 = q1 * 2', 'q1 = q1 + 1'];
    const scopes = sharedScopes({ q1: 5 });
    const envWrites = new Map<string, number>();
    const regWrites = new Map<string, number>();
    const watchedEnv = new Proxy(scopes.env, {
      set(target, key, value, receiver) {
        if (typeof key === 'string') {
          envWrites.set(key, (envWrites.get(key) ?? 0) + 1);
        }
        return Reflect.set(target, key, value, receiver);
      },
    });
    const watchedRegisters = new Proxy(scopes.registers, {
      set(target, key, value, receiver) {
        if (typeof key === 'string') {
          regWrites.set(key, (regWrites.get(key) ?? 0) + 1);
        }
        return Reflect.set(target, key, value, receiver);
      },
    });
    compileMilkdropProgram(parsedBlock(lines))(
      watchedEnv,
      scopes.state,
      watchedRegisters,
      watchedEnv,
      scopes.megabuf,
      scopes.gmegabuf,
      makeRandom(),
    );

    expect(watchedEnv.q1).toBe(7);
    expect(watchedRegisters.q1).toBe(7);
    expect(watchedEnv.t1).toBe(12);
    expect(envWrites.get('q1')).toBe(1);
    expect(envWrites.get('t1')).toBe(1);
    expect(regWrites.get('q1')).toBe(1);
    const interpreted = runTier(false, lines, sharedScopes({ q1: 5 }), 1);
    expect({ ...watchedEnv }).toEqual({ ...interpreted.env });
    expect({ ...watchedRegisters }).toEqual({ ...interpreted.registers });
  });

  test('never-written registers are read once per call and refreshed between calls', () => {
    const lines = ['a = q1', 'b = t1', 'c = q1 + 2', 'd = t1 * 2'];
    const scopes = sharedScopes({ q1: 4, t1: 3 });
    const reads = new Map<string, number>();
    const watched = new Proxy(scopes.env, {
      get(target, key, receiver) {
        if (typeof key === 'string') {
          reads.set(key, (reads.get(key) ?? 0) + 1);
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const program = compileMilkdropProgram(parsedBlock(lines));
    const call = () =>
      program(
        watched,
        scopes.state,
        scopes.registers,
        watched,
        scopes.megabuf,
        scopes.gmegabuf,
        makeRandom(),
      );

    call();
    expect(watched.a).toBe(4);
    expect(watched.b).toBe(3);
    expect(watched.c).toBe(6);
    expect(watched.d).toBe(6);
    expect(reads.get('q1')).toBe(1);
    expect(reads.get('t1')).toBe(1);

    watched.q1 = 10;
    watched.t1 = 7;
    call();
    expect(watched.a).toBe(10);
    expect(watched.b).toBe(7);
    expect(watched.c).toBe(12);
    expect(watched.d).toBe(14);
    expect(reads.get('q1')).toBe(2);
    expect(reads.get('t1')).toBe(2);
  });

  test('a never-written per-call signal is read once per call', () => {
    const lines = ['a = sample', 'b = sample * 2', 'c = sample + b'];
    const scopes = sharedScopes({ sample: 0.25 });
    const reads = new Map<string, number>();
    const watched = new Proxy(scopes.env, {
      get(target, key, receiver) {
        if (typeof key === 'string') {
          reads.set(key, (reads.get(key) ?? 0) + 1);
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const program = compileMilkdropProgram(parsedBlock(lines));
    const call = () =>
      program(
        watched,
        scopes.state,
        scopes.registers,
        watched,
        scopes.megabuf,
        scopes.gmegabuf,
        makeRandom(),
      );

    call();
    expect(watched.c).toBe(0.75);
    expect(reads.get('sample')).toBe(1);
    watched.sample = 0.75;
    call();
    expect(watched.c).toBe(2.25);
    expect(reads.get('sample')).toBe(2);
  });

  test('a never-written register read inside a loop is hoisted once per call', () => {
    const lines = ['i = 0', 'loop(4, i = i + q1;)'];
    const scopes = sharedScopes({ q1: 3 });
    const reads = new Map<string, number>();
    const watched = new Proxy(scopes.env, {
      get(target, key, receiver) {
        if (typeof key === 'string') {
          reads.set(key, (reads.get(key) ?? 0) + 1);
        }
        return Reflect.get(target, key, receiver);
      },
    });
    compileMilkdropProgram(parsedBlock(lines))(
      watched,
      scopes.state,
      scopes.registers,
      watched,
      scopes.megabuf,
      scopes.gmegabuf,
      makeRandom(),
    );

    expect(watched.i).toBe(12);
    expect(reads.get('q1')).toBe(1);
  });

  test('prewarm yields only for blocks it actually compiles', async () => {
    const block = parsedBlock(['a = 1', 'b = a + 2']);
    const ir = {
      programs: { init: block, perFrame: block, perPixel: block },
      customWaves: [],
      customShapes: [],
    };
    const originalSetTimeout = globalThis.setTimeout;
    let timeouts = 0;
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      timeouts += 1;
      return originalSetTimeout(...args);
    }) as typeof setTimeout;
    try {
      await prewarmMilkdropPrograms(ir);
      expect(timeouts).toBe(1);
      await prewarmMilkdropPrograms(ir);
      expect(timeouts).toBe(1);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  test('a nested assignment prevents hoisting an earlier read of its target', () => {
    // x is only assigned inside an expression, so it cannot be a promoted
    // local; the hoisting pass must also see the nested store and keep the
    // later reads on the env, where they see 9.
    const env = expectTiersAgree(
      ['a = x', 'y = (x = 9) + x', 'b = x', 'c = x'],
      { x: 3 },
    );
    expect(env.a).toBe(3);
    expect(env.y).toBe(18);
    expect(env.b).toBe(9);
    expect(env.c).toBe(9);
  });
});

/** A block parsed fresh on every call. compileMilkdropPresetSource caches by
 * source and compileMilkdropProgram memoises per block, so a block from
 * blockFromSource would hand the interpreter tier the JIT's function. */
function parsedBlock(lines: string[]): MilkdropProgramBlock {
  const statements = lines.map((line, index) => {
    const parsed = parseMilkdropStatement(line, index + 1);
    if (!parsed.value) throw new Error(`failed to parse: ${line}`);
    return parsed.value;
  });
  return { statements, sourceLines: lines };
}

describe('shared loop budget', () => {
  // The VM hands one budget to every call in a frame, so a loop in a
  // per-pixel or per-point program cannot run the per-call cap once per
  // vertex. Both tiers keep the contract: the CSP interpreter is the same
  // engine for a page that forbids `new Function`.
  for (const jit of [true, false]) {
    const tier = jit ? 'JIT' : 'interpreter';

    function runWithBudget(
      block: MilkdropProgramBlock,
      scopes: RunResult,
      budget: MilkdropLoopBudget | null,
    ) {
      __setJitAvailableForTests(jit);
      try {
        compileMilkdropProgram(block)(
          scopes.env,
          scopes.state,
          scopes.registers,
          scopes.locals,
          scopes.megabuf,
          scopes.gmegabuf,
          makeRandom(),
          budget,
        );
      } finally {
        __setJitAvailableForTests(null);
      }
    }

    test(`${tier}: calls sharing a budget stop when it runs out`, () => {
      const block = parsedBlock(['while(1, q1 = q1 + 1;);']);
      const scopes = makeScopes(false);
      const budget = { remaining: 1000 };
      for (let call = 0; call < 5; call += 1) {
        runWithBudget(block, scopes, budget);
      }
      expect(scopes.registers.q1).toBe(1000);
      expect(budget.remaining).toBe(0);
    });

    test(`${tier}: a budget is charged only for iterations run`, () => {
      const block = parsedBlock(['loop(10, q1 = q1 + 1;);']);
      const scopes = makeScopes(false);
      const budget = { remaining: 25 };
      for (let call = 0; call < 4; call += 1) {
        runWithBudget(block, scopes, budget);
      }
      // 10 + 10 + the 5 left, then nothing.
      expect(scopes.registers.q1).toBe(25);
      expect(budget.remaining).toBe(0);
    });

    test(`${tier}: without a budget each call keeps the per-call cap`, () => {
      const block = parsedBlock(['while(1, q1 = q1 + 1;);']);
      const scopes = makeScopes(false);
      runWithBudget(block, scopes, null);
      runWithBudget(block, scopes, null);
      expect(scopes.registers.q1).toBe(2 * 2_097_152);
    }, 30000); // Bun's 5s default under load; the assertion measures counts, not time. // This deliberately executes 4M iterations. The interpreter can exceed

    test(`${tier}: an expired deadline stops the loop and marks the budget`, () => {
      const block = parsedBlock(['loop(1000000, q1 = q1 + 1;);']);
      const scopes = makeScopes(false);
      const budget: MilkdropLoopBudget = {
        remaining: 2_097_152,
        deadlineMs: Date.now() - 1,
      };
      runWithBudget(block, scopes, budget);
      expect(scopes.registers.q1).toBe(0);
      expect(budget.deadlineExceeded).toBe(true);
      // The iteration budget is untouched: the loop never ran.
      expect(budget.remaining).toBe(2_097_152);
    });
  }
});

describe('bundled preset programs', () => {
  test('match the interpreter across bundled preset programs', () => {
    const presetDir = join(
      import.meta.dir,
      '../../../public/milkdrop-presets/butterchurn',
    );
    const fixtures = [
      'martin-butterflies.milk',
      'flexi-what-is-the-matrix.milk',
      'martin-stormy-sea-2009.milk',
    ];

    let checkedBlocks = 0;
    for (const fixture of fixtures) {
      const preset = compileMilkdropPresetSource(
        readFileSync(join(presetDir, fixture), 'latin1'),
        { id: fixture },
      );
      const blocks: [MilkdropProgramBlock, boolean][] = [
        [preset.ir.programs.init, false],
        [preset.ir.programs.perFrame, false],
        [preset.ir.programs.perPixel, true],
        ...preset.ir.customWaves.flatMap(
          (wave) =>
            [
              [wave.programs.perFrame, true],
              [wave.programs.perPoint, true],
            ] as [MilkdropProgramBlock, boolean][],
        ),
        ...preset.ir.customShapes.map(
          (shape) =>
            [shape.programs.perFrame, true] as [MilkdropProgramBlock, boolean],
        ),
      ];

      for (const [block, withLocals] of blocks) {
        if (block.statements.length === 0) {
          continue;
        }
        checkedBlocks += 1;
        expectSameScopes(
          runCompiled(block, makeScopes(withLocals)),
          runInterpreted(block, makeScopes(withLocals)),
        );
        expectSameScopes(
          runCompiledInline(block, makeScopes(withLocals), { s: 12345 }),
          runInterpreted(block, makeScopes(withLocals)),
        );
      }
    }

    expect(checkedBlocks).toBeGreaterThan(3);
  });

  test('compiles and runs a butterchurn preset that uses while()', () => {
    const preset = compileMilkdropPresetSource(
      readFileSync(
        join(
          import.meta.dir,
          '../../../public/milkdrop-presets/butterchurn/flexi-impulse-drive.milk',
        ),
        'latin1',
      ),
      { id: 'flexi-impulse-drive' },
    );

    expect(preset.diagnostics.filter((d) => d.severity === 'error')).toEqual(
      [],
    );

    const init = preset.ir.programs.init;
    const hasLoop = init.statements.some((statement) => statement.control);
    expect(hasLoop).toBe(true);

    const scopes = makeScopes(false);
    expect(() => runCompiled(init, scopes)).not.toThrow();
  });
});
