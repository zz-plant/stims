/**
 * Shared MilkDrop Renderer Adapter — implements common mesh construction, instanced buffer management,
 * custom shape geometries, particle vertices, and blending state setups for WebGL2 and WebGPU.
 */

import type { Camera, PointsMaterial, Scene, Texture } from 'three';
import {
  AddEquation,
  BufferGeometry,
  CustomBlending,
  DstColorFactor,
  DynamicDrawUsage,
  Float32BufferAttribute,
  type Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Line,
  type LineBasicMaterial,
  type LineSegments,
  type Material,
  type Mesh,
  type MeshBasicMaterial,
  NormalBlending,
  OneFactor,
  PlaneGeometry,
  type Points,
  ReverseSubtractEquation,
  Shape,
  ShapeGeometry,
  Sphere,
  SrcAlphaFactor,
  Vector2,
  Vector3,
  ZeroFactor,
} from 'three';
import { disposeGeometry, disposeMaterial } from '../utils/three/three-dispose';
import type { MilkdropBackendBehavior } from './backend-behavior';
import type {
  MilkdropBorderVisual,
  MilkdropColor,
  MilkdropCompiledPreset,
  MilkdropFeedbackManager,
  MilkdropFeedbackSetRenderTarget,
  MilkdropProceduralCustomWaveVisual,
  MilkdropProceduralWaveVisual,
  MilkdropShapeVisual,
  MilkdropWaveVisual,
} from './types';
import type { MilkdropWebGpuOptimizationFlags } from './webgpu-optimization-flags';

export type RendererLike = {
  isWebGPURenderer?: boolean;
  depth?: boolean;
  getSize?: (target: Vector2) => Vector2;
  getDrawingBufferSize?: (target: Vector2) => Vector2;
  render: (scene: Scene, camera: Camera) => void;
  setRenderTarget?: RendererSetRenderTarget;
};

export type RendererSetRenderTarget = {
  bivarianceHack: MilkdropFeedbackSetRenderTarget;
}['bivarianceHack'];

export type MilkdropRendererAdapterConfig = {
  scene: Scene;
  camera: Camera;
  renderer?: RendererLike | null;
  backend: 'webgl' | 'webgpu';
  preset?: MilkdropCompiledPreset | null;
  behavior?: MilkdropBackendBehavior;
  createFeedbackManager?: MilkdropFeedbackManagerFactory;
  batcher?: MilkdropRendererBatcher | null;
  fallbackCustomWaves?: boolean;
  webgpuOptimizationFlags?: MilkdropWebGpuOptimizationFlags;
  /**
   * Keep the deck a live crossfade retires, for the next crossfade to reuse.
   * Defaults to true except on low- and mid-tier devices, where a second
   * resident feedback chain costs more memory than rebuilding one per switch.
   */
  keepSpareDeck?: boolean;
};

