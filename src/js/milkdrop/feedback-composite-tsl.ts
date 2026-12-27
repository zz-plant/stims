/**
 * TSL emitter for the shared MilkDrop display composite IR.
 *
 * `feedback-composite-ir.ts` owns the chain; this module turns the same
 * statement list into TSL nodes for the WebGPU composite pass. Keeping the
 * emitter free of manager state means the IR module stays `three`-free for the
 * WebGL bundle, while the TSL import lives only on the WebGPU path.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { TSL } from 'three/webgpu';
import {
  type CompositeExpr,
  type CompositeStmt,
  MILKDROP_COMPOSITE_CHAIN,
} from './feedback-composite-ir.ts';

const {
  abs,
  add,
  and,
  atan,
  clamp,
  cos,
  div,
  dot,
  equal,
  float,
  floor,
  fract,
  greaterThan,
  greaterThanEqual,
  If,
  length,
  lessThan,
  lessThanEqual,
  max,
  min,
  mix,
  mod,
  mul,
  notEqual,
  or,
  pow,
  sin,
  smoothstep,
  sqrt,
  step,
  sub,
  vec2,
  vec3,
  vec4,
} = TSL;

export type CompositeTslContext = {
  uniforms: Record<string, any>;
  vUv: any;
  sampleInternal: (uv: any) => any;
  sampleAux: (source: any, dimension: any, uv: any, slice: any) => any;
  /** Returns the new color node, or null when there is no comp program. */
  compProgram: (color: any) => any | null;
  hueRotate: (color: any, angle: any) => any;
};

type TslBinding = { node: any };
type TslScope = Record<string, TslBinding>;

const BINARY_OPS: Record<string, (left: any, right: any) => any> = {
  '+': add,
  '-': sub,
  '*': mul,
  '/': div,
  '&&': and,
  '||': or,
  '<': lessThan,
  '<=': lessThanEqual,
  '>': greaterThan,
  '>=': greaterThanEqual,
  '==': equal,
  '!=': notEqual,
};

const CALLS: Record<string, (...args: any[]) => any> = {
  abs,
  sin,
  cos,
  floor,
  fract,
  atan,
  clamp,
  max,
  min,
  mix,
  pow,
  sqrt,
  length,
  smoothstep,
  step,
  dot,
  mod,
};

function tslExpr(
  expr: CompositeExpr,
  scope: TslScope,
  ctx: CompositeTslContext,
): any {
  switch (expr.kind) {
    case 'number':
      return float(expr.value);
    case 'uniform':
      return ctx.uniforms[expr.name];
    case 'input':
      if (expr.name !== 'vUv') {
        throw new Error(`unknown composite input ${expr.name}`);
      }
      return ctx.vUv;
    case 'var': {
      const binding = scope[expr.name];
      if (!binding) {
        throw new Error(`unbound composite variable ${expr.name}`);
      }
      return binding.node;
    }
    case 'swizzle':
      return tslExpr(expr.source, scope, ctx)[expr.components];
    case 'construct': {
      const args = expr.args.map((arg) => tslExpr(arg, scope, ctx));
      if (expr.type === 'vec2') return vec2(...args);
      if (expr.type === 'vec3') return vec3(...args);
      return vec4(...args);
    }
    case 'binary': {
      const op = BINARY_OPS[expr.op];
      if (!op) {
        throw new Error(`unknown composite operator ${expr.op}`);
      }
      return op(
        tslExpr(expr.left, scope, ctx),
        tslExpr(expr.right, scope, ctx),
      );
    }
    case 'call': {
      const call = CALLS[expr.name];
      if (!call) {
        throw new Error(`unknown composite function ${expr.name}`);
      }
      return call(...expr.args.map((arg) => tslExpr(arg, scope, ctx)));
    }
    case 'sampleInternal':
      return ctx.sampleInternal(tslExpr(expr.uv, scope, ctx));
    case 'sampleAux':
      return ctx.sampleAux(
        tslExpr(expr.source, scope, ctx),
        tslExpr(expr.dimension, scope, ctx),
        tslExpr(expr.uv, scope, ctx),
        tslExpr(expr.slice, scope, ctx),
      );
    case 'hueRotate':
      return ctx.hueRotate(
        tslExpr(expr.color, scope, ctx),
        tslExpr(expr.angle, scope, ctx),
      );
  }
}

function emitBlock(
  stmts: readonly CompositeStmt[],
  scope: TslScope,
  ctx: CompositeTslContext,
): void {
  for (const stmt of stmts) {
    switch (stmt.kind) {
      case 'let': {
        const value = tslExpr(stmt.value, scope, ctx);
        // Bind once so a value read several times (overlayColor, amount) is
        // evaluated once in the graph. Bool nodes stay plain expressions —
        // they are only read as conditions.
        const node = stmt.type === 'bool' ? value : value.toVar();
        scope[stmt.name] = { node };
        break;
      }
      case 'var': {
        const node = tslExpr(stmt.value, scope, ctx).toVar();
        scope[stmt.name] = { node };
        break;
      }
      case 'assign': {
        const binding = scope[stmt.name];
        if (!binding) {
          throw new Error(`unbound composite variable ${stmt.name}`);
        }
        binding.node.assign(tslExpr(stmt.value, scope, ctx));
        break;
      }
      case 'if':
        emitIf(stmt, scope, ctx);
        break;
      case 'compProgram': {
        const color = scope.color;
        if (!color) {
          throw new Error('composite IR used compProgram before color');
        }
        const next = ctx.compProgram(color.node);
        if (next) {
          color.node.assign(next);
        }
        break;
      }
    }
  }
}

function emitIf(
  stmt: Extract<CompositeStmt, { kind: 'if' }>,
  scope: TslScope,
  ctx: CompositeTslContext,
): void {
  let stack = If(tslExpr(stmt.cond, scope, ctx), () => {
    emitBlock(stmt.body, { ...scope }, ctx);
  });
  let otherwise = stmt.otherwise;
  while (otherwise && otherwise.length === 1 && otherwise[0].kind === 'if') {
    const next = otherwise[0];
    stack = stack.ElseIf(tslExpr(next.cond, scope, ctx), () => {
      emitBlock(next.body, { ...scope }, ctx);
    });
    otherwise = next.otherwise;
  }
  if (otherwise) {
    stack.Else(() => {
      emitBlock(otherwise, { ...scope }, ctx);
    });
  }
}

/**
 * Build the shared display composite chain into the current TSL stack and
 * return its final color variable. The caller runs WebGPU-only pointwise
 * post effects (film grain, afterimage) on it before the final vec4 write.
 */
export function emitMilkdropCompositeChainTsl(ctx: CompositeTslContext): {
  color: any;
} {
  const scope: TslScope = {};
  emitBlock(MILKDROP_COMPOSITE_CHAIN, scope, ctx);
  const color = scope.color;
  if (!color) {
    throw new Error('composite IR chain did not bind color');
  }
  return { color: color.node };
}
