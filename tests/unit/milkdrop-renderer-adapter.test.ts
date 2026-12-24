import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { Vector2 } from 'three';
import {
  Group,
  MeshBasicMaterial,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  Texture,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import { createMilkdropRendererAdapterCore } from '../../src/js/milkdrop/renderer-adapter.ts';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { createMilkdropWebGLBatcher } from '../../src/js/milkdrop/renderer-adapter-webgl.ts';
import { createMilkdropSegmentBatchingLayer } from '../../src/js/milkdrop/renderer-segment-batching.ts';
import type { MilkdropFeedbackManager } from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import {
  drawnInstances,
  flattenRenderTree,
  getGeometryInstanceCount,
  makeSignals,
  type RenderTreeNode,
} from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';
import { replaceProperty } from '../test-helpers.ts';

test('can route legacy custom waves through the canonical line path', () => {
  const batcher = createMilkdropSegmentBatchingLayer({
    fallbackCustomWaves: true,
  });
  const group = new Group();
  const rendered = batcher.renderWaveGroup?.(
    'custom-wave',
    group,
    [
      {
        positions: [-0.5, 0, 0, 0.5, 0, 0],
        color: { r: 0, g: 1, b: 1, a: 1 },
        alpha: 1,
        additive: true,
        closed: false,
        drawMode: 'line',
        pointSize: 1,
        thickness: 1,
      },
    ],
    1,
  );

  expect(rendered).toBe(false);
  batcher.dispose();
});

test('the WebGL batcher draws each layer alone for a crossfade deck', () => {
  const preset = compileMilkdropPresetSource(
    `
title=Batched Layers
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_num_inst=40
shapecode_0_a=0.8
    `.trim(),
    { id: 'batched-layers' },
  );
  const { shapes } = createMilkdropVM(preset).step(makeSignals());
  const wave = {
    positions: [-0.5, 0, 0, 0.5, 0, 0],
    color: { r: 0, g: 1, b: 1, a: 1 },
    alpha: 1,
    additive: false,
    closed: false,
    drawMode: 'line' as const,
    pointSize: 1,
    thickness: 1,
  };
  const batcher = createMilkdropWebGLBatcher();
  const root = new Group();
  batcher.attach(root);
  const scratch = new Group();
  const syncBoth = () => {
    batcher.renderWaveGroup?.('custom-wave', scratch, [wave], 1);
    batcher.renderWaveGroup?.('blend-custom-wave', scratch, [wave], 1);
    batcher.renderShapeGroup?.('shapes', scratch, shapes, 1);
    batcher.renderShapeGroup?.('blend-shapes', scratch, shapes, 1);
  };
  // Render orders of the batch meshes that would actually draw.
  const drawnLayers = () => {
    const orders = new Set<number>();
    const visit = (node: RenderTreeNode) => {
      if (node.visible === false) return;
      if ((getGeometryInstanceCount(node) ?? 0) > 0) {
        orders.add(node.renderOrder ?? -1);
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(root as unknown as RenderTreeNode);
    return [...orders].sort((left, right) => left - right);
  };

  syncBoth();
  // 40 shape instances draw from batch meshes, not 40 objects per layer.
  expect(
    flattenRenderTree(root as unknown as RenderTreeNode).length,
  ).toBeLessThan(30);
  expect(drawnLayers()).toEqual([30, 50, 90, 110]);

  const showMain = batcher.hideLayer?.('main');
  expect(drawnLayers()).toEqual([90, 110]);
  showMain?.();
  const showBlend = batcher.hideLayer?.('blend');
  expect(drawnLayers()).toEqual([30, 50]);
  showBlend?.();
  expect(drawnLayers()).toEqual([30, 50, 90, 110]);

  // A finished blend hides the outgoing layer until it is synced again.
  batcher.hideBlendTargets?.();
  expect(drawnLayers()).toEqual([30, 50]);
  syncBoth();
  expect(drawnLayers()).toEqual([30, 50, 90, 110]);
  batcher.dispose();
});

test('updates one safely exposed audio texture on both live renderer paths', async () => {
  const preset = compileMilkdropPresetSource('title=Audio Texture', {
    id: 'audio-texture',
  });

  for (const backend of ['webgl', 'webgpu'] as const) {
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter =
      backend === 'webgpu'
        ? await createMilkdropRendererAdapter({
            scene,
            camera,
            backend,
            preset,
          })
        : createMilkdropRendererAdapter({
            scene,
            camera,
            backend,
            preset,
          });
    expect(adapter.getAudioTexture?.()).toBeNull();

    const signals = makeSignals({
      frequencyData: new Uint8Array([12, 34, 56, 78]),
      waveformData: new Uint8Array([128, 140, 116, 128]),
    });
    adapter.render({
      frameState: createMilkdropVM(preset).step(signals),
      blendState: null,
    });

    const texture = adapter.getAudioTexture?.();
    expect(texture).toBeInstanceOf(Texture);
    const textureImage = texture?.image as { data?: Uint8Array } | undefined;
    expect(textureImage?.data?.[0]).toBe(12);
    const initialData = textureImage?.data;

    signals.frequencyData = new Uint8Array([90, 80, 70, 60]);
    adapter.render({
      frameState: createMilkdropVM(preset).step(signals),
      blendState: null,
    });
    expect(adapter.getAudioTexture?.()).toBe(texture);
    expect((texture?.image as { data?: Uint8Array } | undefined)?.data).toBe(
      initialData,
    );
    expect(
      (texture?.image as { data?: Uint8Array } | undefined)?.data?.[0],
    ).toBe(90);
    adapter.dispose();
  }
});

describe('milkdrop renderer adapter', () => {
  test('uses WebGPU-safe shape fills and thick outlines', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shape Fidelity
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_a=0.7
shapecode_0_r=1
shapecode_0_g=0.2
shapecode_0_b=0.1
shapecode_0_a2=0.3
shapecode_0_r2=0.1
shapecode_0_g2=0.2
shapecode_0_b2=1
shapecode_0_border_a=0.9
shapecode_0_thickoutline=1
      `.trim(),
      { id: 'shape-fidelity' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    expect(frameState.shapes).toHaveLength(1);
    expect(frameState.shapes[0]?.secondaryColor).not.toBeNull();
    expect(frameState.shapes[0]?.thickOutline).toBe(true);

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
    const fillMesh = batchedShapes.find(
      (child) =>
        child.geometry?.getAttribute?.('instancePrimaryColorAlpha') !==
        undefined,
    );
    const fillControl = fillMesh?.geometry?.getAttribute?.(
      'instanceFillControl',
    ) as { array: Float32Array } | undefined;
    const fillPrimary = fillMesh?.geometry?.getAttribute?.(
      'instancePrimaryColorAlpha',
    ) as { array: Float32Array } | undefined;
    const fillSecondary = fillMesh?.geometry?.getAttribute?.(
      'instanceSecondaryColorAlpha',
    ) as { array: Float32Array } | undefined;

    expect(batchedShapes).toHaveLength(2);
    batchedShapes.forEach((mesh) => {
      expect(mesh.material).toBeInstanceOf(ShaderMaterial);
      expect(getGeometryInstanceCount(mesh) ?? 0).toBeGreaterThan(0);
    });
    expect(fillMesh).toBeDefined();
    expect(fillControl?.array[0]).toBe(1);
    // Instanced attribute buffers are capacity-allocated (rounded up to
    // 64-instance granularity), so only the written prefix is meaningful.
    expect(fillPrimary?.array.slice(0, 4)).toEqual(
      new Float32Array([1, 0.2, 0.1, 0.7]),
    );
    expect(fillSecondary?.array.slice(0, 4)).toEqual(
      new Float32Array([0.1, 0.2, 1, 0.3]),
    );
  });

  test('a live crossfade renders each preset on its own deck', () => {
    const shapePreset = (id: string, decay: number, x: number) =>
      compileMilkdropPresetSource(
        `
title=${id}
decay=${decay}
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_x=${x}
shapecode_0_a=0.9
        `.trim(),
        { id },
      );
    const outgoing = shapePreset('live-outgoing', 0.5, 0.25);
    const incoming = shapePreset('live-incoming', 0.9, 0.75);
    const outgoingVm = createMilkdropVM(outgoing);
    const incomingVm = createMilkdropVM(incoming);
    const step = (vm: ReturnType<typeof createMilkdropVM>) =>
      vm.step(makeSignals());

    // Which layer's geometry a deck could see when it rendered. Layers are
    // the adapter root's children; blend layers (the outgoing preset) sit at
    // render order >= 80, the current preset's below.
    const scene = new Scene();
    const drawsSomething = (node: RenderTreeNode): boolean =>
      node.visible !== false &&
      ((getGeometryInstanceCount(node) ?? 0) > 0 ||
        node.geometry?.getAttribute?.('position') !== undefined ||
        (node.children ?? []).some(drawsSomething));
    const visibleLayers = () => {
      const root = scene.children[0] as RenderTreeNode | undefined;
      const layers = new Set<'main' | 'blend'>();
      for (const layer of root?.children ?? []) {
        if (drawsSomething(layer)) {
          layers.add((layer.renderOrder ?? 0) >= 80 ? 'blend' : 'main');
        }
      }
      return [...layers].sort();
    };
    const createDeck = (name: string) => {
      const displayTexture = new Texture();
      const deck = {
        name,
        calls: [] as Array<{
          kind: 'present' | 'offscreen';
          decay: number;
          layers: string[];
        }>,
        decay: Number.NaN,
        seededFrom: null as unknown,
        transitionSource: null as Texture | null,
        disposed: false,
        manager: {
          applyCompositeState(state: { decay: number }) {
            deck.decay = state.decay;
          },
          render() {
            deck.calls.push({
              kind: 'present',
              decay: deck.decay,
              layers: visibleLayers(),
            });
            return true;
          },
          renderOffscreen() {
            deck.calls.push({
              kind: 'offscreen',
              decay: deck.decay,
              layers: visibleLayers(),
            });
            return true;
          },
          getDisplayTexture: () => displayTexture,
          setTransitionSource(texture: Texture | null) {
            deck.transitionSource = texture;
          },
          seedHistoryFrom(_renderer: unknown, source: unknown) {
            deck.seededFrom = source;
            return true;
          },
          swap() {},
          resize() {},
          dispose() {
            deck.disposed = true;
          },
        } as unknown as MilkdropFeedbackManager,
        displayTexture,
      };
      return deck;
    };
    const decks = [createDeck('outgoing'), createDeck('incoming')];
    const [outgoingDeck, incomingDeck] = decks;
    let created = 0;
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgl',
      preset: outgoing,
      createFeedbackManager: () => {
        const deck = decks[created];
        created += 1;
        return deck.manager;
      },
    });
    adapter.attach();
    adapter.render({ frameState: step(outgoingVm), blendState: null });

    expect(adapter.beginLiveBlend?.()).toBe(true);
    adapter.setPreset(incoming);
    expect(incomingDeck.seededFrom).toBe(outgoingDeck.manager);

    outgoingDeck.calls.length = 0;
    adapter.render({
      frameState: step(incomingVm),
      blendState: { mode: 'gpu', previousFrame: step(outgoingVm), alpha: 0.6 },
    });

    // The outgoing preset rendered offscreen on its own deck, from its own
    // frame, with only its own geometry in view...
    expect(outgoingDeck.calls).toEqual([
      { kind: 'offscreen', decay: 0.5, layers: ['blend'] },
    ]);
    // ...and the incoming deck presented its own, dissolving out of that.
    expect(incomingDeck.calls).toEqual([
      { kind: 'present', decay: 0.9, layers: ['main'] },
    ]);
    expect(incomingDeck.transitionSource).toBe(outgoingDeck.displayTexture);
    // Both layers are back in view for whatever renders next.
    expect(visibleLayers()).toEqual(['blend', 'main']);

    adapter.endLiveBlend?.();
    expect(incomingDeck.transitionSource).toBeNull();
    expect(adapter.isLiveBlendActive?.()).toBe(false);
    // The retired deck is kept for the next live crossfade, which takes it
    // instead of allocating a third chain...
    expect(outgoingDeck.disposed).toBe(false);
    expect(adapter.beginLiveBlend?.()).toBe(true);
    expect(created).toBe(2);
    expect(outgoingDeck.seededFrom).toBe(incomingDeck.manager);
    adapter.endLiveBlend?.();

    // ...and freed once no live crossfade has claimed it for a while.
    const realNow = performance.now.bind(performance);
    const restoreNow = replaceProperty(
      performance,
      'now',
      () => realNow() + 60_000,
    );
    try {
      adapter.render({ frameState: step(outgoingVm), blendState: null });
    } finally {
      restoreNow();
    }
    expect(incomingDeck.disposed).toBe(true);
    expect(outgoingDeck.disposed).toBe(false);
  });

  test('a live crossfade draws the outgoing preset from its own frame alone', () => {
    // The outgoing deck's geometry must not depend on what the incoming
    // preset happens to share with it: interpolating toward the incoming
    // frame dropped the outgoing procedural main wave whenever the incoming
    // frame had none to interpolate with.
    const outgoing = compileMilkdropPresetSource(
      'title=Live Outgoing Wave\nwave_mode=0\nwave_a=1\nwave_r=1',
      { id: 'live-outgoing-wave' },
    );
    const incoming = compileMilkdropPresetSource('title=Live Incoming', {
      id: 'live-incoming-no-wave',
    });
    const outgoingVm = createMilkdropVM(outgoing);
    outgoingVm.setRenderBackend('webgpu');
    const incomingVm = createMilkdropVM(incoming);
    incomingVm.setRenderBackend('webgpu');
    const outgoingFrame = outgoingVm.step(makeSignals());
    expect(outgoingFrame.gpuGeometry.mainWave).not.toBeNull();
    const rawIncoming = incomingVm.step(makeSignals());
    const incomingFrame = {
      ...rawIncoming,
      gpuGeometry: { ...rawIncoming.gpuGeometry, mainWave: null },
    };

    const decks = [0, 1].map(
      () =>
        ({
          applyCompositeState() {},
          render: () => true,
          renderOffscreen: () => true,
          getDisplayTexture: () => null,
          setTransitionSource() {},
          seedHistoryFrom: () => true,
          swap() {},
          resize() {},
          dispose() {},
        }) as unknown as MilkdropFeedbackManager,
    );
    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgpu',
      batcher: null,
      preset: outgoing,
      createFeedbackManager: () => decks.shift() as MilkdropFeedbackManager,
    });
    adapter.attach();
    expect(adapter.beginLiveBlend?.()).toBe(true);
    adapter.setPreset(incoming);
    adapter.render({
      frameState: incomingFrame,
      blendState: { mode: 'gpu', previousFrame: outgoingFrame, alpha: 0.6 },
    });

    const blendWaveGroup = (
      adapter as unknown as { blendWaveGroup: RenderTreeNode }
    ).blendWaveGroup;
    const drawn = flattenRenderTree(blendWaveGroup).filter(
      (node) =>
        node !== blendWaveGroup &&
        node.visible !== false &&
        node.material instanceof NodeMaterial,
    );
    expect(drawn.length).toBeGreaterThan(0);
  });

  test('hides blend-layer visuals once the blend ends instead of ghosting', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Blend Ghosting
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_a=0.7
shapecode_0_border_a=0.9
      `.trim(),
      { id: 'blend-ghosting' },
    );

    const vm = createMilkdropVM(preset);
    const previousFrame = vm.step(makeSignals());
    const frameState = vm.step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      preset,
    });
    adapter.attach();

    // Blend layers render at order >= 80 (getMilkdropLayerRenderOrder). A
    // node ghosts when it still draws content while every ancestor up to the
    // scene is visible.
    const effectivelyVisibleBlendNodes = () => {
      const walk = (
        node: RenderTreeNode,
        out: RenderTreeNode[],
      ): RenderTreeNode[] => {
        if (node.visible === false) {
          return out;
        }
        if (
          (node.renderOrder ?? -1) >= 80 &&
          ((getGeometryInstanceCount(node) ?? 0) > 0 ||
            node.geometry?.getAttribute?.('position') !== undefined)
        ) {
          out.push(node);
        }
        for (const child of node.children ?? []) {
          walk(child, out);
        }
        return out;
      };
      return walk(scene as RenderTreeNode, []);
    };

    adapter.render({
      frameState,
      blendState: { mode: 'gpu', previousFrame, alpha: 0.6 },
    });
    expect(effectivelyVisibleBlendNodes().length).toBeGreaterThan(0);

    // Blend settled (or was cut/cancelled): nothing from the blend layer may
    // stay effectively visible — this is the preset-ghosting regression.
    adapter.render({
      frameState: vm.step(makeSignals()),
      blendState: null,
    });
    expect(effectivelyVisibleBlendNodes()).toHaveLength(0);

    // A following switch re-shows the blend layer.
    adapter.render({
      frameState: vm.step(makeSignals()),
      blendState: { mode: 'gpu', previousFrame, alpha: 0.6 },
    });
    expect(effectivelyVisibleBlendNodes().length).toBeGreaterThan(0);
    adapter.dispose();
  });

  test('uses non-shader render materials for query-forced webgpu sessions', async () => {
    const restoreLocation = replaceProperty(
      globalThis,
      'location',
      new URL('http://localhost/?renderer=webgpu'),
    );

    try {
      const preset = compileMilkdropPresetSource(
        `
title=Safe WebGPU Route
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_a=0.7
shapecode_0_r=1
shapecode_0_g=0.2
shapecode_0_b=0.1
shapecode_0_a2=0.3
shapecode_0_r2=0.1
shapecode_0_g2=0.2
shapecode_0_b2=1
shapecode_0_border_a=0.9
shapecode_0_thickoutline=1
        `.trim(),
        { id: 'safe-webgpu-route' },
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
      const tree = flattenRenderTree(root);
      const basicShapeFills = tree.filter(
        (child) =>
          child.type === 'Mesh' && child.material instanceof MeshBasicMaterial,
      );

      expect(basicShapeFills.length).toBeGreaterThan(0);
    } finally {
      restoreLocation();
    }
  });

  test('keeps the native WebGPU 100-square render tree free of GLSL shader materials', async () => {
    const restoreLocation = replaceProperty(
      globalThis,
      'location',
      new URL('http://localhost/?renderer=webgpu&corpus=certification'),
    );

    try {
      const preset = compileMilkdropPresetSource(
        readFileSync(
          './tests/fixtures/milkdrop/projectm-upstream/100-square.milk',
          'utf8',
        ),
        { id: '100-square' },
      );
      const vm = createMilkdropVM(preset);
      vm.setRenderBackend('webgpu');
      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
      const nativeWebGpuRenderer = {
        isWebGPURenderer: true,
        depth: true,
        render() {},
      };
      const adapter = await createMilkdropRendererAdapter({
        scene,
        camera,
        renderer: nativeWebGpuRenderer,
        backend: 'webgpu',
        preset,
      });

      adapter.attach();
      adapter.render({
        frameState: vm.step(makeSignals()),
        blendState: null,
      });

      const root = scene.children[0] as RenderTreeNode;
      const visibleGlslMaterials = flattenRenderTree(root).filter(
        (child) =>
          child.visible !== false && child.material instanceof ShaderMaterial,
      );
      expect(visibleGlslMaterials).toHaveLength(0);
      expect(nativeWebGpuRenderer.depth).toBe(false);
    } finally {
      restoreLocation();
    }
  });

  test('maps 100-square border insets to viewport percentages on both backends', async () => {
    const preset = compileMilkdropPresetSource(
      readFileSync(
        './tests/fixtures/milkdrop/projectm-upstream/100-square.milk',
        'utf8',
      ),
      { id: '100-square-aspect' },
    );
    const screenAspect = 16 / 9;

    for (const backend of ['webgl', 'webgpu'] as const) {
      const scene = new Scene();
      const camera = new OrthographicCamera(
        -screenAspect,
        screenAspect,
        1,
        -1,
        0,
        10,
      );
      const adapter =
        backend === 'webgpu'
          ? await createMilkdropRendererAdapter({
              scene,
              camera,
              backend,
              preset,
            })
          : createMilkdropRendererAdapter({
              scene,
              camera,
              backend,
              preset,
            });

      adapter.attach();
      adapter.render({
        frameState: createMilkdropVM(preset).step(makeSignals()),
        blendState: null,
      });

      const aspectScaledBorderGroups = flattenRenderTree(
        scene.children[0] as RenderTreeNode,
      ).filter(
        (child) =>
          Math.abs((child.scale?.x ?? 1) - screenAspect) < 0.000001 &&
          child.scale?.y === 1,
      );
      expect(aspectScaledBorderGroups.length).toBeGreaterThan(0);
      if (backend === 'webgl') {
        // The red border must reach the feedback buffer untouched by tone
        // mapping.
        const redBorderBatch = flattenRenderTree(
          scene.children[0] as RenderTreeNode,
        ).find(
          (child) =>
            child.geometry?.getAttribute?.('instanceInsets') !== undefined &&
            drawnInstances(child, 70, 'instanceInsets', [
              'instanceColorAlpha',
            ]).some(
              (border) =>
                (border.instanceColorAlpha?.[0] ?? 0) > 0.9 &&
                (border.instanceColorAlpha?.[1] ?? 1) < 0.1,
            ),
        );
        expect(
          (redBorderBatch?.material as ShaderMaterial | undefined)?.toneMapped,
        ).toBe(false);
      }
      adapter.dispose();
    }
  });
});