export type MilkdropRendererBatcher = {
  attach: (root: Group) => void;
  dispose: () => void;
  /** Hides every batched target belonging to the blend layer. Batched
   * targets live under the batcher's own root, not the adapter's blend
   * groups, so blend end must hide them here or their last synced
   * instances keep rendering as a ghost of the outgoing preset. */
  hideBlendTargets?: () => void;
  /** Hides one layer's batched targets — 'main' or the 'blend' layer — and
   * returns what restores their visibility. Each deck of a live crossfade
   * renders only its own preset's geometry. */
  hideLayer?: (layer: 'main' | 'blend') => () => void;
  disposeWithCaches?: () => void;
  /** The height of one pixel of the target in scene units, so that no line is
   * drawn thinner than a pixel. */
  setUnitsPerPixel?: (unitsPerPixel: number) => void;
  /** `wrap` follows the preset's bTexWrap: off stretches the edge pixels. */
  setShapeTexture?: (texture: Texture | null, wrap?: boolean) => void;
  renderWaveGroup?: (
    target:
      | 'main-wave'
      | 'custom-wave'
      | 'blend-main-wave'
      | 'blend-custom-wave',
    group: Group,
    waves: MilkdropWaveVisual[],
    alphaMultiplier: number,
  ) => boolean;
  renderProceduralWaveGroup?: (
    group: Group,
    waves: MilkdropProceduralWaveVisual[],
  ) => boolean;
  renderProceduralCustomWaveGroup?: (
    group: Group,
    waves: MilkdropProceduralCustomWaveVisual[],
  ) => boolean;
  renderShapeGroup?: (
    target: 'shapes' | 'blend-shapes',
    group: Group,
    shapes: MilkdropShapeVisual[],
    alphaMultiplier: number,
  ) => boolean;
  renderBorderGroup?: (
    target: 'borders' | 'blend-borders',
    group: Group,
    borders: MilkdropBorderVisual[],
    alphaMultiplier: number,
    screenAspect: number,
  ) => boolean;
  renderLineVisualGroup?: (
    target: 'motion-vectors' | 'blend-motion-vectors',
    group: Group,
    lines: Array<{
      positions: ArrayLike<number>;
      color: MilkdropColor;
      alpha: number;
      additive?: boolean;
    }>,
    alphaMultiplier: number,
  ) => boolean;
};

export type MilkdropFeedbackManagerFactory = (
  width: number,
  height: number,
) => MilkdropFeedbackManager;
export const MAX_MILKDROP_POLYGON_SIDES = 128;

const SHARED_GEOMETRY_FLAG = 'milkdropSharedGeometry';
export const BACKGROUND_GEOMETRY = markSharedGeometry(
  new PlaneGeometry(6.4, 6.4),
);
const polygonFillGeometryCache = new Map<number, ShapeGeometry>();
const polygonOutlineGeometryCache = new Map<string, BufferGeometry>();

export function getShaderTextureSourceId(source: string) {
  switch (source) {
    case 'video':
      return 8;
    case 'pattern':
      return 6;
    case 'fractal':
      return 7;
    case 'caustics':
      return 5;
    case 'aura':
      return 4;
    case 'voronoi':
      return 3;
    case 'simplex':
      return 2;
    case 'perlin':
      return 9;
    case 'noise':
      return 1;
    // projectM's noise_lq/noisevol are white noise generated in code
    // (PerlinNoise.cpp), not the smooth perlin PNG the `noise` slot loads.
    case 'noise_lq':
      return 10;
    case 'noisevol':
      return 11;
    default:
      return 0;
  }
}

export function getShaderTextureBlendModeId(mode: string) {
  switch (mode) {
    case 'replace':
      return 1;
    case 'mix':
      return 2;
    case 'add':
      return 3;
    case 'multiply':
      return 4;
    case 'subtract':
      return 5;
    default:
      return 0;
  }
}

export function getShaderSampleDimensionId(dimension: '2d' | '3d') {
  return dimension === '3d' ? 1 : 0;
}

export function markSharedGeometry<T extends BufferGeometry>(geometry: T) {
  geometry.userData[SHARED_GEOMETRY_FLAG] = true;
  return geometry;
}

export function isSharedGeometry(geometry: BufferGeometry) {
  return geometry.userData[SHARED_GEOMETRY_FLAG] === true;
}

export function setGeometryBoundingSphere(
  geometry: BufferGeometry,
  center: Vector3,
  radius: number,
) {
  if (!geometry.boundingSphere) {
    geometry.boundingSphere = new Sphere(center.clone(), radius);
    return geometry.boundingSphere;
  }
  geometry.boundingSphere.center.copy(center);
  geometry.boundingSphere.radius = radius;
  return geometry.boundingSphere;
}

export function setSharedGeometryBounds(
  geometry: BufferGeometry,
  {
    center = new Vector3(0, 0, 0),
    radius,
  }: {
    center?: Vector3;
    radius: number;
  },
) {
  setGeometryBoundingSphere(geometry, center, radius);
  return geometry;
}

const ZERO_VECTOR3 = new Vector3(0, 0, 0);
const scratchBoundsCenter = new Vector3();

