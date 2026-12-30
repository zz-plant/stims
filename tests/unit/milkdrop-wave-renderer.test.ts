import { describe, expect, mock, test } from 'bun:test';
import {
  Group,
  Line,
  type LineBasicMaterial,
  Points,
  type PointsMaterial,
} from 'three';
import type { MilkdropBackendBehavior } from '../../src/js/milkdrop/renderer-adapter';
import {
  getMilkdropLayerRenderOrder,
  setMaterialColor,
} from '../../src/js/milkdrop/renderer-adapter-shared';
import {
  createWaveObject,
  syncWaveObject,
} from '../../src/js/milkdrop/renderer-helpers/wave-renderer';
import type { MilkdropWaveVisual } from '../../src/js/milkdrop/types';

// Matches THICK_WAVE_BASE_OFFSET = 1/512 in wave-renderer.ts with formula:
// spread = THICK_WAVE_BASE_OFFSET * Math.max(1, thickness - 1)
function passOffset(thickness: number) {
  return (1 / 512) * Math.max(1, thickness - 1);
}

function makeWave(
  overrides: Partial<MilkdropWaveVisual> = {},
): MilkdropWaveVisual {
  return {
    positions: [0, 0, 0, 1, 1, 0],
    color: { r: 1, g: 0.6, b: 0.2, a: 0.8 },
    alpha: 0.8,
    thickness: 2,
    drawMode: 'line',
    additive: false,
    pointSize: 1,
    closed: false,
    ...overrides,
  };
}

function makeHelpers() {
  return {
    ensureGeometryPositions: mock(),
    getWaveLinePositions: mock((wave: MilkdropWaveVisual) => wave.positions),
    setMaterialColor: mock(
      (
        material: LineBasicMaterial | PointsMaterial,
        color: MilkdropWaveVisual['color'],
        alpha: number,
      ) => {
        material.color.setRGB(color.r, color.g, color.b);
        material.opacity = alpha;
      },
    ),
    disposeObject: mock(),
  };
}

function expectLayerPositions(group: Group, thickness: number) {
  const offset = passOffset(thickness);
  expect(group.children).toHaveLength(4);
  expect(group.children[0]?.position.x).toBeCloseTo(0, 6);
  expect(group.children[0]?.position.y).toBeCloseTo(0, 6);
  expect(group.children[1]?.position.x).toBeCloseTo(offset, 6);
  expect(group.children[1]?.position.y).toBeCloseTo(0, 6);
  expect(group.children[2]?.position.x).toBeCloseTo(offset, 6);
  expect(group.children[2]?.position.y).toBeCloseTo(offset, 6);
  expect(group.children[3]?.position.x).toBeCloseTo(0, 6);
  expect(group.children[3]?.position.y).toBeCloseTo(offset, 6);
}

