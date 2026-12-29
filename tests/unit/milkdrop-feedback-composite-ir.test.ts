import { describe, expect, test } from 'bun:test';
import { injectDirectShaderGlsl } from 'milkdrop-toolchain/src/compiler/shader-analysis-glsl.ts';
import { Color, Vector2, type Vector4 } from 'three';
import { Fn, uniform, uv, vec4 } from 'three/tsl';
import {
  COMPOSITE_SHARED_UNIFORM_DEFAULTS,
  COMPOSITE_UNIFORM_BINDINGS,
  compositeSharedDefaultToThree,
} from '../../src/js/milkdrop/feedback-composite-contract.ts';
import {
  type CompositeExpr,
  type CompositeStmt,
  generateMilkdropCompositeChainGlsl,
  MILKDROP_COMPOSITE_CHAIN,
} from '../../src/js/milkdrop/feedback-composite-ir.ts';
import { emitMilkdropCompositeChainTsl } from '../../src/js/milkdrop/feedback-composite-tsl.ts';
import { buildWgslFragment } from '../helpers/wgsl-fragment.ts';

function collectExprUniforms(expr: CompositeExpr, into: Set<string>): void {
  switch (expr.kind) {
    case 'uniform':
      into.add(expr.name);
      return;
    case 'number':
    case 'input':
    case 'var':
      return;
    case 'swizzle':
      collectExprUniforms(expr.source, into);
      return;
    case 'construct':
    case 'call':
      for (const arg of expr.args) collectExprUniforms(arg, into);
      return;
    case 'binary':
      collectExprUniforms(expr.left, into);
      collectExprUniforms(expr.right, into);
      return;
    case 'sampleInternal':
      collectExprUniforms(expr.uv, into);
      return;
    case 'sampleAux':
      collectExprUniforms(expr.source, into);
      collectExprUniforms(expr.dimension, into);
      collectExprUniforms(expr.uv, into);
      collectExprUniforms(expr.slice, into);
      return;
    case 'hueRotate':
      collectExprUniforms(expr.color, into);
      collectExprUniforms(expr.angle, into);
      return;
  }
}

function collectStmtUniforms(
  stmts: readonly CompositeStmt[],
  into: Set<string>,
): void {
  for (const stmt of stmts) {
    if (stmt.kind === 'let' || stmt.kind === 'var') {
      collectExprUniforms(stmt.value, into);
    } else if (stmt.kind === 'assign') {
      collectExprUniforms(stmt.value, into);
    } else if (stmt.kind === 'if') {
      collectExprUniforms(stmt.cond, into);
      collectStmtUniforms(stmt.body, into);
      if (stmt.otherwise) collectStmtUniforms(stmt.otherwise, into);
    }
  }
}

describe('milkdrop composite IR', () => {
  test('the chain reads only uniforms the contract marks shared', () => {
    const used = new Set<string>();
    collectStmtUniforms(MILKDROP_COMPOSITE_CHAIN, used);

    expect(used.size).toBeGreaterThan(10);
    for (const name of used) {
      expect(COMPOSITE_UNIFORM_BINDINGS[name], name).toBe('shared');
      expect(
        Object.hasOwn(COMPOSITE_SHARED_UNIFORM_DEFAULTS, name),
        `${name} has no contract default`,
      ).toBe(true);
    }
  });

  test('the GLSL emitter keeps the comp-program slot injectable', () => {
    const glsl = generateMilkdropCompositeChainGlsl();
    const start = glsl.indexOf('// --- DIRECT_COMP_START ---');
    const end = glsl.indexOf('// --- DIRECT_COMP_END ---');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(glsl.match(/\/\/ --- DIRECT_COMP_START ---/g)).toHaveLength(1);
    expect(glsl.match(/\/\/ --- DIRECT_COMP_END ---/g)).toHaveLength(1);
    expect(glsl.trimEnd().endsWith('gl_FragColor = vec4(color, 1.0);')).toBe(
      true,
    );

    const assembled = injectDirectShaderGlsl(
      `void main() {\n${glsl}\n}`,
      null,
      'ret = vec3(0.25);',
    );
    const injectedAt = assembled.indexOf('ret = vec3(0.25);');
    expect(injectedAt).toBeGreaterThan(assembled.indexOf('DIRECT_COMP_START'));
    expect(injectedAt).toBeLessThan(assembled.indexOf('DIRECT_COMP_END'));
    // The comp body writes ret, which becomes the color the rest of the
    // chain adjusts.
    expect(assembled.indexOf('color = ret;')).toBeGreaterThan(injectedAt);
  });

  test('the GLSL emitter writes every uniform the IR reads', () => {
    const used = new Set<string>();
    collectStmtUniforms(MILKDROP_COMPOSITE_CHAIN, used);
    const glsl = generateMilkdropCompositeChainGlsl();

    for (const name of used) {
      expect(glsl, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  test('the TSL emitter reads the same uniform set and builds a valid graph', () => {
    const used = new Set<string>();
    collectStmtUniforms(MILKDROP_COMPOSITE_CHAIN, used);

    const accessed = new Set<string>();
    const uniforms = new Proxy<Record<string, unknown>>(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined;
          accessed.add(prop);
          const fallback = COMPOSITE_SHARED_UNIFORM_DEFAULTS[prop];
          if (fallback === undefined) return undefined;
          const value = compositeSharedDefaultToThree(fallback);
          if (typeof value === 'number') return uniform(value);
          if (value instanceof Color) return uniform(value);
          if (value instanceof Vector2) return uniform(value);
          return uniform(value as Vector4);
        },
      },
    );

    const output = Fn(() => {
      const { color } = emitMilkdropCompositeChainTsl({
        uniforms,
        vUv: uv(),
        sampleInternal: () => vec4(0, 0, 0, 1),
        sampleAux: () => vec4(0, 0, 0, 1),
        compProgram: () => null,
        hueRotate: (colorValue: unknown) => colorValue,
      });
      return vec4(color, 1);
    })();

    // TSL `Fn` callbacks run when a builder compiles the graph, so build it
    // before reading the accessed-uniform set.
    const wgsl = buildWgslFragment(output);
    expect([...accessed].sort()).toEqual([...used].sort());
    expect(wgsl).toContain('pow(');
  });
});