export function setGeometryBoundsFromPositions(
  geometry: BufferGeometry,
  positions: ArrayLike<number>,
) {
  if (positions.length < 3) {
    return setGeometryBoundingSphere(geometry, ZERO_VECTOR3, 0);
  }

  let minX = positions[0] ?? 0;
  let maxX = minX;
  let minY = positions[1] ?? 0;
  let maxY = minY;
  let minZ = positions[2] ?? 0;
  let maxZ = minZ;

  for (let index = 3; index < positions.length; index += 3) {
    const x = positions[index] ?? 0;
    const y = positions[index + 1] ?? 0;
    const z = positions[index + 2] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }

  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  scratchBoundsCenter.set(centerX, centerY, centerZ);
  let radiusSq = 0;

  for (let index = 0; index < positions.length; index += 3) {
    const dx = (positions[index] ?? 0) - centerX;
    const dy = (positions[index + 1] ?? 0) - centerY;
    const dz = (positions[index + 2] ?? 0) - centerZ;
    radiusSq = Math.max(radiusSq, dx * dx + dy * dy + dz * dz);
  }

  return setGeometryBoundingSphere(
    geometry,
    scratchBoundsCenter,
    Math.sqrt(radiusSq),
  );
}

export function markAlwaysOnscreen<
  T extends Group | Mesh | Line | LineSegments | Points,
>(object: T) {
  object.frustumCulled = false;
  return object;
}

export function normalizeMilkdropPolygonSides(sides: number) {
  if (!Number.isFinite(sides)) {
    return 3;
  }
  return Math.min(MAX_MILKDROP_POLYGON_SIDES, Math.max(3, Math.round(sides)));
}

export function getUnitPolygonVertices(sides: number) {
  const safeSides = normalizeMilkdropPolygonSides(sides);
  return Array.from({ length: safeSides }, (_, index) => {
    const theta =
      (index / safeSides) * Math.PI * 2 + Math.PI / Math.max(3, safeSides);
    return new Vector2(Math.cos(theta), Math.sin(theta));
  });
}

export function getUnitPolygonFillGeometry(sides: number) {
  const safeSides = normalizeMilkdropPolygonSides(sides);
  const cached = polygonFillGeometryCache.get(safeSides);
  if (cached) {
    return cached;
  }

  const vertices = getUnitPolygonVertices(safeSides);
  const firstVertex = vertices[0] ?? new Vector2(1, 0);
  const fillShape = new Shape();
  fillShape.moveTo(firstVertex.x, firstVertex.y);
  vertices.slice(1).forEach((vertex) => fillShape.lineTo(vertex.x, vertex.y));
  fillShape.lineTo(firstVertex.x, firstVertex.y);

  const geometry = markSharedGeometry(new ShapeGeometry(fillShape));
  setSharedGeometryBounds(geometry, { radius: 1 });
  polygonFillGeometryCache.set(safeSides, geometry);
  return geometry;
}

export function getUnitPolygonOutlineGeometry(sides: number) {
  const safeSides = normalizeMilkdropPolygonSides(sides);
  const cached = polygonOutlineGeometryCache.get(`open:${safeSides}`);
  if (cached) {
    return cached;
  }

  const geometry = markSharedGeometry(new BufferGeometry());
  const positions = getUnitPolygonVertices(safeSides).flatMap((vertex) => [
    vertex.x,
    vertex.y,
    0,
  ]);
  ensureGeometryPositions(geometry, positions);
  polygonOutlineGeometryCache.set(`open:${safeSides}`, geometry);
  return geometry;
}

export function getUnitPolygonClosedLineGeometry(sides: number) {
  const safeSides = normalizeMilkdropPolygonSides(sides);
  const cached = polygonOutlineGeometryCache.get(`closed:${safeSides}`);
  if (cached) {
    return cached;
  }

  const geometry = markSharedGeometry(new BufferGeometry());
  const positions = closeLinePositions(
    getUnitPolygonVertices(safeSides).flatMap((vertex) => [
      vertex.x,
      vertex.y,
      0,
    ]),
  );
  ensureGeometryPositions(geometry, positions);
  polygonOutlineGeometryCache.set(`closed:${safeSides}`, geometry);
  return geometry;
}

