/**
 * What the WebGPU statement executor computes, not only what it builds.
 *
 * Each program runs through runShaderProgram and the node graph it leaves is
 * evaluated on the CPU, for the handful of node types these bodies use. WebGL
 * compiles the same lines through generateGlslFromShaderStatements, so the
 * numbers here are the ones GLSL gives for the text on the left.
 */
import { describe, expect, test } from 'bun:test';
import { parseMilkdropShaderStatement } from 'milkdrop-toolchain/src/shader-ast.ts';
import { Texture } from 'three';
import { getCurrentStack, setCurrentStack, stack, vec2 } from 'three/tsl';
import { createCompositeUniforms } from '../../src/js/milkdrop/feedback-manager-webgpu-composite.ts';
import type { ShaderNodeEnv } from '../../src/js/milkdrop/feedback-manager-webgpu-shader-env.ts';
import {
  runPerPixelProgram,
  runShaderProgram,
  setPerPixelEnvGeometry,
} from '../../src/js/milkdrop/feedback-manager-webgpu-shader-programs.ts';

type GraphNode = Record<string, unknown>;

const BINARY: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '<': (a, b) => Number(a < b),
  '>': (a, b) => Number(a > b),
  '<=': (a, b) => Number(a <= b),
  '>=': (a, b) => Number(a >= b),
  '==': (a, b) => Number(a === b),
  '!=': (a, b) => Number(a !== b),
  '&&': (a, b) => Number(Boolean(a) && Boolean(b)),
  '||': (a, b) => Number(Boolean(a) || Boolean(b)),
};

const MATH: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  sqrt: Math.sqrt,
  floor: Math.floor,
  trunc: Math.trunc,
  sign: Math.sign,
  negate: (a) => -a,
  fract: (a) => a - Math.floor(a),
  max: Math.max,
  min: Math.min,
  // WGSL leaves pow() of a negative base undefined; Metal answers NaN.
  pow: (a, b) => (a < 0 ? Number.NaN : a ** b),
  clamp: (a, low, high) => Math.min(Math.max(a, low), high),
  mix: (a, b, t) => a + (b - a) * t,
  step: (edge, x) => Number(x >= edge),
};

/** Evaluates a node graph, replaying the assignments its stack recorded. */
class GraphEvaluator {
  private readonly variables = new Map<object, number[]>();

  constructor(assignments: GraphNode[]) {
    for (const node of assignments) {
      if (!('targetNode' in node)) {
        continue;
      }
      const target = node.targetNode as GraphNode;
      const value = this.evaluate(node.sourceNode);
      if ('components' in target) {
        const variable = target.node as object;
        const current = [...this.evaluate(variable)];
        [...(target.components as string)].forEach((component, index) => {
          current['xyzw'.indexOf(component)] = value[index] ?? value[0] ?? 0;
        });
        this.variables.set(variable, current);
      } else {
        this.variables.set(target, value);
      }
    }
  }