describe('milkdrop wave renderer', () => {
  test('renders thick line waves as four offset passes with depth writes disabled', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({ thickness: 2 }),
      behavior,
      helpers,
    );

    expect(group).toBeInstanceOf(Group);
    expect(group).not.toBeNull();
    expectLayerPositions(group as Group, 2);

    const firstLayer = (group as Group).children[0] as Line;
    expect(firstLayer).toBeInstanceOf(Line);
    expect((firstLayer.material as LineBasicMaterial).depthWrite).toBe(false);
    expect(helpers.getWaveLinePositions).toHaveBeenCalledTimes(4);
  });

  test('renders dotted waves as four offset point passes', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({ drawMode: 'dots', thickness: 1 }),
      behavior,
      helpers,
    );

    expect(group).toBeInstanceOf(Group);
    expect(group).not.toBeNull();
    expectLayerPositions(group as Group, 1);

    const firstLayer = (group as Group).children[0] as Points;
    expect(firstLayer).toBeInstanceOf(Points);
    expect((firstLayer.material as PointsMaterial).depthWrite).toBe(false);
    expect((firstLayer.material as PointsMaterial).size).toBe(1);
  });

  // orb-planetary-alignment and the flexi-infused-with-the-spiral family store
  // a black wave and colour it point by point.
  test('draws per-point colors as they are, whatever the wave color is', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;
    const black = { r: 0, g: 0, b: 0, a: 1 };

    for (const drawMode of ['line', 'dots'] as const) {
      const wave = makeWave({
        drawMode,
        color: black,
        colors: [1, 0, 0, 1, 0, 1, 1, 1],
      });
      const group = createWaveObject(wave, behavior, helpers) as Group;
      const materialColor = () =>
        (
          (group.children[0] as Line | Points).material as LineBasicMaterial
        ).color.getHex();
      expect(materialColor()).toBe(0xffffff);

      syncWaveObject(group, wave, behavior, helpers, 1);
      expect(materialColor()).toBe(0xffffff);

      // Without per-point colors the wave goes back to its own.
      syncWaveObject(
        group,
        makeWave({ drawMode, color: black }),
        behavior,
        helpers,
        1,
      );
      expect(materialColor()).toBe(0x000000);
    }
  });

  test('enables vertex colors when custom waves provide per-point color buffers', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({
        thickness: 1,
        colors: [1, 0, 0, 1, 0, 1, 1, 1],
      }),
      behavior,
      helpers,
    ) as Group;

    const line = group.children[0] as Line;
    const material = line.material as LineBasicMaterial;
    expect(material.vertexColors).toBe(true);
    // RGBA, not RGB: three.js only enables per-vertex alpha on a
    // four-component colour attribute.
    expect(line.geometry.getAttribute('color').itemSize).toBe(4);
    expect(Array.from(line.geometry.getAttribute('color').array)).toEqual([
      1, 0, 0, 1, 0, 1, 1, 1,
    ]);

    syncWaveObject(
      group,
      makeWave({ thickness: 1, colors: undefined }),
      behavior,
      helpers,
      1,
    );

    // Toggling color-attribute presence recreates the layer object rather
    // than mutating the live geometry in place (see wave-renderer.ts) — a
    // WebGPU pipeline already built for the old vertex-buffer layout would
    // otherwise go stale. The old object is replaced, not reused.
    const nextLine = group.children[0] as Line;
    expect(nextLine).not.toBe(line);
    const nextMaterial = nextLine.material as LineBasicMaterial;
    expect(nextMaterial.vertexColors).toBe(false);
    expect(nextLine.geometry.getAttribute('color')).toBeUndefined();
  });

  test('enables vertex colors on dotted custom waves with per-point color buffers', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({
        drawMode: 'dots',
        thickness: 1,
        colors: [1, 0, 0, 1, 0, 0, 1, 1],
      }),
      behavior,
      helpers,
    ) as Group;

    const points = group.children[0] as Points;
    expect((points.material as PointsMaterial).vertexColors).toBe(true);
    expect(Array.from(points.geometry.getAttribute('color').array)).toEqual([
      1, 0, 0, 1, 0, 0, 1, 1,
    ]);
  });

  // MilkDrop seeds a custom wave's per-point block with the wavecode's own
  // alpha and reads it back, so a block that writes `a` sets the vertex alpha
  // outright. Applying the wave-level alpha on top would dim it twice, and
  // leaving the material opaque would discard it altogether.
  test('hands per-point-alpha waves the multiplier only, and keeps them transparent', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({
        thickness: 1,
        alpha: 0.8,
        perPointAlpha: true,
        colors: [1, 1, 1, 0.25, 1, 1, 1, 0.5],
      }),
      behavior,
      helpers,
      1,
    ) as Group;

    const material = (group.children[0] as Line).material as LineBasicMaterial;
    expect(material.opacity).toBe(1);
    expect(material.transparent).toBe(true);
  });

  // three draws every opaque object before the first transparent one, whatever
  // their renderOrder. Shapes are always transparent, so a full-strength wave
  // has to be too, or a full-screen shape paints over it.
  test('keeps a full-strength wave in the list that is drawn over the shapes', () => {
    const wave = createWaveObject(
      makeWave({ alpha: 1, additive: false }),
      { useLineLoopPrimitives: true } as MilkdropBackendBehavior,
      { ...makeHelpers(), setMaterialColor },
      1,
    ) as Group;

    expect(wave.children.length).toBeGreaterThan(0);
    for (const child of wave.children) {
      const material = (child as Line).material as LineBasicMaterial;
      expect(material.opacity).toBe(1);
      expect(material.transparent).toBe(true);
    }
    expect(getMilkdropLayerRenderOrder('main-wave')).toBeGreaterThan(
      getMilkdropLayerRenderOrder('shapes'),
    );
  });

  test('still folds the wave alpha in when no per-point alpha was written', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;

    const group = createWaveObject(
      makeWave({
        thickness: 1,
        alpha: 0.8,
        perPointAlpha: false,
        colors: [1, 0, 0, 1, 0, 1, 0, 1],
      }),
      behavior,
      helpers,
      0.5,
    ) as Group;

    const material = (group.children[0] as Line).material as LineBasicMaterial;
    expect(material.opacity).toBeCloseTo(0.4, 6);
  });

  test('keeps existing thick wave groups stable across sync updates', () => {
    const helpers = makeHelpers();
    const behavior = {
      useLineLoopPrimitives: true,
    } as MilkdropBackendBehavior;
    const existing = createWaveObject(
      makeWave({ thickness: 2 }),
      behavior,
      helpers,
    );

    const synced = syncWaveObject(
      existing ?? undefined,
      makeWave({ thickness: 4, alpha: 0.5 }),
      behavior,
      helpers,
      1,
    );

    expect(synced).toBe(existing);
    expectLayerPositions(synced as Group, 4);
    expect(
      (((synced as Group).children[0] as Line).material as LineBasicMaterial)
        .opacity,
    ).toBeCloseTo(0.5, 6);
  });
});