export function clearSharedMilkdropGeometries() {
  disposeGeometry(BACKGROUND_GEOMETRY);
  for (const geometry of polygonFillGeometryCache.values()) {
    disposeGeometry(geometry);
  }
  polygonFillGeometryCache.clear();
  for (const geometry of polygonOutlineGeometryCache.values()) {
    disposeGeometry(geometry);
  }
  polygonOutlineGeometryCache.clear();
}

export function closeLinePositions<T extends ArrayLike<number>>(
  positions: T,
): T | Float32Array {
  if (positions.length < 6) {
    return positions;
  }
  const firstX = positions[0];
  const firstY = positions[1];
  const firstZ = positions[2];
  const lastIndex = positions.length - 3;
  if (
    positions[lastIndex] === firstX &&
    positions[lastIndex + 1] === firstY &&
    positions[lastIndex + 2] === firstZ
  ) {
    return positions;
  }
  // Single typed-array copy; the previous [...Array.from(positions), ...]
  // materialized the whole wave as boxed JS numbers twice per closed
  // wave/border per frame.
  const closed = new Float32Array(positions.length + 3);
  closed.set(positions);
  closed[positions.length] = firstX;
  closed[positions.length + 1] = firstY;
  closed[positions.length + 2] = firstZ;
  return closed;
}

export function getWaveLinePositions(
  wave: MilkdropWaveVisual,
  behavior: MilkdropBackendBehavior,
) {
  return wave.closed && behavior.closeLinesManually
    ? closeLinePositions(wave.positions)
    : wave.positions;
}

export function getBorderLinePositions(
  border: MilkdropBorderVisual,
  z: number,
  behavior: MilkdropBackendBehavior,
) {
  const inset = border.key === 'outer' ? border.size : border.size + 0.08;
  const left = -1 + inset * 2;
  const right = 1 - inset * 2;
  const top = 1 - inset * 2;
  const bottom = -1 + inset * 2;
  const positions = [
    left,
    top,
    z,
    right,
    top,
    z,
    right,
    bottom,
    z,
    left,
    bottom,
    z,
  ];
  return behavior.closeLinesManually
    ? closeLinePositions(positions)
    : positions;
}

export function getShapeFillFallbackColor(shape: MilkdropShapeVisual) {
  if (!shape.secondaryColor) {
    return shape.color;
  }
  return {
    r: (shape.color.r + shape.secondaryColor.r) * 0.5,
    g: (shape.color.g + shape.secondaryColor.g) * 0.5,
    b: (shape.color.b + shape.secondaryColor.b) * 0.5,
    a: Math.max(shape.color.a ?? 0.4, shape.secondaryColor.a ?? 0),
  };
}

export function lerpNumber(previous: number, current: number, mix: number) {
  return previous + (current - previous) * mix;
}

export function isFeedbackCapableRenderer(
  renderer: RendererLike | null,
): renderer is RendererLike & {
  getSize: (target: Vector2) => Vector2;
  setRenderTarget: RendererSetRenderTarget;
} {
  return !!renderer && !!renderer.getSize && !!renderer.setRenderTarget;
}

/**
 * Adds light without covering anything. The geometry is drawn into a target of
 * its own and laid over the warped previous frame by its alpha, so three.js's
 * AdditiveBlending, which adds the alpha up too, hid the picture behind every
 * additive shape and wave instead of adding to it.
 */
export const ADDITIVE_BLEND = {
  blending: CustomBlending,
  blendEquation: AddEquation,
  blendSrc: SrcAlphaFactor,
  blendDst: OneFactor,
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
} as const;

/** The blend settings for a visual that may be additive. */
export function getBlendParameters(additive: boolean) {
  return additive ? ADDITIVE_BLEND : { blending: NormalBlending };
}

