/**
 * Custom Waveform Mesh Renderer — renders custom waveform point arrays, connected lines, closed loops,
 * and thick ribbon strokes driven by per-point EEL2 equations and audio waveform buffers.
 */

import type { Group, Line, LineLoop, Points } from 'three';
import {
  AdditiveBlending,
  BufferGeometry,
  LineBasicMaterial,
  NormalBlending,
  PointsMaterial,
  Group as ThreeGroup,
  Line as ThreeLine,
  LineLoop as ThreeLineLoop,
  Points as ThreePoints,
} from 'three';
import type {
  MilkdropBackendBehavior,
  MilkdropRendererBatcher,
} from '../renderer-adapter';
import { ensureDynamicFloatAttribute } from '../renderer-adapter-shared';
import type { MilkdropColor, MilkdropWaveVisual } from '../types';
import { getMilkdropThickWaveSpread } from './primitive-rasterization-metrics';

type WaveLayerObject = Line | LineLoop | Points;

function syncWaveVertexColors(
  geometry: BufferGeometry,
  material: LineBasicMaterial | PointsMaterial,
  colors: ArrayLike<number> | undefined,
) {
  if (!colors || colors.length === 0) {
    geometry.deleteAttribute('color');
    material.vertexColors = false;
    return;
  }

  // Grow-only, for the same reason as the position buffer: a reallocated
  // vertex buffer can be a frame behind the draw range that references it, and
  // a colour buffer smaller than the draw range fails validation on slot 1
  // exactly as an undersized position buffer does on slot 0.
  //
  // itemSize 4, not 3: three.js only enables per-vertex alpha (USE_COLOR_ALPHA
  // on WebGL, the vec4 vertexColor() node on WebGPU) when the colour attribute
  // carries four components.
  ensureDynamicFloatAttribute(geometry, 'color', colors, 4);
  material.vertexColors = true;
  // three.js multiplies the vertex colour by the material's. The points
  // already carry their full colour, so the material has to be white: left at
  // the wave's own colour, a wave stored as black and coloured point by point
  // drew nothing.
  material.color.setRGB(1, 1, 1);
}

/**
 * The opacity to hand the material. A per-point alpha is already seeded from
 * the wave's own alpha, so applying `wave.alpha` on top of it would dim the
 * wave twice — the multiplier is all that is left to apply.
 */
function getWaveMaterialOpacity(
  wave: MilkdropWaveVisual,
  alphaMultiplier: number,
) {
  return wave.perPointAlpha ? alphaMultiplier : wave.alpha * alphaMultiplier;
}

/**
 * `setMaterialColor` only turns on transparency when opacity < 1, which a
 * per-point-alpha wave at full multiplier is not — and an opaque material
 * discards the vertex alpha entirely.
 */
function applyWaveMaterialAlpha(
  material: LineBasicMaterial | PointsMaterial,
  wave: MilkdropWaveVisual,
) {
  if (wave.perPointAlpha) {
    material.transparent = true;
  }
}

function getWaveLayerCount(wave: MilkdropWaveVisual) {
  return wave.drawMode === 'dots' || wave.thickness > 1 ? 4 : 1;
}

const STATIC_SINGLE_WAVE_OFFSET = [{ x: 0, y: 0 }];
const REUSABLE_THICK_WAVE_OFFSETS = [
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
];

function getWaveLayerOffsets(layerCount: number, thickness: number) {
  if (layerCount < 4) {
    return STATIC_SINGLE_WAVE_OFFSET;
  }
  // Use thickness to determine offset: thicker = wider multi-pass spread.
  // At thickness=2, offset ~2px at 1080p. At thickness=5, offset ~6px.
  const spread = getMilkdropThickWaveSpread(thickness);
  REUSABLE_THICK_WAVE_OFFSETS[0].x = 0;
  REUSABLE_THICK_WAVE_OFFSETS[0].y = 0;
  REUSABLE_THICK_WAVE_OFFSETS[1].x = spread;
  REUSABLE_THICK_WAVE_OFFSETS[1].y = 0;
  REUSABLE_THICK_WAVE_OFFSETS[2].x = spread;
  REUSABLE_THICK_WAVE_OFFSETS[2].y = spread;
  REUSABLE_THICK_WAVE_OFFSETS[3].x = 0;
  REUSABLE_THICK_WAVE_OFFSETS[3].y = spread;
  return REUSABLE_THICK_WAVE_OFFSETS;
}

