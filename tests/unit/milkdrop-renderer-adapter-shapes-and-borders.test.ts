import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { Vector2 } from 'three';
import {
  Group,
  type Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  Texture,
} from 'three';
import { createMilkdropRendererAdapterCore } from '../../src/js/milkdrop/renderer-adapter.ts';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { ADDITIVE_BLEND } from '../../src/js/milkdrop/renderer-adapter-shared.ts';
import { createShapeBatchingLayer } from '../../src/js/milkdrop/renderer-adapter-webgpu-batching.ts';
import { createNativeWebGpuShapeBatchMaterialFactory } from '../../src/js/milkdrop/renderer-backends/webgpu-batching-materials.ts';
import type { MilkdropFeedbackManager } from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import {
  drawnInstances,
  flattenRenderTree,
  getFloat32AttributeArray,
  getGeometryInstanceCount,
  getRootChildByRenderOrder,
  isWebGPUSegmentBatchNode,
  makeSignals,
  type RenderTreeNode,
} from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

describe('milkdrop renderer adapter shapes, borders, and layer ordering', () => {
  test('batches textured custom shapes without sampling when shape texture is unavailable on WebGPU', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Textured Shape Fallback
shapecode_0_enabled=1
shapecode_0_textured=1
shapecode_0_tex_zoom=0.8
shapecode_0_tex_ang=0.35
      `.trim(),
      { id: 'textured-shape-fallback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as {
      children?: RenderTreeNode[];
    };
    const batchedShapes = flattenRenderTree(root).filter(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined,
    );
    const fillControls = batchedShapes
      .map((child) => getFloat32AttributeArray(child, 'instanceFillControl'))
      .filter(
        (value): value is Float32Array<ArrayBufferLike> => value !== undefined,
      );

    expect(batchedShapes.length).toBeGreaterThan(0);
    expect(fillControls.some((control) => control[1] === 0)).toBe(true);
  });

  test('batches textured custom shapes on WebGPU when a shape texture is available', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Textured Shape Batched
shapecode_0_enabled=1
shapecode_0_textured=1
shapecode_0_tex_zoom=0.8
shapecode_0_tex_ang=0.35
      `.trim(),
      { id: 'textured-shape-batched' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const feedbackTexture = new Texture({ width: 200, height: 100 });
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = (await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    })) as unknown as {
      attach: () => void;
      render: (payload: {
        frameState: typeof frameState;
        blendState: null;
      }) => void;
      feedback: { getShapeTexture: () => Texture | null } | null;
    };

    adapter.attach();
    adapter.feedback = {
      getShapeTexture() {
        return feedbackTexture;
      },
    };
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const shapeChildren = getRootChildByRenderOrder(root, 30) ?? {};
    const batchedFill = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined &&
        child.geometry?.getAttribute?.('instanceFillControl') !== undefined,
    ) as
      | {
          material?: ShaderMaterial & {
            uniforms?: {
              shapeTexture?: { value: Texture | null };
              textureAspectY?: { value: number };
            };
          };
        }
      | undefined;
    const meshFills = flattenRenderTree(shapeChildren).filter(
      (child) =>
        child.type === 'Mesh' && child.material instanceof MeshBasicMaterial,
    );

    expect(batchedFill?.material).toBeInstanceOf(ShaderMaterial);
    expect(batchedFill?.material?.uniforms?.shapeTexture?.value).toBe(
      feedbackTexture,
    );
    expect(batchedFill?.material?.uniforms?.textureAspectY?.value).toBeCloseTo(
      0.5,
      6,
    );
    expect(batchedFill?.material?.fragmentShader).toContain(
      'textureAspectY / max(vTextureZoom, 0.0001)',
    );
    // useGradient is 1 even with no r2/a2 declared: MilkDrop always
    // interpolates the fill toward the rim color, whose default alpha is 0.
    expect(
      getFloat32AttributeArray(batchedFill, 'instanceFillControl'),
    ).toEqual(Float32Array.from([1, 1, 0.8, 0.35]));
    expect(meshFills).toHaveLength(0);
  });

  test('samples the previous feedback frame when textured shapes have a shape texture available', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Textured Shape Shader
shapecode_0_enabled=1
shapecode_0_textured=1
shapecode_0_tex_zoom=0.75
shapecode_0_tex_ang=0.2
      `.trim(),
      { id: 'textured-shape-shader' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const feedbackTexture = new Texture();
    const feedback = {
      applyCompositeState() {},
      getShapeTexture() {
        return feedbackTexture;
      },
      render() {
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgl',
      preset,
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const shapesGroup = getRootChildByRenderOrder(root, 30);
    const shapeGroup = shapesGroup?.children?.[0] as
      | { children?: unknown[] }
      | undefined;
    const fill = shapeGroup?.children?.[0] as Mesh | undefined;
    const material = fill?.material as ShaderMaterial | undefined;

    expect(material).toBeInstanceOf(ShaderMaterial);
    expect(material?.uniforms.shapeTexture.value).toBe(feedbackTexture);
    expect(material?.uniforms.textured.value).toBe(1);
    expect(material?.uniforms.textureZoom.value).toBeCloseTo(0.75, 6);
    expect(material?.uniforms.textureAngle.value).toBeCloseTo(0.2, 6);
    expect(material?.fragmentShader).toContain('fract(sampleUv)');
  });

  test('reuses cached polygon geometries for same-sided shapes', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shared Shape Geometry
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_1_enabled=1
shapecode_1_sides=6
      `.trim(),
      { id: 'shared-shape-geometry' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    expect(frameState.shapes).toHaveLength(2);

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const batchedShapes = flattenRenderTree(root).filter(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined,
    );
    const fillMeshes = batchedShapes.filter(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined &&
        child.geometry?.getAttribute?.('instanceScales') === undefined,
    );
    const outlineMeshes = batchedShapes.filter(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined &&
        child.geometry?.getAttribute?.('instanceScales') !== undefined,
    );
    const populatedFillMeshes = fillMeshes.filter(
      (mesh) => (getGeometryInstanceCount(mesh) ?? 0) > 0,
    );
    const populatedOutlineMeshes = outlineMeshes.filter(
      (mesh) => (getGeometryInstanceCount(mesh) ?? 0) > 0,
    );

    expect(populatedFillMeshes.length).toBeGreaterThan(0);
    expect(populatedOutlineMeshes.length).toBeGreaterThan(0);
  });

  test('keeps a thick shape outline equally wide at different radii', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Stable Outline Thickness
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.2
shapecode_0_border_a=1
shapecode_0_thickoutline=1
shapecode_1_enabled=1
shapecode_1_sides=6
shapecode_1_rad=0.4
shapecode_1_border_a=1
shapecode_1_thickoutline=1
      `.trim(),
      { id: 'stable-outline-thickness' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const ringMeshes = flattenRenderTree(root).filter(
      (child) => child.geometry?.getAttribute?.('instanceScales') !== undefined,
    );
    const outlineScales = ringMeshes
      .map((mesh) => getFloat32AttributeArray(mesh, 'instanceScales'))
      .filter((scales): scales is Float32Array => scales !== null)
      .flatMap((scales) => {
        const values = Array.from(scales).map((value) => Number(value));
        const pairs: number[][] = [];
        for (let index = 0; index < values.length; index += 2) {
          const pair = values.slice(index, index + 2);
          if (pair.length === 2) {
            pairs.push(pair);
          }
        }
        return pairs;
      })
      .sort((left, right) => (left[0] ?? 0) - (right[0] ?? 0));

    expect(frameState.shapes).toHaveLength(2);
    expect(outlineScales).toHaveLength(2);
    const radii = [0.4, 0.2];
    const widths = outlineScales.map(
      ([outer = 0, inner = 0], index) =>
        (outer - inner) * (radii[index] as number) * Math.cos(Math.PI / 6),
    );
    expect(widths[0]).toBeCloseTo(0.005, 5);
    expect(widths[1]).toBeCloseTo(0.005, 5);
  });

  test('a shape that leaves its border alpha out has a faint outline', () => {
    const preset = compileMilkdropPresetSource('shapecode_0_enabled=1', {
      id: 'omitted-border-alpha',
    });
    const { shapes } = createMilkdropVM(preset).step(makeSignals());
    expect(shapes[0]?.borderColor.a).toBeCloseTo(0.1, 6);
  });

  // WebGL and native WebGPU share the ring's scales and differ only in the
  // material that reads them, so both are asked for the same width.
  for (const [backend, createLayer] of [
    ['WebGL', () => createShapeBatchingLayer()],
    [
      'WebGPU',
      () =>
        createShapeBatchingLayer(createNativeWebGpuShapeBatchMaterialFactory()),
    ],
  ] as const) {
    test(`draws an outline that is not thick, one pixel wide, on ${backend}`, () => {
      const root = new Group();
      const layer = createLayer();
      layer.attach(root);
      const shape = {
        key: 'shape_1',
        x: 0,
        y: 0,
        radius: 0.8,
        sides: 4,
        rotation: 0,
        textured: false,
        textureZoom: 1,
        textureAngle: 0,
        color: { r: 0, g: 0, b: 0, a: 0 },
        borderColor: { r: 1, g: 1, b: 1, a: 0.4 },
        additive: false,
      };
      const measure = (thickOutline: boolean, unitsPerPixel: number) => {
        layer.setUnitsPerPixel?.(unitsPerPixel);
        layer.renderShapeGroup?.(
          'shapes',
          root,
          [{ ...shape, thickOutline }],
          1,
        );
        const ring = flattenRenderTree(root as unknown as RenderTreeNode).find(
          (child) =>
            child.geometry?.getAttribute?.('instanceScales') !== undefined,
        );
        const [outer = 0, inner = 0] =
          getFloat32AttributeArray(ring as RenderTreeNode, 'instanceScales') ??
          [];
        // The scales move the corners; along a side the ring is narrower.
        return (outer - inner) * shape.radius * Math.cos(Math.PI / 4);
      };

      expect(measure(false, 0.01)).toBeCloseTo(0.01, 5);
      expect(measure(true, 0.01)).toBeCloseTo(0.02, 5);
      expect(measure(false, 0.001)).toBeCloseTo(0.0025, 5);
      layer.dispose();
    });
  }

  test('renders a single WebGPU thick-outline ring layer', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shape Accent Layering
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.3
shapecode_0_border_a=1
shapecode_0_thickoutline=1
      `.trim(),
      { id: 'shape-accent-layering' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const ringMeshes = flattenRenderTree(root).filter(
      (child) => child.geometry?.getAttribute?.('instanceScales') !== undefined,
    ) as Array<{
      geometry?: {
        getAttribute?: (name: string) => { array?: Float32Array } | undefined;
      };
      material?: ShaderMaterial & {
        uniforms?: { layerZ?: { value: number } };
      };
    }>;
    expect(ringMeshes).toHaveLength(1);
    expect(ringMeshes[0]?.material).toBeInstanceOf(ShaderMaterial);
    expect(ringMeshes[0]?.material?.uniforms?.layerZ?.value).toBeCloseTo(
      0.16,
      6,
    );
  });

  test('keeps WebGPU batched layer ordering stable when targets are created later', async () => {
    const initialPreset = compileMilkdropPresetSource(
      `
title=Shape First
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.24
      `.trim(),
      { id: 'shape-first' },
    );
    const layeredPreset = compileMilkdropPresetSource(
      `
title=Wave Shape Border Later
wave_mode=0
wave_usedots=0
wave_a=0.8
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.24
shapecode_0_additive=0
ob_size=0.03
      `.trim(),
      { id: 'wave-shape-border-later' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
    });

    adapter.attach();
    adapter.render({
      frameState: createMilkdropVM(initialPreset).step(makeSignals()),
      blendState: null,
    });
    adapter.render({
      frameState: createMilkdropVM(layeredPreset).step(makeSignals()),
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveBatch = flattenRenderTree(root).find(
      (child) => child.geometry?.getAttribute?.('instanceLine') !== undefined,
    );
    const shapeBatch = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceFillControl') !== undefined,
    );
    const borderBatch = flattenRenderTree(root).find(
      (child) => child.geometry?.getAttribute?.('instanceInsets') !== undefined,
    );

    expect(waveBatch?.renderOrder).toBe(60);
    expect(shapeBatch?.renderOrder).toBe(30);
    expect(borderBatch?.renderOrder).toBe(70);
    expect(shapeBatch?.renderOrder ?? Infinity).toBeLessThan(
      waveBatch?.renderOrder ?? -Infinity,
    );
    expect(waveBatch?.renderOrder ?? Infinity).toBeLessThan(
      borderBatch?.renderOrder ?? -Infinity,
    );
  });

  test('keeps fallback layer ordering explicit on the adapter root', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Fallback Layer Ordering
wave_mode=0
wave_usedots=0
wave_a=0.8
shapecode_0_enabled=1
shapecode_0_sides=6
ob_size=0.03
mv_a=0.4
mv_x=8
mv_y=6
      `.trim(),
      { id: 'fallback-layer-ordering' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgl',
      preset,
    });

    adapter.attach();
    adapter.render({
      frameState: createMilkdropVM(preset).step(makeSignals()),
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{
        renderOrder?: number;
      }>;
    };
    expect(
      root.children.map((child) => child.renderOrder).slice(0, 14),
    ).toEqual([0, 10, 20, 30, 45, 50, 60, 70, 80, 90, 105, 110, 120, 130]);
  });

  test('keeps additive custom waves above normal waves across render backends', async () => {
    const scenarios = [
      {
        backend: 'webgl' as const,
        id: 'fallback-additive-custom-waves',
        title: 'Fallback Additive Custom Waves',
        assert(root: RenderTreeNode) {
          const waveOrders = flattenRenderTree(root)
            .filter(
              (child) =>
                child.material instanceof ShaderMaterial &&
                (child.renderOrder === 50 || child.renderOrder === 51) &&
                (getGeometryInstanceCount(child) ?? 0) > 0,
            )
            .map((child) => child.renderOrder)
            .sort((left, right) => (left ?? 0) - (right ?? 0));

          expect(waveOrders).toEqual([50, 51]);
        },
      },
      {
        backend: 'webgpu' as const,
        id: 'webgpu-additive-custom-waves',
        title: 'WebGPU Additive Custom Waves',
        assert(root: RenderTreeNode) {
          const customWaveBatches = flattenRenderTree(root).filter(
            (child) =>
              isWebGPUSegmentBatchNode(child) &&
              child.material instanceof ShaderMaterial &&
              (child.renderOrder ?? 0) >= 50 &&
              (child.renderOrder ?? 0) < 60,
          ) as Array<{
            material: ShaderMaterial;
            renderOrder?: number;
          }>;
          const normalBatch = customWaveBatches.find(
            (child) => child.material.blending !== ADDITIVE_BLEND.blending,
          );
          const additiveBatch = customWaveBatches.find(
            (child) => child.material.blending === ADDITIVE_BLEND.blending,
          );

          expect(normalBatch?.renderOrder).toBe(50);
          expect(additiveBatch?.renderOrder).toBe(51);
          expect(additiveBatch?.renderOrder ?? Infinity).toBeGreaterThan(
            normalBatch?.renderOrder ?? -Infinity,
          );
        },
      },
    ] as const;

    for (const scenario of scenarios) {
      const preset = compileMilkdropPresetSource(
        `
title=${scenario.title}
wavecode_0_enabled=1
wavecode_0_samples=24
wavecode_0_usedots=0
wavecode_0_additive=1
wavecode_1_enabled=1
wavecode_1_samples=24
wavecode_1_usedots=0
wavecode_1_additive=0
        `.trim(),
        { id: scenario.id },
      );

      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
      const adapter =
        scenario.backend === 'webgpu'
          ? await createMilkdropRendererAdapter({
              scene,
              camera,
              backend: 'webgpu',
              preset,
            })
          : createMilkdropRendererAdapter({
              scene,
              camera,
              backend: 'webgl',
              preset,
            });

      adapter.attach();
      adapter.render({
        frameState: createMilkdropVM(preset).step(makeSignals()),
        blendState: null,
      });

      scenario.assert(scene.children[0] as RenderTreeNode);
    }
  });

  test('reuses wave and border objects across renders', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Stable Objects
ob_size=0.03
      `.trim(),
      { id: 'stable-objects' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
    });

    const firstFrame = createMilkdropVM(preset).step(makeSignals());
    const secondFrame = createMilkdropVM(preset).step(makeSignals());

    adapter.attach();
    adapter.render({
      frameState: firstFrame,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const firstWaveObject = flattenRenderTree(root).find(
      isWebGPUSegmentBatchNode,
    );
    const firstBorderObject = flattenRenderTree(root).find(
      (child) => child.geometry?.getAttribute?.('instanceInsets') !== undefined,
    );

    adapter.render({
      frameState: secondFrame,
      blendState: null,
    });

    const secondWaveObject = flattenRenderTree(root).find(
      isWebGPUSegmentBatchNode,
    );
    const secondBorderObject = flattenRenderTree(root).find(
      (child) => child.geometry?.getAttribute?.('instanceInsets') !== undefined,
    );

    expect(secondWaveObject).toBe(firstWaveObject);
    expect(secondBorderObject).toBe(firstBorderObject);
  });

  test('does not synthesize a styled border accent on initial WebGL render', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Styled Border Accent
ob_size=0.03
ob_a=0.8
ob_r=1
ob_g=0.9
ob_b=0.7
ob_border=1
      `.trim(),
      { id: 'styled-border-accent' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    // Border instances: insets.x is the layer depth — 0.285 for fills,
    // 0.3 for a styled accent ring.
    const borders = drawnInstances(
      scene.children[0] as RenderTreeNode,
      70,
      'instanceInsets',
      ['instanceInsets', 'instanceColorAlpha'],
    );

    // ob_border=1 asks for exactly one accent ring over the fill.
    expect(borders.map((border) => border.instanceInsets?.[0])).toEqual([
      expect.closeTo(0.285, 6),
      expect.closeTo(0.3, 6),
    ]);
    expect(borders[0]?.instanceColorAlpha?.[3]).toBeCloseTo(0.8, 6);
  });

  test('keeps zero-alpha border fills invisible on webgpu batches', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Invisible Outer Border
ob_size=0.2
ob_a=0
ib_size=0.1
ib_a=1
      `.trim(),
      { id: 'invisible-outer-border' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
    });

    adapter.attach();
    adapter.render({
      frameState: createMilkdropVM(preset).step(makeSignals()),
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const borderBatchNodes = flattenRenderTree(root).filter(
      (child) =>
        child.geometry?.getAttribute?.('instanceColorAlpha') !== undefined,
    );
    const borderAlphaArrays = borderBatchNodes
      .map((node) => getFloat32AttributeArray(node, 'instanceColorAlpha'))
      .filter((entry): entry is Float32Array => entry !== null);

    expect(borderAlphaArrays.length).toBeGreaterThan(0);
    expect(
      borderAlphaArrays.some((array) => Math.abs(array[3] ?? 1) < 0.0001),
    ).toBe(true);
  });

  test('reuses shape groups and wave position attributes across renders', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Stable Shapes
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_thickoutline=1
      `.trim(),
      { id: 'stable-shapes' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
    });

    const firstFrame = createMilkdropVM(preset).step(makeSignals());
    const secondFrame = createMilkdropVM(preset).step(makeSignals());

    adapter.attach();
    adapter.render({
      frameState: firstFrame,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const firstWaveMesh = flattenRenderTree(root).find(
      isWebGPUSegmentBatchNode,
    );
    const firstWaveAttribute =
      firstWaveMesh?.geometry?.getAttribute?.('instanceLine');
    const firstShapeMesh = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined,
    );

    adapter.render({
      frameState: secondFrame,
      blendState: null,
    });

    const secondWaveMesh = flattenRenderTree(root).find(
      isWebGPUSegmentBatchNode,
    );
    const secondWaveAttribute =
      secondWaveMesh?.geometry?.getAttribute?.('instanceLine');
    const secondShapeMesh = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined,
    );

    expect(secondShapeMesh).toBe(firstShapeMesh);
    expect(secondWaveAttribute).toBe(firstWaveAttribute);
  });

  test('keeps the main shape border synced when thick-outline is disabled across renders', async () => {
    const accentedPreset = compileMilkdropPresetSource(
      `
title=Accented Shape
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.18
shapecode_0_x=-0.12
shapecode_0_y=0.08
shapecode_0_border_a=0.9
shapecode_0_thickoutline=1
      `.trim(),
      { id: 'accented-shape' },
    );
    const plainPreset = compileMilkdropPresetSource(
      `
title=Plain Shape
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.31
shapecode_0_x=0.23
shapecode_0_y=-0.17
shapecode_0_rot=0.4
shapecode_0_border_a=0.25
shapecode_0_thickoutline=0
      `.trim(),
      { id: 'plain-shape' },
    );

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState: createMilkdropVM(accentedPreset).step(makeSignals()),
      blendState: null,
    });
    adapter.render({
      frameState: createMilkdropVM(plainPreset).step(makeSignals()),
      blendState: null,
    });

    // The plain shape's single outline ring must sit exactly on its fill:
    // same centre, radius and rotation (instanceTransform), at the plain
    // preset's border alpha, with nothing left over from the thick outline.
    const root = scene.children[0] as RenderTreeNode;
    const fills = drawnInstances(root, 30, 'instancePrimaryColorAlpha', [
      'instanceTransform',
    ]);
    const rings = drawnInstances(root, 30, 'instanceScales', [
      'instanceTransform',
      'instanceColorAlpha',
    ]);

    expect(fills).toHaveLength(1);
    expect(rings).toHaveLength(1);
    expect(rings[0]?.instanceColorAlpha?.[3]).toBeCloseTo(0.25, 6);
    for (let component = 0; component < 4; component += 1) {
      expect(rings[0]?.instanceTransform?.[component]).toBeCloseTo(
        fills[0]?.instanceTransform?.[component] ?? Number.NaN,
        6,
      );
    }
  });
});