describe('ensureGeometryPositions buffer stability', () => {
  test('never shrinks the position buffer, and bounds the draw with drawRange', async () => {
    const { BufferGeometry } = await import('three');
    const { ensureGeometryPositions } = await import(
      '../../src/js/milkdrop/renderer-adapter-shared.ts'
    );

    const geometry = new BufferGeometry();

    // A blend renders the outgoing and incoming preset into the same pooled
    // geometry, so a wave whose sample count differs between the two used to
    // reallocate on every frame, alternating between the two lengths. The
    // draw count follows `position.count` immediately while the backend's
    // uploaded GPUBuffer does not, so the shrink frame issued a draw wider
    // than the buffer bound for it and invalidated the command buffer.
    ensureGeometryPositions(geometry, new Float32Array(2913));
    const afterSmall = geometry.getAttribute('position');
    expect(afterSmall.array.length).toBe(3072);
    expect(geometry.drawRange.count).toBe(971);

    ensureGeometryPositions(geometry, new Float32Array(5019));
    expect(geometry.getAttribute('position').array.length).toBe(6144);
    expect(geometry.drawRange.count).toBe(1673);

    // Shrinking back must keep the larger buffer and narrow the draw instead.
    ensureGeometryPositions(geometry, new Float32Array(2913));
    const attribute = geometry.getAttribute('position');
    expect(attribute.array.length).toBe(6144);
    expect(geometry.drawRange.count).toBe(971);
    expect(geometry.drawRange.count).toBeLessThanOrEqual(attribute.count);
  });

  test('reserves enough headroom for the ultra wave sample step', async () => {
    const { BufferGeometry } = await import('three');
    const { ensureGeometryPositions } = await import(
      '../../src/js/milkdrop/renderer-adapter-shared.ts'
    );

    const geometry = new BufferGeometry();
    ensureGeometryPositions(geometry, new Float32Array(1997 * 3));
    const initialAttribute = geometry.getAttribute('position');

    // Ultra raised this Eo.S. wave from 1,997 to 2,047 vertices. Replacing the
    // attribute for that 2.5% increase let WebGPU draw the new range against
    // the prior GPUBuffer for one frame and invalidated the command buffer.
    ensureGeometryPositions(geometry, new Float32Array(2047 * 3));

    expect(geometry.getAttribute('position')).toBe(initialAttribute);
    expect(initialAttribute.count).toBe(2048);
    expect(geometry.drawRange.count).toBe(2047);
  });

  test('writes the supplied data at the start of an oversized buffer', async () => {
    const { BufferGeometry } = await import('three');
    const { ensureGeometryPositions } = await import(
      '../../src/js/milkdrop/renderer-adapter-shared.ts'
    );

    const geometry = new BufferGeometry();
    ensureGeometryPositions(geometry, new Float32Array([1, 2, 3, 4, 5, 6]));
    ensureGeometryPositions(geometry, new Float32Array([7, 8, 9]));

    const array = geometry.getAttribute('position').array as Float32Array;
    expect(array.length).toBe(6);
    expect(Array.from(array.slice(0, 3))).toEqual([7, 8, 9]);
    expect(geometry.drawRange.count).toBe(1);
  });
});