export function setMaterialColor(
  material: LineBasicMaterial | MeshBasicMaterial | PointsMaterial,
  value: { r: number; g: number; b: number },
  opacity: number,
) {
  material.color.setRGB(value.r, value.g, value.b);
  material.opacity = opacity;
  // Always in three's transparent list, which draws in renderOrder. An opaque
  // material is drawn before that whole list, so a full-strength wave went
  // under every shape instead of over it.
  material.transparent = true;
}

export type SegmentUploadBufferLike = {
  count: number;
  getLineData(): Float32Array;
  getStyleData(): Float32Array;
  getControlData(): Float32Array;
  getJoinData(): Float32Array;
};

/**
 * Miter extension at a joint, in half-width units. Takes the two directions as
 * scalars rather than `{x, y}` pairs so the hot polyline path stays
 * allocation-free.
 */
export function computeSegmentJoinExtension(
  previousX: number,
  previousY: number,
  nextX: number,
  nextY: number,
): number {
  const bisectorX = previousX + nextX;
  const bisectorY = previousY + nextY;
  const bisectorLength = Math.hypot(bisectorX, bisectorY);
  if (bisectorLength <= 0.000001) {
    return 1;
  }

  const normalizedBisectorX = bisectorX / bisectorLength;
  const normalizedBisectorY = bisectorY / bisectorLength;
  const projection = normalizedBisectorX * nextX + normalizedBisectorY * nextY;
  return Math.min(2.5, Math.max(1, 1 / Math.max(0.35, projection)));
}

/** Grow a Float32Array to hold at least `requiredLength` values. */
export function ensureFloat32Capacity<T extends Float32Array<ArrayBufferLike>>(
  source: T,
  requiredLength: number,
): T {
  if (source.length >= requiredLength) {
    return source;
  }
  const nextLength = Math.max(requiredLength, Math.max(4, source.length * 2));
  const resized = new Float32Array(nextLength);
  resized.set(source);
  return resized as T;
}

export type PolylineScratch = {
  directionX: Float64Array;
  directionY: Float64Array;
  joinExtension: Float64Array;
};

/** Per-batcher scratch arrays for one polyline's directions and joins. */
export function createPolylineScratch(): PolylineScratch {
  return {
    directionX: new Float64Array(0),
    directionY: new Float64Array(0),
    joinExtension: new Float64Array(0),
  };
}

/** Grow the scratch arrays together; reuse them between calls. */
export function ensurePolylineScratchCapacity(
  scratch: PolylineScratch,
  length: number,
): PolylineScratch {
  if (scratch.directionX.length >= length) {
    return scratch;
  }
  const next = Math.max(length, 256);
  scratch.directionX = new Float64Array(next);
  scratch.directionY = new Float64Array(next);
  scratch.joinExtension = new Float64Array(next);
  return scratch;
}

export type CompactSegmentUploadBuffers = {
  lineData: Float32Array<ArrayBufferLike>;
  styleData: Float32Array<ArrayBufferLike>;
  controlData: Float32Array<ArrayBufferLike>;
  joinData: Float32Array<ArrayBufferLike>;
};

/** Reserve room for `count` segments in all four compact upload arrays. */
export function ensureCompactSegmentUploadCapacity(
  buffers: CompactSegmentUploadBuffers,
  count: number,
): void {
  buffers.lineData = ensureFloat32Capacity(buffers.lineData, count * 4);
  buffers.styleData = ensureFloat32Capacity(buffers.styleData, count * 4);
  buffers.controlData = ensureFloat32Capacity(buffers.controlData, count * 3);
  buffers.joinData = ensureFloat32Capacity(buffers.joinData, count * 4);
}

export function createSegmentQuadGeometry() {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new Float32BufferAttribute(
      [0, -1, 0, 1, -1, 0, 0, 1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0],
      3,
    ),
  );
  geometry.setAttribute(
    'segmentCoord',
    new Float32BufferAttribute([0, -1, 1, -1, 0, 1, 0, 1, 1, -1, 1, 1], 2),
  );
  return geometry;
}

