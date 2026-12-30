/**
 * Values in a preset shader as TSL nodes: scalars, vectors and matrices, and the
 * conversions, swizzles and operators between them.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import {
  type MilkdropShaderValueKind,
  resolveMilkdropShaderConstructorPattern,
} from 'milkdrop-toolchain/src/shader-expression-shared.ts';
import { TSL } from 'three/webgpu';
import { resolveDirectShaderSwizzle } from './feedback-manager-webgpu-bindings.ts';
import type { MilkdropShaderExpressionNode } from './types';

const {
  abs,
  dot,
  floor,
  float,
  int,
  mat3,
  mat4,
  max,
  min,
  pow,
  select,
  step,
  vec2,
  vec3,
  vec4,
} = TSL;

export type ShaderNodeValue = {
  kind: 'scalar' | 'vec2' | 'vec3' | 'vec4' | 'mat2' | 'mat3' | 'mat4';
  node: any;
  /**
   * `mat3`/`mat4` only: the column vectors the matrix was built from, so
   * element reads and writes are swizzles on a vec3/vec4 instead of dynamic
   * indexing into the matrix node. `node` is the assembled TSL matrix for
   * anything that consumes the value whole.
   */
  columns?: any[];
};

type ShaderBinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '^'
  | '<'
  | '<='
  | '>'
  | '>='
  | '=='
  | '!='
  | '&&'
  | '||'
  | '&'
  | '|';

export type DirectShaderSwizzleComponent = 'x' | 'y' | 'z' | 'w';

export function makeShaderValue(
  kind: ShaderNodeValue['kind'],
  node: any,
): ShaderNodeValue {
  return { kind, node };
}

export function shaderFloat(value: any) {
  return makeShaderValue(
    'scalar',
    typeof value === 'number' ? float(value) : value,
  );
}

export function shaderVec2(x: any, y: any) {
  return makeShaderValue('vec2', vec2(x, y));
}

export function shaderVec3(x: any, y: any, z: any) {
  return makeShaderValue('vec3', vec3(x, y, z));
}

export function shaderVec4(x: any, y: any, z: any, w: any) {
  return makeShaderValue('vec4', vec4(x, y, z, w));
}

/**
 * A mat2 is represented as a vec4 packing its two columns
 * ([c0.x, c0.y, c1.x, c1.y]) so no separate TSL matrix node is needed and
 * column reads/writes reduce to swizzles.
 */
export function shaderMat2(c0: ShaderNodeValue, c1: ShaderNodeValue) {
  return makeShaderValue(
    'mat2',
    vec4(c0.node.x, c0.node.y, c1.node.x, c1.node.y),
  );
}

export function shaderMat2Column(value: ShaderNodeValue, index: number) {
  return index === 0
    ? shaderVec2(value.node.x, value.node.y)
    : shaderVec2(value.node.z, value.node.w);
}

const ZERO_MAT2 = shaderMat2(
  shaderVec2(float(0), float(0)),
  shaderVec2(float(0), float(0)),
);

/**
 * `M[i] = v` — replace one mat2 column.
 */
export function setMat2Column(
  value: ShaderNodeValue | null,
  index: number,
  nextValue: ShaderNodeValue,
): ShaderNodeValue {
  const base = value ?? ZERO_MAT2;
  const c0 = shaderMat2Column(base, 0);
  const c1 = shaderMat2Column(base, 1);
  const assigned = coerceShaderValue(nextValue, 'vec2');
  return index === 0 ? shaderMat2(assigned, c1) : shaderMat2(c0, assigned);
}

/**
 * `M[i].x = v` — mutate one component of one mat2 column.
 */
export function setMat2Component(
  value: ShaderNodeValue | null,
  index: number,
  component: string,
  nextValue: ShaderNodeValue,
): ShaderNodeValue {
  const base = value ?? ZERO_MAT2;
  const c0 = shaderMat2Column(base, 0);
  const c1 = shaderMat2Column(base, 1);
  const columnNode = (index === 0 ? c0 : c1).node.toVar();
  const assigned = coerceShaderValue(nextValue, 'scalar').node;
  if (component === 'x' || component === 'r') {
    columnNode.x.assign(assigned);
  } else {
    columnNode.y.assign(assigned);
  }
  const rebuilt = shaderVec2(columnNode.x, columnNode.y);
  return index === 0 ? shaderMat2(rebuilt, c1) : shaderMat2(c0, rebuilt);
}