function createWaveLayerObject(
  wave: MilkdropWaveVisual,
  behavior: MilkdropBackendBehavior,
  helpers: {
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    getWaveLinePositions: (
      wave: MilkdropWaveVisual,
      behavior: MilkdropBackendBehavior,
    ) => ArrayLike<number>;
    setMaterialColor: (
      material: LineBasicMaterial | PointsMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
  alphaMultiplier: number,
  offsetX: number,
  offsetY: number,
) {
  const positions = helpers.getWaveLinePositions(wave, behavior);
  const opacity = getWaveMaterialOpacity(wave, alphaMultiplier);
  if (wave.drawMode === 'dots') {
    const object = new ThreePoints(
      new BufferGeometry(),
      new PointsMaterial({
        size: wave.pointSize,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
        opacity,
        ...(wave.additive ? { blending: AdditiveBlending } : {}),
      }),
    );
    object.geometry.userData.skipDynamicBounds = true;
    helpers.ensureGeometryPositions(object.geometry, positions);
    helpers.setMaterialColor(object.material, wave.color, opacity);
    syncWaveVertexColors(object.geometry, object.material, wave.colors);
    applyWaveMaterialAlpha(object.material, wave);
    object.position.set(offsetX, offsetY, 0.24);
    return object;
  }

  const ObjectType =
    wave.closed && behavior.useLineLoopPrimitives ? ThreeLineLoop : ThreeLine;
  const object = new ObjectType(
    new BufferGeometry(),
    new LineBasicMaterial({
      linewidth: 1,
      transparent: true,
      depthWrite: false,
      opacity,
      ...(wave.additive ? { blending: AdditiveBlending } : {}),
    }),
  );
  object.geometry.userData.skipDynamicBounds = true;
  helpers.ensureGeometryPositions(object.geometry, positions);
  helpers.setMaterialColor(object.material, wave.color, opacity);
  syncWaveVertexColors(object.geometry, object.material, wave.colors);
  applyWaveMaterialAlpha(object.material, wave);
  object.position.set(offsetX, offsetY, 0.24);
  return object;
}

function syncWaveLayerObject(
  existing: WaveLayerObject | undefined,
  wave: MilkdropWaveVisual,
  behavior: MilkdropBackendBehavior,
  helpers: {
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    getWaveLinePositions: (
      wave: MilkdropWaveVisual,
      behavior: MilkdropBackendBehavior,
    ) => ArrayLike<number>;
    setMaterialColor: (
      material: LineBasicMaterial | PointsMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
  alphaMultiplier: number,
  offsetX: number,
  offsetY: number,
) {
  const needsPoints = wave.drawMode === 'dots';
  const expectsLoop =
    wave.closed && !needsPoints && behavior.useLineLoopPrimitives;
  const wantsColors = !!(wave.colors && wave.colors.length > 0);
  const hasColors = !!existing?.geometry.getAttribute('color');
  const matches =
    !!existing &&
    ((needsPoints && existing instanceof ThreePoints) ||
      (expectsLoop && existing instanceof ThreeLineLoop) ||
      (!needsPoints && !expectsLoop && existing instanceof ThreeLine)) &&
    // Adding/removing the vertex-color attribute on a geometry that a WebGPU
    // pipeline was already built for leaves the pipeline's vertex buffer
    // layout stale (it still expects the old buffer count) — surfaces as a
    // "vertex buffer slot N was not set" device error and, once the geometry
    // is stuck in that state, every subsequent frame fails the same way.
    // Recreating the object instead of mutating attributes in place avoids
    // reusing a geometry whose attribute layout no longer matches the
    // pipeline that was compiled for it.
    wantsColors === hasColors;

  if (!matches) {
    return createWaveLayerObject(
      wave,
      behavior,
      helpers,
      alphaMultiplier,
      offsetX,
      offsetY,
    );
  }

  helpers.ensureGeometryPositions(
    existing.geometry,
    helpers.getWaveLinePositions(wave, behavior),
  );
  const opacity = getWaveMaterialOpacity(wave, alphaMultiplier);
  if (existing instanceof ThreePoints) {
    const material = existing.material as PointsMaterial;
    material.size = wave.pointSize;
    material.sizeAttenuation = false;
    material.blending = wave.additive ? AdditiveBlending : NormalBlending;
    helpers.setMaterialColor(material, wave.color, opacity);
    syncWaveVertexColors(existing.geometry, material, wave.colors);
    applyWaveMaterialAlpha(material, wave);
  } else {
    const material = existing.material as LineBasicMaterial;
    material.linewidth = 1;
    material.blending = wave.additive ? AdditiveBlending : NormalBlending;
    helpers.setMaterialColor(material, wave.color, opacity);
    syncWaveVertexColors(existing.geometry, material, wave.colors);
    applyWaveMaterialAlpha(material, wave);
  }
  existing.position.set(offsetX, offsetY, 0.24);
  return existing;
}

export function createWaveObject(
  wave: MilkdropWaveVisual | null,
  behavior: MilkdropBackendBehavior,
  helpers: {
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    getWaveLinePositions: (
      wave: MilkdropWaveVisual,
      behavior: MilkdropBackendBehavior,
    ) => ArrayLike<number>;
    setMaterialColor: (
      material: LineBasicMaterial | PointsMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
  alphaMultiplier = 1,
) {
  if (!wave || wave.positions.length === 0) {
    return null;
  }
  const layerCount = getWaveLayerCount(wave);
  const group = new ThreeGroup();
  for (const { x, y } of getWaveLayerOffsets(layerCount, wave.thickness)) {
    group.add(
      createWaveLayerObject(wave, behavior, helpers, alphaMultiplier, x, y),
    );
  }
  return group;
}

export function updateWaveObject(
  object: Group,
  wave: MilkdropWaveVisual,
  behavior: MilkdropBackendBehavior,
  helpers: {
    disposeObject: (object: { children?: unknown[] }) => void;
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    getWaveLinePositions: (
      wave: MilkdropWaveVisual,
      behavior: MilkdropBackendBehavior,
    ) => ArrayLike<number>;
    setMaterialColor: (
      material: LineBasicMaterial | PointsMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
  alphaMultiplier: number,
) {
  const layerCount = getWaveLayerCount(wave);
  const offsets = getWaveLayerOffsets(layerCount, wave.thickness);

  for (let index = 0; index < offsets.length; index += 1) {
    const { x, y } = offsets[index] as { x: number; y: number };
    const existing = object.children[index] as WaveLayerObject | undefined;
    const synced = syncWaveLayerObject(
      existing,
      wave,
      behavior,
      helpers,
      alphaMultiplier,
      x,
      y,
    );
    if (!existing) {
      object.add(synced);
    } else if (synced !== existing) {
      object.remove(existing);
      helpers.disposeObject(existing);
      object.add(synced);
      // `add` puts it last; the loop finds the layers by index, so it has to
      // take the place of the one it replaces.
      object.children.splice(
        index,
        0,
        object.children.pop() as WaveLayerObject,
      );
    }
  }
  for (
    let index = object.children.length - 1;
    index >= offsets.length;
    index -= 1
  ) {
    const child = object.children[index];
    object.remove(child);
    helpers.disposeObject(child as { children?: unknown[] });
  }
}

export function syncWaveObject(
  existing: Group | undefined,
  wave: MilkdropWaveVisual,
  behavior: MilkdropBackendBehavior,
  helpers: {
    disposeObject: (object: { children?: unknown[] }) => void;
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    getWaveLinePositions: (
      wave: MilkdropWaveVisual,
      behavior: MilkdropBackendBehavior,
    ) => ArrayLike<number>;
    setMaterialColor: (
      material: LineBasicMaterial | PointsMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
  alphaMultiplier: number,
) {
  if (wave.positions.length === 0) {
    if (existing) {
      helpers.disposeObject(existing);
    }
    return null;
  }

  if (!(existing instanceof ThreeGroup)) {
    if (existing) {
      helpers.disposeObject(existing);
    }
    return createWaveObject(wave, behavior, helpers, alphaMultiplier);
  }

  updateWaveObject(existing, wave, behavior, helpers, alphaMultiplier);
  return existing;
}

export function createLineObject(
  positions: ArrayLike<number>,
  color: MilkdropColor,
  alpha: number,
  additive: boolean,
  helpers: {
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    markAlwaysOnscreen: <T extends ThreeLine>(object: T) => T;
    setMaterialColor: (
      material: LineBasicMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
) {
  const object = helpers.markAlwaysOnscreen(
    new ThreeLine(
      new BufferGeometry(),
      new LineBasicMaterial({
        transparent: true,
        depthWrite: false,
        opacity: alpha,
        ...(additive ? { blending: AdditiveBlending } : {}),
      }),
    ),
  );
  object.geometry.userData.skipDynamicBounds = true;
  helpers.ensureGeometryPositions(object.geometry, positions);
  helpers.setMaterialColor(object.material, color, alpha);
  object.position.z = 0.24;
  return object;
}

export function syncLineObject(
  existing: Line | undefined,
  line: {
    positions: ArrayLike<number>;
    color: MilkdropColor;
    alpha: number;
    additive: boolean;
  },
  alphaMultiplier: number,
  helpers: {
    disposeObject: (object: { children?: unknown[] }) => void;
    ensureGeometryPositions: (
      geometry: BufferGeometry,
      positions: ArrayLike<number>,
    ) => void;
    markAlwaysOnscreen: <T extends ThreeLine>(object: T) => T;
    setMaterialColor: (
      material: LineBasicMaterial,
      color: MilkdropColor,
      alpha: number,
    ) => void;
  },
) {
  if (line.positions.length === 0) {
    if (existing) {
      helpers.disposeObject(existing);
    }
    return null;
  }

  if (!(existing instanceof ThreeLine) || existing instanceof ThreeLineLoop) {
    if (existing) {
      helpers.disposeObject(existing);
    }
    return createLineObject(
      line.positions,
      line.color,
      line.alpha * alphaMultiplier,
      line.additive,
      helpers,
    );
  }

  helpers.ensureGeometryPositions(existing.geometry, line.positions);
  const material = existing.material as LineBasicMaterial;
  material.blending = line.additive ? AdditiveBlending : NormalBlending;
  helpers.setMaterialColor(material, line.color, line.alpha * alphaMultiplier);
  existing.position.z = 0.24;
  return existing;
}

export function renderWaveGroup({
  target,
  group,
  waves,
  alphaMultiplier = 1,
  batcher,
  clearGroup,
  trimGroupChildren,
  syncWaveObject,
}: {
  target: 'main-wave' | 'custom-wave' | 'blend-main-wave' | 'blend-custom-wave';
  group: Group;
  waves: MilkdropWaveVisual[];
  alphaMultiplier?: number;
  batcher: MilkdropRendererBatcher | null;
  clearGroup: (group: Group) => void;
  trimGroupChildren: (group: Group, keepCount: number) => void;
  syncWaveObject: (
    existing: Group | undefined,
    wave: MilkdropWaveVisual,
    alphaMultiplier: number,
  ) => Group | null;
}) {
  if (batcher?.renderWaveGroup?.(target, group, waves, alphaMultiplier)) {
    clearGroup(group);
    return;
  }
  for (let index = 0; index < waves.length; index += 1) {
    const wave = waves[index] as MilkdropWaveVisual;
    const existing = group.children[index] as Group | undefined;
    const synced = syncWaveObject(existing, wave, alphaMultiplier);
    if (!synced) {
      if (existing) {
        group.remove(existing);
      }
      continue;
    }
    if (!existing) {
      group.add(synced);
    } else if (synced !== existing) {
      group.remove(existing);
      group.add(synced);
    }
  }
  trimGroupChildren(group, waves.length);
}

export function renderLineVisualGroup({
  target,
  group,
  lines,
  alphaMultiplier = 1,
  batcher,
  clearGroup,
  trimGroupChildren,
  syncLineObject,
}: {
  target: 'motion-vectors' | 'blend-motion-vectors';
  group: Group;
  lines: Array<{
    positions: ArrayLike<number>;
    color: MilkdropColor;
    alpha: number;
    additive?: boolean;
  }>;
  alphaMultiplier?: number;
  batcher: MilkdropRendererBatcher | null;
  clearGroup: (group: Group) => void;
  trimGroupChildren: (group: Group, keepCount: number) => void;
  syncLineObject: (
    existing: Line | undefined,
    line: {
      positions: ArrayLike<number>;
      color: MilkdropColor;
      alpha: number;
      additive: boolean;
    },
    alphaMultiplier: number,
  ) => Line | null;
}) {
  if (batcher?.renderLineVisualGroup?.(target, group, lines, alphaMultiplier)) {
    clearGroup(group);
    return;
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) {
      continue;
    }
    const existing = group.children[index] as Line | undefined;
    const synced = syncLineObject(
      existing,
      {
        positions: line.positions,
        color: line.color,
        alpha: line.alpha,
        additive: line.additive ?? false,
      },
      alphaMultiplier,
    );
    if (!synced) {
      if (existing) {
        group.remove(existing);
      }
      continue;
    }
    if (!existing) {
      group.add(synced);
    } else if (synced !== existing) {
      group.remove(existing);
      group.add(synced);
    }
  }
  trimGroupChildren(group, lines.length);
}