export function ensureInstancedAttribute(
  geometry: InstancedBufferGeometry,
  name: string,
  itemSize: number,
  count: number,
) {
  const existing = geometry.getAttribute(name);
  const requiredLength = Math.max(1, count * itemSize);
  // Capacity policy, not exact-fit: instance counts track live audio, so an
  // exact length check reallocates the CPU array and the GPU buffer (and, on
  // WebGPU, rebuilds bind groups) nearly every frame. Keep any buffer that
  // fits and isn't wildly oversized; draw range is governed by
  // geometry.instanceCount, not the array length.
  if (
    existing instanceof InstancedBufferAttribute &&
    existing.itemSize === itemSize &&
    existing.array.length >= requiredLength &&
    existing.array.length <= requiredLength * 4 + 64 * itemSize
  ) {
    return existing;
  }
  // Round capacity up to 64-instance granularity so small count jitter never
  // crosses an allocation boundary.
  const capacityLength =
    Math.ceil(requiredLength / (64 * itemSize)) * 64 * itemSize;
  const attribute = new InstancedBufferAttribute(
    new Float32Array(capacityLength),
    itemSize,
  );
  attribute.setUsage(DynamicDrawUsage);
  geometry.setAttribute(name, attribute);
  // three.js (WebGLBindingStates) caches the instance cap from the first
  // instanced attribute it binds and never recomputes it, so a batch that
  // outgrew its first allocation kept drawing only that many instances: a
  // denser wave after a sparse one was cut off part-way. Clearing the cache
  // makes the next draw size it from the new buffer.
  delete (geometry as InstancedBufferGeometry & { _maxInstanceCount?: number })
    ._maxInstanceCount;
  return attribute;
}

/**
 * Uploads one CompactSegmentUploadBuffer's per-instance data into a mesh's
 * instanced geometry. Shared by the WebGL (renderer-segment-batching.ts) and
 * WebGPU (renderer-adapter-webgpu-batching.ts) segment batches so the four
 * attribute uploads cannot drift.
 */
export function syncSegmentMesh(
  mesh: Mesh,
  instances: SegmentUploadBufferLike,
) {
  const geometry = mesh.geometry as InstancedBufferGeometry;
  geometry.instanceCount = instances.count;
  mesh.visible = instances.count > 0;
  const line = ensureInstancedAttribute(
    geometry,
    'instanceLine',
    4,
    instances.count,
  );
  const colorAlpha = ensureInstancedAttribute(
    geometry,
    'instanceColorAlpha',
    4,
    instances.count,
  );
  const control = ensureInstancedAttribute(
    geometry,
    'instanceControl',
    3,
    instances.count,
  );
  const join = ensureInstancedAttribute(
    geometry,
    'instanceJoin',
    4,
    instances.count,
  );
  (line.array as Float32Array).set(instances.getLineData());
  (colorAlpha.array as Float32Array).set(instances.getStyleData());
  (control.array as Float32Array).set(instances.getControlData());
  (join.array as Float32Array).set(instances.getJoinData());
  line.needsUpdate = true;
  colorAlpha.needsUpdate = true;
  control.needsUpdate = true;
  join.needsUpdate = true;
}

/**
 * Computes one custom-wave vertex in renderer space. Single source of truth
 * for the JS fallback path; the native WebGPU path keeps the same formula in
 * WGSL (buildCustomWaveVertexWgslCode in webgpu-procedural-materials.ts).
 * Returns x/y zero-centered like the WGSL point.
 */
export function buildMilkdropCustomWavePoint(
  centerX: number,
  centerY: number,
  value1: number,
  value2: number,
) {
  return { x: centerX + value1 * 2, y: centerY + value2 * 2 };
}