/**
 * `int(0)`, `uint(0)`, `1u`, `1` → column index.
 */
export function parseShaderIndex(expression: string): number | null {
  const cleaned = expression
    .replace(/^(?:u?int)\s*\(/iu, '')
    .replace(/\)$/u, '')
    .replace(/u$/iu, '')
    .trim();
  const parsed = Number(cleaned);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Column index of a read like `M[0]` or `M[int(0)]`. The HLSL normalizer
 * rewrites `uint(0)` to `int(0)`, so every indexed read in a native body
 * arrives as an `int(...)` call around a literal; the write side already
 * accepts that shape through `parseShaderIndex`, and reads were dropping the
 * whole statement on it.
 */
export function resolveShaderIndexExpression(
  index: MilkdropShaderExpressionNode | null | undefined,
): number | null {
  if (!index) {
    return null;
  }
  const literal =
    index.type === 'literal'
      ? index
      : index.type === 'call' &&
          (index.name === 'int' || index.name === 'uint') &&
          index.args.length === 1 &&
          index.args[0]?.type === 'literal'
        ? index.args[0]
        : null;
  if (!literal) {
    return null;
  }
  const value = Number(literal.value);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

type ShaderLargeMatrixKind = 'mat3' | 'mat4';

export function isShaderMatrixKind(
  kind: ShaderNodeValue['kind'],
): kind is 'mat2' | ShaderLargeMatrixKind {
  return kind === 'mat2' || kind === 'mat3' || kind === 'mat4';
}

export function isShaderLargeMatrixKind(
  kind: ShaderNodeValue['kind'],
): kind is ShaderLargeMatrixKind {
  return kind === 'mat3' || kind === 'mat4';
}

export function shaderMatrixSize(kind: 'mat2' | ShaderLargeMatrixKind): number {
  return kind === 'mat2' ? 2 : kind === 'mat3' ? 3 : 4;
}

export function shaderMatrixColumnKind(
  kind: ShaderLargeMatrixKind,
): 'vec3' | 'vec4' {
  return kind === 'mat3' ? 'vec3' : 'vec4';
}

export const MATRIX_COMPONENT_INDEX: Record<string, number> = {
  x: 0,
  r: 0,
  y: 1,
  g: 1,
  z: 2,
  b: 2,
  w: 3,
  a: 3,
};

/**
 * A mat3/mat4 is carried as its column vectors plus the assembled TSL matrix
 * node. The columns are what element access works on — `M[i]` is a column
 * read, `M[i].y = s` is a component write on one column — and the node is
 * what a consumer that wants the whole matrix (a `mix`, a uniform-style
 * copy) gets. GLSL and WGSL both construct matrices column by column, so
 * `mat3(c0, c1, c2)` is the same shape on either backend.
 */
export function shaderMatrix(kind: ShaderLargeMatrixKind, columns: any[]) {
  const value = makeShaderValue(
    kind,
    kind === 'mat3'
      ? mat3(columns[0], columns[1], columns[2])
      : mat4(columns[0], columns[1], columns[2], columns[3]),
  );
  value.columns = columns;
  return value;
}

/** Column vectors of a mat3/mat4 value, reading them off the node if the
 * value was assembled somewhere that did not keep them (a `mix` of two
 * matrices, for instance). */
function shaderMatrixColumns(value: ShaderNodeValue): any[] {
  if (value.columns) {
    return value.columns;
  }
  const size = shaderMatrixSize(value.kind as ShaderLargeMatrixKind);
  return Array.from({ length: size }, (_, index) =>
    value.node.element(int(index)),
  );
}

export function shaderMatrixColumn(value: ShaderNodeValue, index: number) {
  return makeShaderValue(
    shaderMatrixColumnKind(value.kind as ShaderLargeMatrixKind),
    shaderMatrixColumns(value)[index],
  );
}

function shaderMatrixFromNode(kind: ShaderLargeMatrixKind, node: any) {
  return makeShaderValue(kind, node);
}

/** `matN(s)`: `s` down the diagonal, zero elsewhere — so `mat3(0.0)` is the
 * zero matrix a bare declaration is seeded with. */
export function diagonalShaderMatrix(kind: ShaderLargeMatrixKind, scalar: any) {
  const size = shaderMatrixSize(kind);
  const zero = float(0);
  const columns = Array.from({ length: size }, (_, column) => {
    const components = Array.from({ length: size }, (_, row) =>
      row === column ? scalar : zero,
    );
    return size === 3
      ? vec3(components[0], components[1], components[2])
      : vec4(components[0], components[1], components[2], components[3]);
  });
  return shaderMatrix(kind, columns);
}

export function coerceToShaderMatrix(
  value: ShaderNodeValue,
  kind: ShaderLargeMatrixKind,
): ShaderNodeValue {
  if (value.kind === kind) {
    return value;
  }
  if (isShaderMatrixKind(value.kind)) {
    // GLSL `mat4(mat3)` / `mat3(mat4)`: copy the overlapping block, pad the
    // rest from the identity.
    const size = shaderMatrixSize(kind);
    const sourceSize = shaderMatrixSize(value.kind);
    const sourceColumns =
      value.kind === 'mat2'
        ? [shaderMat2Column(value, 0).node, shaderMat2Column(value, 1).node]
        : shaderMatrixColumns(value);
    const columns = Array.from({ length: size }, (_, column) => {
      const components = Array.from({ length: size }, (_, row) => {
        if (column < sourceSize && row < sourceSize) {
          const source = sourceColumns[column];
          return row === 0
            ? source.x
            : row === 1
              ? source.y
              : row === 2
                ? source.z
                : source.w;
        }
        return float(row === column ? 1 : 0);
      });
      return size === 3
        ? vec3(components[0], components[1], components[2])
        : vec4(components[0], components[1], components[2], components[3]);
    });
    return shaderMatrix(kind, columns);
  }
  return diagonalShaderMatrix(kind, coerceShaderValue(value, 'scalar').node);
}

/** `M[i] = v` on a mat3/mat4 — replace one column. */
export function setMatrixColumn(
  kind: ShaderLargeMatrixKind,
  value: ShaderNodeValue | null,
  index: number,
  nextValue: ShaderNodeValue,
): ShaderNodeValue {
  const base = value
    ? coerceToShaderMatrix(value, kind)
    : diagonalShaderMatrix(kind, float(0));
  const columns = [...shaderMatrixColumns(base)];
  columns[index] = coerceShaderValue(
    nextValue,
    shaderMatrixColumnKind(kind),
  ).node;
  return shaderMatrix(kind, columns);
}

/** `M[i].y = s` on a mat3/mat4 — mutate one component of one column. */
export function setMatrixComponent(
  kind: ShaderLargeMatrixKind,
  value: ShaderNodeValue | null,
  index: number,
  component: number,
  nextValue: ShaderNodeValue,
): ShaderNodeValue {
  const base = value
    ? coerceToShaderMatrix(value, kind)
    : diagonalShaderMatrix(kind, float(0));
  const columns = [...shaderMatrixColumns(base)];
  const columnNode = columns[index].toVar();
  const assigned = coerceShaderValue(nextValue, 'scalar').node;
  const target =
    component === 0
      ? columnNode.x
      : component === 1
        ? columnNode.y
        : component === 2
          ? columnNode.z
          : columnNode.w;
  target.assign(assigned);
  columns[index] =
    kind === 'mat3'
      ? vec3(columnNode.x, columnNode.y, columnNode.z)
      : vec4(columnNode.x, columnNode.y, columnNode.z, columnNode.w);
  return shaderMatrix(kind, columns);
}

export function transposeShaderMatrix(value: ShaderNodeValue): ShaderNodeValue {
  const kind = value.kind as ShaderLargeMatrixKind;
  const size = shaderMatrixSize(kind);
  const columns = shaderMatrixColumns(value);
  const component = (node: any, row: number) =>
    row === 0 ? node.x : row === 1 ? node.y : row === 2 ? node.z : node.w;
  const transposed = Array.from({ length: size }, (_, column) => {
    const components = Array.from({ length: size }, (_, row) =>
      component(columns[row], column),
    );
    return size === 3
      ? vec3(components[0], components[1], components[2])
      : vec4(components[0], components[1], components[2], components[3]);
  });
  return shaderMatrix(kind, transposed);
}

/**
 * Column-major matrix arithmetic for mat3/mat4, written out on the columns
 * rather than handed to TSL's operator nodes: `vec * mat` (the row-vector
 * product MilkDrop's transpiled bodies use for rotations — `(p / q7) *
 * tmpvar_1`) has no single TSL operator, and spelling every case the same
 * way keeps the two backends' semantics identical by construction.
 */
function applyShaderMatrixBinaryNode(
  operator: ShaderBinaryOperator,
  left: ShaderNodeValue,
  right: ShaderNodeValue,
): ShaderNodeValue {
  const kind = (
    isShaderLargeMatrixKind(left.kind) ? left.kind : right.kind
  ) as ShaderLargeMatrixKind;
  const size = shaderMatrixSize(kind);
  const columnKind = shaderMatrixColumnKind(kind);
  const buildColumn = (components: any[]) =>
    size === 3
      ? vec3(components[0], components[1], components[2])
      : vec4(components[0], components[1], components[2], components[3]);
  const component = (node: any, row: number) =>
    row === 0 ? node.x : row === 1 ? node.y : row === 2 ? node.z : node.w;
  const matrixTimesVector = (columns: any[], vector: any) =>
    columns
      .slice(1)
      .reduce(
        (sum, column, index) =>
          sum.add(column.mul(component(vector, index + 1))),
        columns[0].mul(component(vector, 0)),
      );

  if (operator === '*') {
    if (isShaderMatrixKind(left.kind) && isShaderMatrixKind(right.kind)) {
      // Either side may still be a mat2; coerceToShaderMatrix pads it.
      const a = shaderMatrixColumns(coerceToShaderMatrix(left, kind));
      const b = shaderMatrixColumns(coerceToShaderMatrix(right, kind));
      return shaderMatrix(
        kind,
        b.map((column) => matrixTimesVector(a, column)),
      );
    }
    if (isShaderLargeMatrixKind(left.kind) && right.kind !== 'scalar') {
      // M * v: sum of columns weighted by v's components.
      const v = coerceShaderValue(right, columnKind).node;
      return makeShaderValue(
        columnKind,
        matrixTimesVector(shaderMatrixColumns(left), v),
      );
    }
    if (isShaderLargeMatrixKind(right.kind) && left.kind !== 'scalar') {
      // v * M: one dot product per column.
      const v = coerceShaderValue(left, columnKind).node;
      return makeShaderValue(
        columnKind,
        buildColumn(shaderMatrixColumns(right).map((column) => dot(v, column))),
      );
    }
    const matrix = isShaderLargeMatrixKind(left.kind) ? left : right;
    const scalar = coerceShaderValue(
      isShaderLargeMatrixKind(left.kind) ? right : left,
      'scalar',
    ).node;
    return shaderMatrix(
      kind,
      shaderMatrixColumns(matrix).map((column) => column.mul(scalar)),
    );
  }
  if (
    operator === '/' &&
    isShaderLargeMatrixKind(left.kind) &&
    !isShaderMatrixKind(right.kind)
  ) {
    const divisor = createSafeDivisorNode(
      coerceShaderValue(right, 'scalar').node,
    );
    return shaderMatrix(
      kind,
      shaderMatrixColumns(left).map((column) => column.div(divisor)),
    );
  }
  if (operator === '+' || operator === '-') {
    const a = shaderMatrixColumns(coerceToShaderMatrix(left, kind));
    const b = shaderMatrixColumns(coerceToShaderMatrix(right, kind));
    return shaderMatrix(
      kind,
      a.map((column, index) =>
        operator === '+' ? column.add(b[index]) : column.sub(b[index]),
      ),
    );
  }
  return left;
}

/** mat2 * v and v * mat2 and mat2 * mat2 column-major products. */
function multiplyMat2(
  operator: '*' | '/' | '%',
  left: ShaderNodeValue,
  right: ShaderNodeValue,
): ShaderNodeValue {
  if (operator !== '*') {
    return left;
  }
  if (left.kind === 'mat2' && right.kind === 'mat2') {
    const a0 = shaderMat2Column(left, 0);
    const a1 = shaderMat2Column(left, 1);
    const b0 = shaderMat2Column(right, 0);
    const b1 = shaderMat2Column(right, 1);
    const matTimesVec = (
      m0: ShaderNodeValue,
      m1: ShaderNodeValue,
      v: ShaderNodeValue,
    ) =>
      shaderVec2(
        m0.node.x.mul(v.node.x).add(m1.node.x.mul(v.node.y)),
        m0.node.y.mul(v.node.x).add(m1.node.y.mul(v.node.y)),
      );
    return shaderMat2(matTimesVec(a0, a1, b0), matTimesVec(a0, a1, b1));
  }
  const mat = left.kind === 'mat2' ? left : right;
  const scalar = left.kind === 'mat2' ? right : left;
  const c0 = shaderMat2Column(mat, 0);
  const c1 = shaderMat2Column(mat, 1);
  const s = coerceShaderValue(scalar, 'scalar').node;
  return shaderMat2(
    shaderVec2(c0.node.x.mul(s), c0.node.y.mul(s)),
    shaderVec2(c1.node.x.mul(s), c1.node.y.mul(s)),
  );
}

export function shaderValueFromNode(node: any, kind: ShaderNodeValue['kind']) {
  if (kind === 'scalar') {
    return shaderFloat(node);
  }
  if (kind === 'mat3' || kind === 'mat4') {
    return shaderMatrixFromNode(kind, node);
  }
  if (kind === 'mat2') {
    return makeShaderValue('mat2', node);
  }
  if (kind === 'vec2') {
    return makeShaderValue('vec2', node);
  }
  if (kind === 'vec3') {
    return makeShaderValue('vec3', node);
  }
  return makeShaderValue('vec4', node);
}

export function getDirectShaderSwizzleComponentNode(
  value: ShaderNodeValue,
  component: DirectShaderSwizzleComponent,
) {
  if (value.kind === 'scalar') {
    return value.node;
  }
  if (component === 'w') {
    return value.kind === 'vec4' ? value.node.w : value.node.z;
  }
  if (component === 'x') {
    return value.node.x;
  }
  if (component === 'y') {
    return value.node.y;
  }
  return value.node.z;
}

export function resolveShaderSwizzle(
  kind: ShaderNodeValue['kind'],
  property: string,
): {
  kind: ShaderNodeValue['kind'];
  components: DirectShaderSwizzleComponent[];
} | null {
  if (kind === 'scalar') return null;
  if (isShaderMatrixKind(kind)) return null;
  if (kind !== 'vec4') {
    return resolveDirectShaderSwizzle(kind, property);
  }
  const normalized = property.toLowerCase();
  const componentMap: Record<string, DirectShaderSwizzleComponent> = {
    x: 'x',
    y: 'y',
    z: 'z',
    w: 'w',
    r: 'x',
    g: 'y',
    b: 'z',
    a: 'w',
  };
  if (
    normalized.length < 1 ||
    normalized.length > 4 ||
    [...normalized].some((entry) => !(entry in componentMap))
  ) {
    return null;
  }
  const components = [...normalized].map((entry) => componentMap[entry]);
  return {
    kind:
      components.length === 1
        ? 'scalar'
        : components.length === 2
          ? 'vec2'
          : components.length === 3
            ? 'vec3'
            : 'vec4',
    components,
  };
}

export function buildDirectShaderSwizzleValue(
  value: ShaderNodeValue,
  property: string,
): ShaderNodeValue | null {
  if (value.kind === 'scalar') {
    // HLSL swizzles a float (`lum(ret).xxx`): every component is the float.
    if (!/^(?:[xyzw]{1,4}|[rgba]{1,4})$/iu.test(property)) {
      return null;
    }
    return property.length === 1
      ? value
      : coerceShaderValue(value, vectorKind(property.length));
  }
  const swizzle = resolveShaderSwizzle(value.kind, property);
  if (!swizzle) {
    return null;
  }
  const componentNodes = swizzle.components.map((component) =>
    getDirectShaderSwizzleComponentNode(value, component),
  );
  if (swizzle.kind === 'scalar') {
    return shaderFloat(componentNodes[0]);
  }
  if (swizzle.kind === 'vec2') {
    return shaderVec2(componentNodes[0], componentNodes[1]);
  }
  if (swizzle.kind === 'vec3') {
    return shaderVec3(componentNodes[0], componentNodes[1], componentNodes[2]);
  }
  return shaderVec4(
    componentNodes[0],
    componentNodes[1],
    componentNodes[2],
    componentNodes[3],
  );
}

const VECTOR_KINDS = ['scalar', 'vec2', 'vec3', 'vec4'] as const;

function vectorKind(width: number) {
  return VECTOR_KINDS[Math.min(4, Math.max(1, width)) - 1] ?? 'scalar';
}

/** Components in a scalar or vector value; a mat2 is packed as its four. */
function shaderValueWidth(kind: ShaderNodeValue['kind']): number {
  return kind === 'mat2' ? 4 : VECTOR_KINDS.indexOf(kind as 'vec2') + 1;
}

/**
 * `vecN(...)` from any split of components across arguments: one scalar
 * splats, spare components are cut off (`vec3(roam_cos)`), and a short call
 * pads with zeros. The same results as GLSL's constructors and the
 * milkdropVec3/milkdropVec4 overloads WebGL compiles.
 */
export function buildShaderVector(
  width: 2 | 3 | 4,
  args: ShaderNodeValue[],
): ShaderNodeValue | null {
  if (args.length === 0) {
    return null;
  }
  const kind = vectorKind(width);
  if (args.length === 1 && args[0]) {
    return coerceShaderValue(args[0], kind);
  }
  const components: any[] = [];
  for (const arg of args) {
    if (isShaderLargeMatrixKind(arg.kind)) {
      return null;
    }
    const argWidth = shaderValueWidth(arg.kind);
    for (let i = 0; i < argWidth && components.length < width; i += 1) {
      components.push(
        argWidth === 1
          ? arg.node
          : [arg.node.x, arg.node.y, arg.node.z, arg.node.w][i],
      );
    }
  }
  while (components.length < width) {
    components.push(float(0));
  }
  return width === 2
    ? shaderVec2(components[0], components[1])
    : width === 3
      ? shaderVec3(components[0], components[1], components[2])
      : shaderVec4(components[0], components[1], components[2], components[3]);
}

export function resolveDirectShaderConstructorPattern(
  name: string,
  argKinds: Array<ShaderNodeValue['kind']>,
) {
  return resolveMilkdropShaderConstructorPattern(
    name,
    argKinds as MilkdropShaderValueKind[],
  );
}

export function coerceShaderValue(
  value: ShaderNodeValue,
  target: ShaderNodeValue['kind'],
): ShaderNodeValue {
  if (value.kind === target) {
    return value;
  }
  if (target === 'mat3' || target === 'mat4') {
    return coerceToShaderMatrix(value, target);
  }
  if (isShaderLargeMatrixKind(value.kind)) {
    if (target === 'mat2') {
      // GLSL `mat2(mat3)`: the top-left block.
      const columns = shaderMatrixColumns(value);
      return shaderMat2(
        shaderVec2(columns[0].x, columns[0].y),
        shaderVec2(columns[1].x, columns[1].y),
      );
    }
    // A matrix where a vector is wanted: its first column, which is what the
    // mat2 path below does through its vec4 packing.
    return coerceShaderValue(shaderMatrixColumn(value, 0), target);
  }
  if (target === 'mat2') {
    if (value.kind === 'vec4') {
      return makeShaderValue('mat2', value.node);
    }
    const v = coerceShaderValue(value, 'scalar').node;
    return shaderMat2(shaderVec2(v, float(0)), shaderVec2(float(0), v));
  }
  if (target === 'scalar') {
    // HLSL keeps a vector's first component when a float is wanted.
    return shaderFloat(value.node.x);
  }
  if (target === 'vec2') {
    if (value.kind === 'scalar') {
      return makeShaderValue('vec2', vec2(value.node, value.node));
    }
    return makeShaderValue('vec2', vec2(value.node.x, value.node.y));
  }
  if (target === 'vec3') {
    if (value.kind === 'scalar') {
      return makeShaderValue('vec3', vec3(value.node, value.node, value.node));
    }
    if (value.kind === 'vec2') {
      return makeShaderValue(
        'vec3',
        vec3(value.node.x, value.node.y, float(0)),
      );
    }
    return makeShaderValue(
      'vec3',
      vec3(value.node.x, value.node.y, value.node.z),
    );
  }
  if (value.kind === 'scalar') {
    return makeShaderValue(
      'vec4',
      vec4(value.node, value.node, value.node, value.node),
    );
  }
  if (value.kind === 'vec2') {
    return makeShaderValue(
      'vec4',
      vec4(value.node.x, value.node.y, float(0), float(0)),
    );
  }
  if (value.kind === 'vec3') {
    return makeShaderValue(
      'vec4',
      vec4(value.node.x, value.node.y, value.node.z, float(0)),
    );
  }
  return value;
}

export function getShaderResultKind(
  left: ShaderNodeValue,
  right: ShaderNodeValue,
): ShaderNodeValue['kind'] {
  if (isShaderLargeMatrixKind(left.kind)) {
    return left.kind;
  }
  if (isShaderLargeMatrixKind(right.kind)) {
    return right.kind;
  }
  if (left.kind === 'mat2' || right.kind === 'mat2') {
    return 'mat2';
  }
  // A scalar promotes to the other side's width. Two vectors of different
  // widths meet at the narrower one, as in HLSL and the milkdropAdd/Mul
  // overloads WebGL compiles; widening the short one with zeros instead
  // turned `texsize * uv` into a vec4 with two dead components.
  if (left.kind === 'scalar') {
    return right.kind;
  }
  if (right.kind === 'scalar') {
    return left.kind;
  }
  return vectorKind(
    Math.min(shaderValueWidth(left.kind), shaderValueWidth(right.kind)),
  );
}

/** Truthiness as 0 or 1, per component for a vector. */
export function toShaderBool(value: ShaderNodeValue) {
  return step(0.0001, abs(value.node));
}

/**
 * Smallest divisor magnitude the executor will divide by, so `x / 0` produces
 * a large number rather than an infinity that poisons the frame.
 */
const DIVIDE_EPSILON = 0.000001;

/**
 * Division that neither flips the sign of its result nor manufactures one out
 * of a NaN.
 *
 * The guard this replaces was `left / max(abs(right), eps)`, which got both
 * wrong. Taking `abs` of the divisor made `x / -2.0` evaluate as `x / 2.0`, so
 * every quotient with a negative denominator came out mirrored — which is most
 * of the screen for the `x / y` in the inlined `atan2` that MilkDrop's shader
 * transpiler emits. And `max(NaN, eps)` returns `eps` under WGSL's select-based
 * max, so a NaN divisor became a divide by one millionth: `0.1 / sqrt(negative)`
 * turned into 1e5 and saturated the whole frame white instead of producing the
 * NaN that WebGL's raw GLSL produces and renders as black.
 *
 * Only a divisor whose magnitude is genuinely near zero is lifted, and it is
 * lifted to `±eps` keeping its sign. `abs(NaN) < eps` is false, so a NaN
 * divisor stays NaN and the NaN propagates, matching the other backend.
 */
function createSafeDivisorNode(right: any) {
  const magnitude = max(abs(right), DIVIDE_EPSILON);
  const signedFloor = select(right.lessThan(0), magnitude.mul(-1), magnitude);
  return select(abs(right).lessThan(DIVIDE_EPSILON), signedFloor, right);
}

/**
 * pow() with the base floored at zero. A negative base is NaN, and one NaN
 * pixel written to the feedback spreads until the whole picture is flat.
 * WebGL compiles every preset pow() as milkdropPow, which has the same floor.
 */
export function createPowNode(base: any, exponent: any) {
  return pow(max(base, 0), exponent);
}

function createDivideNode(left: any, right: any) {
  return left.div(createSafeDivisorNode(right));
}

export function createModNode(left: any, right: any) {
  return left.sub(floor(createDivideNode(left, right)).mul(right));
}

export function createComparisonNode(operator: string, left: any, right: any) {
  switch (operator) {
    case '<':
      return select(left.lessThan(right), float(1), float(0));
    case '<=':
      return select(left.lessThanEqual(right), float(1), float(0));
    case '>':
      return select(left.greaterThan(right), float(1), float(0));
    case '>=':
      return select(left.greaterThanEqual(right), float(1), float(0));
    case '==':
      return select(abs(left.sub(right)).lessThan(0.0001), float(1), float(0));
    case '!=':
      return select(abs(left.sub(right)).lessThan(0.0001), float(0), float(1));
    default:
      return float(0);
  }
}

export function applyShaderBinaryNode(
  operator: ShaderBinaryOperator,
  left: ShaderNodeValue,
  right: ShaderNodeValue,
): ShaderNodeValue {
  if (operator === '&&' || operator === '||') {
    const leftBool = toShaderBool(coerceShaderValue(left, 'scalar'));
    const rightBool = toShaderBool(coerceShaderValue(right, 'scalar'));
    return shaderFloat(
      operator === '&&'
        ? leftBool.mul(rightBool)
        : min(float(1), leftBool.add(rightBool)),
    );
  }

  if (
    isShaderLargeMatrixKind(left.kind) ||
    isShaderLargeMatrixKind(right.kind)
  ) {
    return applyShaderMatrixBinaryNode(operator, left, right);
  }

  // mat2 arithmetic is column-major and never reduces to the generic
  // kind-coercion path (vec2 * mat2 yields vec2, mat2 * mat2 yields mat2).
  if (left.kind === 'mat2' || right.kind === 'mat2') {
    if (operator === '*' || operator === '/' || operator === '%') {
      if (
        (operator === '*' && left.kind === 'mat2' && right.kind === 'vec2') ||
        (operator === '*' && left.kind === 'vec2' && right.kind === 'mat2')
      ) {
        const mat = left.kind === 'mat2' ? left : right;
        const vec = left.kind === 'mat2' ? right : left;
        const c0 = shaderMat2Column(mat, 0);
        const c1 = shaderMat2Column(mat, 1);
        const v = coerceShaderValue(vec, 'vec2').node;
        return left.kind === 'mat2'
          ? shaderVec2(
              c0.node.x.mul(v.x).add(c1.node.x.mul(v.y)),
              c0.node.y.mul(v.x).add(c1.node.y.mul(v.y)),
            )
          : shaderVec2(
              v.x.mul(c0.node.x).add(v.y.mul(c0.node.y)),
              v.x.mul(c1.node.x).add(v.y.mul(c1.node.y)),
            );
      }
      return multiplyMat2(operator, left, right);
    }
    if (left.kind === 'mat2' && right.kind === 'mat2') {
      const l0 = shaderMat2Column(left, 0);
      const l1 = shaderMat2Column(left, 1);
      const r0 = shaderMat2Column(right, 0);
      const r1 = shaderMat2Column(right, 1);
      const combine = (a: ShaderNodeValue, b: ShaderNodeValue) =>
        operator === '+'
          ? shaderVec2(a.node.x.add(b.node.x), a.node.y.add(b.node.y))
          : shaderVec2(a.node.x.sub(b.node.x), a.node.y.sub(b.node.y));
      return shaderMat2(combine(l0, r0), combine(l1, r1));
    }
    return left;
  }

  const kind = getShaderResultKind(left, right);
  const lhs = coerceShaderValue(left, kind).node;
  const rhs = coerceShaderValue(right, kind).node;

  switch (operator) {
    case '+':
      return shaderValueFromNode(lhs.add(rhs), kind);
    case '-':
      return shaderValueFromNode(lhs.sub(rhs), kind);
    case '*':
      return shaderValueFromNode(lhs.mul(rhs), kind);
    case '/':
      return shaderValueFromNode(createDivideNode(lhs, rhs), kind);
    case '%':
      return shaderValueFromNode(createModNode(lhs, rhs), kind);
    case '^':
      return shaderValueFromNode(createPowNode(lhs, rhs), kind);
    case '<':
    case '<=':
    case '>':
    case '>=':
    case '==':
    case '!=':
      return shaderFloat(createComparisonNode(operator, lhs, rhs));
    default:
      return left;
  }
}