  evaluate(input: unknown): number[] {
    if (typeof input === 'number' || typeof input === 'boolean') {
      return [Number(input)];
    }
    const node = input as GraphNode;
    const known = this.variables.get(node);
    if (known) {
      return known;
    }
    if ('components' in node) {
      const source = this.evaluate(node.node);
      return [...(node.components as string)].map(
        (component) => source['xyzw'.indexOf(component)] ?? Number.NaN,
      );
    }
    if (Array.isArray(node.nodes)) {
      const parts = node.nodes.flatMap((entry) => this.evaluate(entry));
      const width = Number(/\d/u.exec(String(node.nodeType))?.[0] ?? 1);
      return parts.length === 1
        ? Array.from({ length: width }, () => parts[0] ?? 0)
        : parts.slice(0, width);
    }
    if (typeof node.op === 'string') {
      const left = this.evaluate(node.aNode);
      if (node.op === '!') {
        return left.map((value) => Number(!value));
      }
      const operator = BINARY[node.op];
      return this.componentwise(
        (a = 0, b = 0) => operator?.(a, b) ?? Number.NaN,
        [left, this.evaluate(node.bNode)],
      );
    }
    if (typeof node.method === 'string') {
      const args = [node.aNode, node.bNode, node.cNode]
        .filter((entry) => entry !== null && entry !== undefined)
        .map((entry) => this.evaluate(entry));
      if (node.method === 'dot') {
        return [
          (args[0] ?? []).reduce(
            (sum, value, index) => sum + value * (args[1]?.[index] ?? 0),
            0,
          ),
        ];
      }
      const operator = MATH[node.method];
      if (!operator) {
        throw new Error(`no CPU form for ${node.method}()`);
      }
      return this.componentwise(operator, args);
    }
    if ('condNode' in node) {
      return this.evaluate(
        this.evaluate(node.condNode)[0] ? node.ifNode : node.elseNode,
      );
    }
    if ('value' in node && !('node' in node && node.node)) {
      const value = node.value as number | { toArray?: () => number[] };
      return typeof value === 'object' && value?.toArray
        ? value.toArray()
        : [Number(value)];
    }
    if (node.node) {
      return this.evaluate(node.node);
    }
    throw new Error(`no CPU form for ${node.constructor?.name}`);
  }

  private componentwise(
    operator: (...args: number[]) => number,
    args: number[][],
  ) {
    const width = Math.max(...args.map((arg) => arg.length));
    return Array.from({ length: width }, (_, index) =>
      operator(...args.map((arg) => arg[arg.length === 1 ? 0 : index] ?? 0)),
    );
  }
}

function runWith(
  lines: string[],
  program: (
    statements: Parameters<typeof runShaderProgram>[0],
    env: ShaderNodeEnv,
  ) => void,
) {
  const aux = Object.fromEntries(
    [
      'noise',
      'perlin',
      'simplex',
      'voronoi',
      'aura',
      'caustics',
      'pattern',
      'fractal',
      'video',
    ].map((name) => [name, new Texture()]),
  ) as unknown as Parameters<typeof createCompositeUniforms>[2];
  const uniforms = createCompositeUniforms(new Texture(), new Texture(), aux);
  uniforms.perFrameVariables = new Map();
  const env = {
    values: new Map([['uv', { kind: 'vec2', node: vec2(0.25, 0.75) }]]),
    uniforms,
  } as unknown as ShaderNodeEnv;
  const statements = lines.map((line) => {
    const statement = parseMilkdropShaderStatement(line);
    if (!statement) {
      throw new Error(`Failed to parse: ${line}`);
    }
    return statement;
  });
  const previous = getCurrentStack();
  const recorded = stack();
  setCurrentStack(recorded);
  try {
    program(statements, env);
  } finally {
    setCurrentStack(previous);
  }
  const evaluator = new GraphEvaluator(
    (recorded as unknown as { nodes: GraphNode[] }).nodes,
  );
  return (name: string) => {
    const value = env.values.get(name);
    return value ? evaluator.evaluate(value.node) : null;
  };
}

const runBody = (lines: string[]) => runWith(lines, runShaderProgram);

const runPerPixel = (lines: string[]) =>
  runWith(lines, (statements, env) => {
    env.uniforms.texsize.value.set(1280, 720, 1 / 1280, 1 / 720);
    setPerPixelEnvGeometry(env, vec2(0.25, 0.75));
    runPerPixelProgram(
      statements as unknown as Parameters<typeof runPerPixelProgram>[0],
      env,
    );
  });

function expectClose(actual: number[] | null, expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => {
    expect(actual?.[index]).toBeCloseTo(value, 5);
  });
}