export function setMaterialBlendMode(
  material: Material | Material[],
  blendMode: 'normal' | 'additive' | 'subtractive' | 'multiplicative',
) {
  const candidates = Array.isArray(material) ? material : [material];
  for (const mat of candidates) {
    switch (blendMode) {
      case 'additive':
        Object.assign(mat, ADDITIVE_BLEND);
        break;
      case 'subtractive':
        mat.blending = CustomBlending;
        mat.blendSrc = OneFactor;
        mat.blendDst = OneFactor;
        mat.blendEquation = ReverseSubtractEquation;
        break;
      case 'multiplicative':
        mat.blending = CustomBlending;
        mat.blendSrc = DstColorFactor;
        mat.blendDst = ZeroFactor;
        mat.blendEquation = AddEquation;
        break;
      default:
        mat.blending = NormalBlending;
        break;
    }
  }
}

export function applyBlendModeToGroup(
  group: Group,
  blendMode: 'subtractive' | 'multiplicative',
) {
  for (const child of group.children) {
    if ('material' in child) {
      setMaterialBlendMode(
        (child as { material: Material }).material,
        blendMode,
      );
    }
    if (
      'children' in child &&
      Array.isArray((child as Group).children) &&
      (child as Group).children.length > 0
    ) {
      applyBlendModeToGroup(child as Group, blendMode);
    }
  }
}

/**
 * Writes `data` into a dynamic float attribute, growing the underlying buffer
 * to a power-of-two item capacity but never shrinking it, and returns the
 * vertex count `data` occupies.
 *
 * The no-shrink rule is not a micro-optimisation — it is what keeps WebGPU
 * valid. Replacing the attribute changes `position.count`, which is what
 * `RenderObject.getDrawParameters()` derives the draw count from, but the
 * backend's uploaded GPUBuffer for that geometry is only refreshed on its own
 * schedule. For one frame the draw is issued with the new count against the
 * old, smaller buffer:
 *
 *   Vertex range (first: 0, count: 1555) requires a larger buffer (18660)
 *   than the bound buffer size (10932) of the vertex buffer at slot 0
 *
 * which invalidates the whole command buffer, so the frame is dropped too.
 * Keeping one monotonically-growing buffer per geometry plus capacity for the
 * next nearby sample tier makes the bound size an upper bound on every draw
 * range that follows without replacing the attribute for tiny increases. The
 * latter matters because WebGPU can still bind the prior GPUBuffer for the
 * first frame after a JavaScript-side attribute replacement.
 *
 * Preset transitions are where this bit: a blend renders the outgoing and
 * incoming preset into the same pooled geometries, so a wave whose sample
 * count differs between the two would reallocate on *every* frame of the
 * blend, alternating between the two lengths.
 */
export function ensureDynamicFloatAttribute(
  geometry: BufferGeometry,
  name: string,
  data: ArrayLike<number>,
  itemSize: number,
): number {
  const existing = geometry.getAttribute(name);
  if (
    existing instanceof Float32BufferAttribute &&
    existing.itemSize === itemSize &&
    existing.array.length >= data.length
  ) {
    (existing.array as Float32Array).set(data);
    existing.needsUpdate = true;
  } else {
    // Sample counts drift by small amounts as quality/detail scales change.
    // A power-of-two item capacity absorbs those nearby steps (for example
    // Ultra's 1,997 -> 2,047 wave vertices) while keeping overhead below 2x.
    const itemCount = Math.max(1, Math.ceil(data.length / itemSize));
    const capacityItems = 2 ** Math.ceil(Math.log2(itemCount));
    const array = new Float32Array(capacityItems * itemSize);
    array.set(data);
    const attribute = new Float32BufferAttribute(array, itemSize);
    attribute.setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
  }
  return Math.floor(data.length / itemSize);
}

