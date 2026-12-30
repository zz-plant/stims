import { describe, expect, test } from 'bun:test';
import { extractShaderControls } from '../src/compiler/shader-analysis.ts';
import { desugarShaderBranches } from '../src/compiler/shader-branch-desugar.ts';
import { inlineShaderHelpers } from '../src/compiler/shader-helper-inline.ts';

/**
 * Runs scalar assignment statements the way the executor does: one after
 * another, with `if()` a blend and `step` a 0/1 test.
 */
function run(statements: string, inputs: Record<string, number> = {}) {
  const values: Record<string, number> = { ...inputs };
  for (const line of statements.split(';')) {
    const match = line
      .trim()
      .match(/^(?:(?:float|int|bool)\s+)?(\w+)\s*([+\-*/]?)=\s*([\s\S]+)$/u);
    if (!match) {
      continue;
    }
    const [, target = '', operator = '', expression = ''] = match;
    const value = new Function(
      'v',
      'choose',
      'step',
      'abs',
      'int',
      'clamp',
      `with (v) { return Number(${expression.replace(/\bif\(/gu, 'choose(').replace(/\bfloat\(/gu, 'Number(')}); }`,
    )(
      values,
      (mask: number, yes: number, no: number) => no + (yes - no) * mask,
      (edge: number, x: number) => (x < edge ? 0 : 1),
      Math.abs,
      Math.trunc,
      (x: number, low: number, high: number) =>
        Math.min(Math.max(x, low), high),
    );
    const before = values[target] ?? 0;
    values[target] =
      operator === '+'
        ? before + value
        : operator === '*'
          ? before * value
          : value;
  }
  return values;
}

function desugar(body: string) {
  const result = desugarShaderBranches(body);
  if (result === null) {
    throw new Error(`refused: ${body}`);
  }
  return result;
}

describe('loops in shader bodies', () => {
  test('a while (true) loop with a counted exit runs its exact count', () => {
    const body = `
      n = 1.0; total = 0.0;
      while (true) {
        if ((n > 6.0)) { break; };
        total = (total + n);
        n = (n + 1.0);
      };`;
    expect(run(desugar(body)).total).toBe(21);
  });

  test('an early stop freezes everything the later iterations write', () => {
    // amandio-c-fume: a fixed count and a condition the loop itself changes.
    const body = `
      n = 0; x = 1.0;
      while (true) {
        if (!(((n < 6) && (x < limit)))) { break; };
        x = (x * 2.0);
        n++;
      };`;
    const statements = desugar(body);
    expect(run(statements, { limit: 5 }).x).toBe(8);
    expect(run(statements, { limit: 1000 }).x).toBe(64);
    expect(run(statements, { limit: 0 }).x).toBe(1);
  });

  test('reads the short-circuit form hlsl2glsl writes for a && b', () => {
    // flexi-learning-curve and flexi-sto-aftermath.
    const body = `
      i_1 = 0; m_2 = 1.0;
      while (true) {
        bool t_9;
        if ((i_1 < 30)) { t_9 = (m_2 < 5.0); } else { t_9 = bool(0); };
        if (!(t_9)) { break; };
        m_2 = (m_2 + 1.5);
        i_1++;
      };`;
    expect(run(desugar(body)).m_2).toBe(5.5);
  });

  test('a for loop bounded at run time unrolls to the most it can be', () => {
    // martin-mandelbulb-slideshow, martin-qbikal-surface-turbulence-ii.
    const body = `
      count = int((clamp (level, 0.0, 1.0) * 8.0)); total = 0.0;
      for (int k = 0; k < count; k++) { total = (total + 1.0); };`;
    const statements = desugar(body);
    expect(run(statements, { level: 0.5 }).total).toBe(4);
    expect(run(statements, { level: 3 }).total).toBe(8);
    expect(run(statements, { level: -1 }).total).toBe(0);
  });

  test('refuses a loop it cannot count, rather than cutting it short', () => {
    for (const body of [
      // Nothing bounds the counter.
      'n = 0; while (true) { if ((n > limit)) { break; }; x = x + 1.0; n++; };',
      // The body moves the counter itself (martin-orbit-trap-playground).
      'n = 0; while (true) { if ((n > 9)) { break; }; if (x > 4.0) { n = 1000; }; n++; };',
      // The counter's last value is read after an early stop.
      'n = 0; while (true) { if (!((n < 9) && (x < 4.0))) { break; }; x = x + 1.0; n++; }; y = n;',
      'for (int k = 0; k < limit; k++) { x = x + 1.0; };',
      'while (x < 4.0) { x = x + 1.0; };',
    ]) {
      expect(desugarShaderBranches(body), body).toBeNull();
    }
  });
});

describe('a preset’s own helper functions', () => {
  test('expands a one-expression helper with its arguments in place', () => {
    const body = inlineShaderHelpers(
      'float twice (float a, float b) { return a * 2.0 + b; } y = twice(1.0 + 2.0, twice(1.0, 0.5));',
    );
    expect(run(body).y).toBe(8.5);
  });

  test('leaves helpers it cannot expand, with the whole body unchanged', () => {
    for (const body of [
      'float f (float a) { float b = a; return b; } y = f(1.0);',
      'void f (inout float a) { return a; } y = f(x);',
      'float f (float a) { return a; } y = f(1.0, 2.0);',
    ]) {
      expect(inlineShaderHelpers(body)).toBe(body);
    }
  });

  test('a body that calls one runs directly on WebGPU', () => {
    const { nativeBodyUnparsedLines, directProgramLines } =
      extractShaderControls(
        `static float2 sunpos = float2(0.1, 0.2);
         float3 cloud (float2 p) { return (.01/length(p-sunpos)*float3(1,2,3)); }
         shader_body { ret = cloud(uv); }`,
      );
    expect(nativeBodyUnparsedLines).toEqual([]);
    expect(directProgramLines.join(';')).not.toContain('cloud');
  });
});