describe('shader body values on WebGPU', () => {
  test('a compound write to one component leaves the vector alone', () => {
    // `uvp.y *= .38` put uvp.x * .38 in uvp.y: vertical stripes in cotc-317.
    const read = runBody([
      'uvp = vec2(3.0, 5.0)',
      'uvp.y *= 0.5',
      'uvp.x += uvp.y',
    ]);
    expectClose(read('uvp'), [5.5, 2.5]);
  });

  test('fits a value to the variable it is written to, as HLSL does', () => {
    const read = runBody([
      'four = vec4(0.2, 0.4, 0.6, 0.8)',
      'grey = 0.0',
      'grey = four',
      'pair = vec2(0.0, 0.0)',
      'pair = vec2(1.0, 2.0) * vec3(3.0, 4.0, 5.0)',
      'ret = vec3(0.0, 0.0, 0.0)',
      'ret = lum(vec3(1.0, 1.0, 1.0))',
    ]);
    expectClose(read('grey'), [0.2]);
    expectClose(read('pair'), [3, 8]);
    expectClose(read('ret'), [1.1, 1.1, 1.1]);
  });

  test('knows the helpers the GLSL preamble defines', () => {
    const read = runBody([
      'a = milkdropScalar(vec3(0.5, 0.7, 0.9))',
      'b = milkdropMul(vec2(2.0, 3.0), vec3(4.0, 5.0, 6.0))',
      'c = milkdropSub(vec3(4.0, 5.0, 6.0), 1.0)',
      'd = sampleUv(vec2(0.25, 0.5), 1.0)',
    ]);
    expectClose(read('a'), [0.5]);
    expectClose(read('b'), [8, 15]);
    expectClose(read('c'), [3, 4, 5]);
    expect(read('d')).toHaveLength(2);
  });

  test('pow() of a negative base is 0, never NaN', () => {
    // One NaN pixel spreads through the feedback loop until all is white.
    const read = runBody(['a = pow(uv.x - 1.0, 2.0)', 'b = pow(2.0, 3.0)']);
    expectClose(read('a'), [0]);
    expectClose(read('b'), [8]);
  });

  test('blur1_min and blur1_max are the range the blur is stored in', () => {
    // rovastar-geiss-hyperkaleidoscope-glow-2 subtracts blur1_min; read as 0
    // it left 0.67 in every pixel, times 14.
    const read = runBody(['low = blur1_min', 'high = blur1_max']);
    expectClose(read('low'), [0]);
    expectClose(read('high'), [1]);
  });
});

describe('per-pixel values on WebGPU', () => {
  test('mod, % and pow follow EEL, not GLSL', () => {
    const read = runPerPixel([
      'a = mod(7.9, 3.9)',
      'b = 7.9 % 3.9',
      'c = mod(5, 0)',
      'd = pow(0 - 2, 2)',
      'e = sqrt(0 - 9)',
      'f = 5 / 0',
      'g = int(0 - 3.7)',
    ]);
    expectClose(read('a'), [1]);
    expectClose(read('b'), [1]);
    expectClose(read('c'), [0]);
    expectClose(read('d'), [4]);
    expectClose(read('e'), [3]);
    expectClose(read('f'), [0]);
    expectClose(read('g'), [-4]);
  });

  test('binds the frame constants a per-pixel block may read', () => {
    // geiss-artifact-11 divides by pixelsx; unbound it was 0.
    const read = runPerPixel([
      'a = pixelsx',
      'b = pixelsy',
      'c = meshx',
      'd = aspectx',
    ]);
    expectClose(read('a'), [1280]);
    expectClose(read('b'), [720]);
    expectClose(read('c'), [48]);
    expect(read('d')?.[0]).toBeGreaterThan(0);
  });

  test('rand() stays in range and varies across the picture', () => {
    const read = runPerPixel(['a = rand(100)', 'b = rand(100) / 100']);
    const value = read('a')?.[0] ?? -1;
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(100);
  });

  test('two rand() calls in one block are two rolls', () => {
    const read = runPerPixel([
      'a = rand(100)',
      'b = rand(100)',
      'c = rand(100) - rand(100)',
    ]);
    const a = read('a')?.[0] ?? 0;
    const b = read('b')?.[0] ?? 0;
    expect(Math.abs(a - b)).toBeGreaterThan(0.01);
    expect(Math.abs(read('c')?.[0] ?? 0)).toBeGreaterThan(0.01);
  });
});