export function ensureGeometryPositions(
  geometry: BufferGeometry,
  positions: ArrayLike<number>,
) {
  const vertexCount = ensureDynamicFloatAttribute(
    geometry,
    'position',
    positions,
    3,
  );
  // The buffer may now be larger than this frame's data, so the draw range —
  // not the attribute length — is what bounds the draw. On an indexed geometry
  // the draw range counts indices rather than vertices, so a vertex count
  // would be the wrong unit; no current caller indexes, and this keeps a
  // future one from silently drawing the wrong range.
  if (geometry.getIndex() === null) {
    geometry.setDrawRange(0, vertexCount);
  }

  if (geometry.userData.skipDynamicBounds === true) {
    setGeometryBoundingSphere(geometry, ZERO_VECTOR3, Math.SQRT2 * 2.4);
    return;
  }
  setGeometryBoundsFromPositions(geometry, positions);
}

export function clearGroup(group: Group) {
  trimCountCache.delete(group);
  for (let index = group.children.length - 1; index >= 0; index -= 1) {
    const child = group.children[index];
    disposeObject(child);
    group.remove(child);
  }
}

export function disposeObject(object: { children?: unknown[] }) {
  if (
    'children' in object &&
    Array.isArray(object.children) &&
    object.children.length
  ) {
    object.children.forEach((child) =>
      disposeObject(child as { children?: unknown[] }),
    );
  }
  if ('geometry' in object) {
    const geometry = (object as Line | Mesh | Points).geometry;
    if (!isSharedGeometry(geometry)) {
      disposeGeometry(geometry);
    }
  }
  if ('material' in object) {
    disposeMaterial((object as Line | Mesh | Points).material);
  }
}

const trimCountCache = new WeakMap<Group, number>();

export function trimGroupChildren(group: Group, keepCount: number) {
  const prevCount = trimCountCache.get(group);
  if (prevCount === keepCount) {
    return;
  }
  trimCountCache.set(group, keepCount);
  for (let index = group.children.length - 1; index >= keepCount; index -= 1) {
    const child = group.children[index];
    disposeObject(child as { children?: unknown[] });
    group.remove(child);
  }
}

export function withRenderOrder<T extends { renderOrder: number }>(
  object: T,
  renderOrder: number,
) {
  object.renderOrder = renderOrder;
  return object;
}

/**
 * MilkDrop's draw order. Its shapes go first so that the waves land on top of
 * them: a preset that covers the frame with a textured shape, to zoom or turn
 * the picture, draws its wave over that shape as the new light. Drawn the
 * other way round the shape wipes the wave out every frame, and the picture
 * never starts. Butterchurn and projectM keep the same order.
 */
export function getMilkdropLayerRenderOrder(
  target:
    | 'background'
    | 'mesh'
    | 'main-wave'
    | 'custom-wave'
    | 'particle-field'
    | 'shapes'
    | 'borders'
    | 'motion-vectors'
    | 'blend-main-wave'
    | 'blend-custom-wave'
    | 'blend-particle-field'
    | 'blend-shapes'
    | 'blend-borders'
    | 'blend-motion-vectors',
) {
  switch (target) {
    case 'background':
      return 0;
    case 'mesh':
      return 10;
    case 'motion-vectors':
      return 20;
    case 'shapes':
      return 30;
    case 'particle-field':
      return 45;
    case 'custom-wave':
      return 50;
    case 'main-wave':
      return 60;
    case 'borders':
      return 70;
    case 'blend-motion-vectors':
      return 80;
    case 'blend-shapes':
      return 90;
    case 'blend-particle-field':
      return 105;
    case 'blend-custom-wave':
      return 110;
    case 'blend-main-wave':
      return 120;
    case 'blend-borders':
      return 130;
  }
}

export function getMilkdropPassRenderOrder(
  target:
    | 'main-wave'
    | 'custom-wave'
    | 'particle-field'
    | 'shapes'
    | 'borders'
    | 'motion-vectors'
    | 'blend-main-wave'
    | 'blend-custom-wave'
    | 'blend-particle-field'
    | 'blend-shapes'
    | 'blend-borders'
    | 'blend-motion-vectors',
  additive = false,
) {
  return getMilkdropLayerRenderOrder(target) + (additive ? 1 : 0);
}
