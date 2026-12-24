import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  CustomBlending,
  DstColorFactor,
  LineBasicMaterial,
  type MeshBasicMaterial,
  OneFactor,
  OrthographicCamera,
  ReverseSubtractEquation,
  Scene,
  ShaderMaterial,
  ZeroFactor,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  __milkdropRendererAdapterTestUtils,
  createMilkdropRendererAdapterCore,
} from '../../src/js/milkdrop/renderer-adapter.ts';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { ADDITIVE_BLEND } from '../../src/js/milkdrop/renderer-adapter-shared.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import {
  applyNativeWebGpuMaterialCompatibilityFlags,
  DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
} from '../../src/js/milkdrop/webgpu-optimization-flags.ts';
import {
  drawnInstances,
  flattenRenderTree,
  getFloat32AttributeArray,
  getGeometryInstanceCount,
  getRenderedBatchNode,
  getRootChildByRenderOrder,
  makeSignals,
  type RenderTreeNode,
} from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

describe('milkdrop renderer adapter blends and custom blend modes', () => {
  test('keeps procedural blend interaction alpha separate from blend alpha on webgpu', async () => {
    const currentWave = {
      samples: [0.2, -0.1, 0.3, -0.25, 0.15],
      velocities: [0.04, -0.02, 0.01, -0.03, 0.02],
      mode: 0,
      centerX: 0,
      centerY: 0,
      scale: 1,
      mystery: 0,
      time: 0.3,
      beatPulse: 0.2,
      trebleAtt: 0.35,
      color: { r: 1, g: 1, b: 1, a: 1 },
      alpha: 0.4,
      additive: false,
      thickness: 1,
      closed: false,
    };
    const previousWave = {
      ...currentWave,
      time: 0.1,
    };

    const line =
      __milkdropRendererAdapterTestUtils.syncInterpolatedProceduralWaveObject(
        undefined,
        previousWave,
        currentWave,
        0.75,
        0.25,
        {
          offsetX: 0,
          offsetY: 0,
          rotation: 0,
          scale: 1,
          alphaMultiplier: 0.675,
        },
      );
    const material = line.material as ShaderMaterial;

    expect(material.uniforms.alpha.value).toBeCloseTo(0.1, 6);
    expect(material.uniforms.interactionAlpha.value).toBeCloseTo(0.675, 6);
    expect(material.uniforms.blendMix.value).toBeCloseTo(0.75, 6);
  });

  test('resamples previous procedural wave buffers to the current vertex count during webgpu blends', async () => {
    const interpolatedMainWave =
      __milkdropRendererAdapterTestUtils.syncInterpolatedProceduralWaveObject(
        undefined,
        {
          samples: [0.5, -0.4, 0.3],
          velocities: [0.08, -0.06, 0.05],
          mode: 0,
          centerX: 0,
          centerY: 0,
          scale: 1,
          mystery: 0,
          time: 0.1,
          beatPulse: 0.2,
          trebleAtt: 0.35,
          color: { r: 1, g: 1, b: 1, a: 1 },
          alpha: 0.5,
          additive: false,
          thickness: 1,
          closed: false,
        },
        {
          samples: [0.2, -0.1, 0.3, -0.25, 0.15],
          velocities: [0.04, -0.02, 0.01, -0.03, 0.02],
          mode: 0,
          centerX: 0,
          centerY: 0,
          scale: 1,
          mystery: 0,
          time: 0.3,
          beatPulse: 0.2,
          trebleAtt: 0.35,
          color: { r: 1, g: 1, b: 1, a: 1 },
          alpha: 0.5,
          additive: false,
          thickness: 1,
          closed: false,
        },
        0.6,
        0.4,
        null,
      );
    const interpolatedCustomWave =
      __milkdropRendererAdapterTestUtils.syncInterpolatedProceduralCustomWaveObject(
        undefined,
        {
          samples: [0.25, -0.15, 0.05],
          spectrum: false,
          centerX: 0,
          centerY: 0,
          scaling: 1,
          mystery: 0,
          time: 0.1,
          color: { r: 1, g: 0.8, b: 0.6, a: 1 },
          alpha: 0.35,
          additive: false,
          thickness: 1,
        },
        {
          samples: Array.from({ length: 40 }, (_, index) =>
            Math.sin(index / 8),
          ),
          spectrum: false,
          centerX: 0,
          centerY: 0,
          scaling: 1,
          mystery: 0,
          time: 0.3,
          color: { r: 0.8, g: 0.4, b: 1, a: 1 },
          alpha: 0.35,
          additive: false,
          thickness: 1,
        },
        0.6,
        0.4,
        null,
      );

    // The plain wave material packs its 12 scalar attributes into two vec4s
    // and one vec3 (previousSampleData / sampleMisc) to stay under WebGPU's
    // 8 vertex-buffer limit — compare vertex counts (.count), not raw
    // .array.length, since itemSize differs from sampleT's.
    const mainPreviousSampleData =
      interpolatedMainWave.geometry.getAttribute('previousSampleData');
    const mainSampleMisc =
      interpolatedMainWave.geometry.getAttribute('sampleMisc');
    const mainSampleT = interpolatedMainWave.geometry.getAttribute('sampleT');
    const customPreviousSampleValues =
      interpolatedCustomWave.geometry.getAttribute('previousSampleValue');
    const customSampleT =
      interpolatedCustomWave.geometry.getAttribute('sampleT');

    expect(mainPreviousSampleData.count).toBe(mainSampleT.count);
    expect(mainSampleMisc.count).toBe(mainSampleT.count);
    expect(customPreviousSampleValues.array.length).toBe(
      customSampleT.array.length,
    );
  });

  test('keeps procedural main-wave blend alpha anchored to the previous frame on webgpu', async () => {
    const previousWave = {
      samples: [0.2, -0.1, 0.3, -0.25, 0.15],
      velocities: [0.04, -0.02, 0.01, -0.03, 0.02],
      mode: 0,
      centerX: 0,
      centerY: 0,
      scale: 1,
      mystery: 0,
      time: 0.1,
      beatPulse: 0.2,
      trebleAtt: 0.35,
      color: { r: 1, g: 1, b: 1, a: 1 },
      alpha: 0.2,
      additive: false,
      thickness: 1,
      closed: false,
    };
    const currentWave = {
      ...previousWave,
      time: 0.3,
      alpha: 0.8,
    };

    const line =
      __milkdropRendererAdapterTestUtils.syncInterpolatedProceduralWaveObject(
        undefined,
        previousWave,
        currentWave,
        0.65,
        0.35,
        null,
      );
    const material = line.material as ShaderMaterial;

    expect(material.uniforms.alpha.value).toBeCloseTo(0.07, 6);
  });

  test('keeps procedural custom-wave blend alpha anchored to the previous frame on webgpu', async () => {
    const previousWave = {
      samples: Array.from({ length: 40 }, (_, index) => Math.sin(index / 8)),
      spectrum: true,
      centerX: 0,
      centerY: 0,
      scaling: 1.15,
      mystery: 0.25,
      time: 0.1,
      color: { r: 1, g: 0.8, b: 0.6, a: 1 },
      alpha: 0.2,
      additive: false,
      thickness: 5,
    };
    const currentWave = {
      ...previousWave,
      time: 0.3,
      color: { r: 0.8, g: 0.4, b: 1, a: 1 },
      alpha: 0.8,
    };

    const line =
      __milkdropRendererAdapterTestUtils.syncInterpolatedProceduralCustomWaveObject(
        undefined,
        previousWave,
        currentWave,
        0.65,
        0.35,
        null,
      );
    const material = line.material as ShaderMaterial;

    // The seed and the crossfade weight are separate uniforms: `alpha` seeds
    // the per-point block's `a` (which the block may overwrite outright), and
    // the blend weight is applied after it. Their product is the 0.07 the
    // single folded uniform used to carry.
    expect(material.uniforms.alpha.value).toBeCloseTo(0.2, 6);
    expect(material.uniforms.waveAlphaMultiplier.value).toBeCloseTo(0.35, 6);
    expect(
      material.uniforms.alpha.value *
        material.uniforms.waveAlphaMultiplier.value,
    ).toBeCloseTo(0.07, 6);
  });

  test('keeps interpolated shape blend alpha anchored to the previous frame on webgl', async () => {
    const previousPreset = compileMilkdropPresetSource(
      `
title=Previous Shape Blend Alpha
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_rad=0.22
shapecode_0_thickoutline=0
shapecode_0_a=0.2
shapecode_0_r=1
shapecode_0_g=0.2
shapecode_0_b=0.1
shapecode_0_a2=0.6
shapecode_0_r2=0.1
shapecode_0_g2=0.3
shapecode_0_b2=1
shapecode_0_border_a=0.75
      `.trim(),
      { id: 'previous-shape-blend-alpha' },
    );
    const currentPreset = compileMilkdropPresetSource(
      `
title=Current Shape Blend Alpha
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_rad=0.3
shapecode_0_thickoutline=0
shapecode_0_x=0.2
shapecode_0_y=-0.15
shapecode_0_a=0.9
shapecode_0_r=0.2
shapecode_0_g=1
shapecode_0_b=0.3
shapecode_0_a2=0.1
shapecode_0_r2=1
shapecode_0_g2=0.4
shapecode_0_b2=0.2
shapecode_0_border_a=0.25
      `.trim(),
      { id: 'current-shape-blend-alpha' },
    );

    const previousFrame = createMilkdropVM(previousPreset).step(
      makeSignals({ time: 0.1 }),
    );
    const frameState = createMilkdropVM(currentPreset).step(
      makeSignals({ time: 0.3 }),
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
      frameState,
      blendState: {
        mode: 'gpu',
        previousFrame,
        alpha: 0.35,
      },
    });

    // The outgoing shape draws at its own alphas scaled by the blend's 0.35:
    // fill 0.2 → 0.07, rim 0.6 → 0.21, border 0.75 → 0.2625.
    const root = scene.children[0] as RenderTreeNode;
    const fills = drawnInstances(root, 100, 'instancePrimaryColorAlpha', [
      'instancePrimaryColorAlpha',
      'instanceSecondaryColorAlpha',
    ]);
    const rings = drawnInstances(root, 100, 'instanceScales', [
      'instanceColorAlpha',
    ]);

    expect(fills).toHaveLength(1);
    expect(fills[0]?.instancePrimaryColorAlpha?.[3]).toBeCloseTo(0.07, 6);
    expect(fills[0]?.instanceSecondaryColorAlpha?.[3]).toBeCloseTo(0.21, 6);
    expect(rings).toHaveLength(1);
    expect(rings[0]?.instanceColorAlpha?.[3]).toBeCloseTo(0.2625, 6);
  });

  test('keeps previous-only blend shapes visible when the current frame has fewer shape slots', async () => {
    const previousPreset = compileMilkdropPresetSource(
      `
title=Previous Extra Shape
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_rad=0.22
shapecode_0_thickoutline=0
shapecode_0_a=0.2
shapecode_1_enabled=1
shapecode_1_sides=6
shapecode_1_rad=0.18
shapecode_1_x=-0.35
shapecode_1_y=0.2
shapecode_1_thickoutline=0
shapecode_1_a=0.5
      `.trim(),
      { id: 'previous-extra-shape' },
    );
    const currentPreset = compileMilkdropPresetSource(
      `
title=Current Fewer Shapes
shapecode_0_enabled=1
shapecode_0_sides=5
shapecode_0_rad=0.3
shapecode_0_thickoutline=0
shapecode_0_a=0.9
      `.trim(),
      { id: 'current-fewer-shapes' },
    );

    const previousFrame = createMilkdropVM(previousPreset).step(
      makeSignals({ time: 0.1 }),
    );
    const frameState = createMilkdropVM(currentPreset).step(
      makeSignals({ time: 0.3 }),
    );

    expect(previousFrame.shapes).toHaveLength(2);
    expect(frameState.shapes).toHaveLength(1);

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
      blendState: {
        mode: 'gpu',
        previousFrame,
        alpha: 0.35,
      },
    });

    // Both outgoing shapes stay drawn, the previous-only one (alpha 0.5) at
    // the blend-scaled 0.175.
    const fills = drawnInstances(
      scene.children[0] as RenderTreeNode,
      100,
      'instancePrimaryColorAlpha',
      ['instancePrimaryColorAlpha'],
    );
    const fillAlphas = fills
      .map((fill) => fill.instancePrimaryColorAlpha?.[3] ?? Number.NaN)
      .sort((left, right) => left - right);

    expect(fillAlphas).toHaveLength(2);
    expect(fillAlphas[1]).toBeCloseTo(0.175, 6);
  });

  test('draws both lanes when one custom wave is GPU-routed and another is not', () => {
    // wavecode_0 draws dots, which the procedural path does not do, so it
    // stays on the CPU path. wavecode_1 draws lines and lowers cleanly, so it
    // goes to the GPU. The adapter used to pick ONE path for the whole group
    // and never draw the other wave at all — 205 bundled presets mix the two.
    const preset = compileMilkdropPresetSource(
      `
title=Mixed Custom Wave Routing
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_usedots=1
wavecode_0_x=0.35
wavecode_0_y=0.55
wavecode_0_r=1
wavecode_0_g=0.2
wavecode_0_b=0.2
wavecode_0_a=0.6
wavecode_1_enabled=1
wavecode_1_samples=40
wavecode_1_usedots=0
wavecode_1_x=0.55
wavecode_1_y=0.45
wavecode_1_r=0.2
wavecode_1_g=1
wavecode_1_b=0.4
wavecode_1_a=0.8
wave_1_per_point1=x = x + value1 * 0.1;
      `.trim(),
      { id: 'mixed-custom-wave-routing' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals({ frame: 4, time: 0.2 }));

    // The GPU path takes only the line wave.
    expect(frameState.gpuGeometry.customWaves).toHaveLength(1);
    // The VM publishes BOTH waves on the CPU list — a backend with no
    // procedural path has to be able to draw the complete set — and flags the
    // one that also went to the GPU so a both-lane renderer can skip it.
    expect(frameState.customWaves).toHaveLength(2);
    const dotsWave = frameState.customWaves.find((w) => w.drawMode === 'dots');
    const lineWave = frameState.customWaves.find((w) => w.drawMode === 'line');
    expect(dotsWave?.proceduralBacked).toBeFalsy();
    expect(dotsWave?.positions.length ?? 0).toBeGreaterThan(0);
    expect(lineWave?.proceduralBacked).toBe(true);

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgpu',
      batcher: null,
      preset,
    });
    adapter.attach();
    adapter.render({ frameState, blendState: null });

    const [proceduralLane, cpuLane] = (
      adapter as unknown as {
        customWaveGroup: { children: Array<{ children: unknown[] }> };
      }
    ).customWaveGroup.children;

    // Neither lane is empty: this is the assertion the old all-or-nothing
    // switch could not satisfy. And the CPU lane holds exactly ONE child —
    // the dots wave — not two: drawing the GPU-backed wave here as well would
    // double its brightness and its injection into the feedback loop, from
    // stale pooled positions the VM never filled this frame.
    expect(proceduralLane?.children ?? []).toHaveLength(1);
    expect(cpuLane?.children ?? []).toHaveLength(1);
  });

  test('does not redraw a wave on the CPU lane after it moves to the GPU lane', () => {
    // `usedots` is a per-frame value, so a wave can be CPU-routed on one frame
    // (dots, which the procedural path cannot draw) and GPU-routed on the
    // next. The VM pools its visual object across frames, so the CPU-side
    // `positions` from the dots frame are still sitting there on the line
    // frame. Drawing both lists unfiltered would then paint that stale
    // geometry underneath the correct GPU wave — doubling the wave's
    // contribution to the additive blend and to the feedback loop.
    const preset = compileMilkdropPresetSource(
      `
title=Custom Wave Changes Routing Mid-Preset
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_usedots=1
wavecode_0_x=0.5
wavecode_0_y=0.5
wavecode_0_r=1
wavecode_0_g=0.5
wavecode_0_b=0.2
wavecode_0_a=0.8
wave_0_per_frame1=usedots = below(frame, 5);
wave_0_per_point1=x = x + value1 * 0.1;
      `.trim(),
      { id: 'custom-wave-routing-flip' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgpu',
      batcher: null,
      preset,
    });
    adapter.attach();

    // Frame 1: usedots is on, so the wave is CPU-routed and its pooled
    // positions get filled in.
    const dotsFrame = vm.step(makeSignals({ frame: 1, time: 0.1 }));
    expect(dotsFrame.customWaves[0]?.drawMode).toBe('dots');
    expect(dotsFrame.customWaves[0]?.positions.length ?? 0).toBeGreaterThan(0);
    adapter.render({ frameState: dotsFrame, blendState: null });

    // Frame 6: usedots is off, so the same wave now routes to the GPU — while
    // the CPU list still carries it, positions and all.
    const lineFrame = vm.step(makeSignals({ frame: 6, time: 0.6 }));
    expect(lineFrame.gpuGeometry.customWaves).toHaveLength(1);
    expect(lineFrame.customWaves[0]?.proceduralBacked).toBe(true);
    expect(lineFrame.customWaves[0]?.positions.length ?? 0).toBeGreaterThan(0);
    adapter.render({ frameState: lineFrame, blendState: null });

    const [proceduralLane, cpuLane] = (
      adapter as unknown as {
        customWaveGroup: { children: Array<{ children: unknown[] }> };
      }
    ).customWaveGroup.children;

    // The GPU lane draws it; the CPU lane must have let go of it.
    expect(proceduralLane?.children ?? []).toHaveLength(1);
    expect(cpuLane?.children ?? []).toHaveLength(0);
  });

  test('keeps previous-only procedural custom waves visible when the current frame has fewer slots', async () => {
    const previousPreset = compileMilkdropPresetSource(
      `
title=Previous Extra Procedural Custom Wave
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_spectrum=1
wavecode_0_scaling=1.15
wavecode_0_mystery=0.25
wavecode_0_usedots=0
wavecode_0_x=0.55
wavecode_0_y=0.45
wavecode_0_r=0.8
wavecode_0_g=0.4
wavecode_0_b=1
wavecode_0_thick=5
wavecode_0_a=0.2
wavecode_1_enabled=1
wavecode_1_samples=40
wavecode_1_spectrum=1
wavecode_1_scaling=1.05
wavecode_1_mystery=0.1
wavecode_1_usedots=0
wavecode_1_x=0.35
wavecode_1_y=0.55
wavecode_1_r=1
wavecode_1_g=0.6
wavecode_1_b=0.2
wavecode_1_thick=4
wavecode_1_a=0.4
      `.trim(),
      { id: 'previous-extra-procedural-custom-wave' },
    );
    const currentPreset = compileMilkdropPresetSource(
      `
title=Current Fewer Procedural Custom Waves
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_spectrum=1
wavecode_0_scaling=1.15
wavecode_0_mystery=0.25
wavecode_0_usedots=0
wavecode_0_x=0.55
wavecode_0_y=0.45
wavecode_0_r=0.8
wavecode_0_g=0.4
wavecode_0_b=1
wavecode_0_thick=5
wavecode_0_a=0.8
      `.trim(),
      { id: 'current-fewer-procedural-custom-waves' },
    );

    const previousVm = createMilkdropVM(previousPreset);
    previousVm.setRenderBackend('webgpu');
    const currentVm = createMilkdropVM(currentPreset);
    currentVm.setRenderBackend('webgpu');
    const previousFrame = previousVm.step(makeSignals({ time: 0.1 }));
    const frameState = currentVm.step(makeSignals({ time: 0.3 }));

    expect(previousFrame.gpuGeometry.customWaves).toHaveLength(2);
    expect(frameState.gpuGeometry.customWaves).toHaveLength(1);

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgpu',
      batcher: null,
      preset: currentPreset,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: {
        mode: 'gpu',
        previousFrame,
        alpha: 0.35,
      },
    });

    // The blend group holds two lanes — [procedural, cpu] — because custom
    // waves route per wave; the procedural lane is the first.
    const blendProceduralLane = (
      adapter as unknown as {
        blendCustomWaveGroup: {
          children: Array<{ children: Array<{ material?: ShaderMaterial }> }>;
        };
      }
    ).blendCustomWaveGroup.children[0];
    const extraBlendedWave = blendProceduralLane?.children[1];

    expect(blendProceduralLane?.children).toHaveLength(2);
    expect(extraBlendedWave?.material).toBeInstanceOf(NodeMaterial);
    const blendedUniforms = (
      extraBlendedWave?.material as ShaderMaterial | undefined
    )?.uniforms;
    // Seed times crossfade weight, split across two uniforms so a per-point
    // block that overwrites `a` cannot swallow the fade.
    expect(blendedUniforms?.alpha.value).toBeCloseTo(0.4, 6);
    expect(blendedUniforms?.waveAlphaMultiplier.value).toBeCloseTo(0.35, 6);
    expect(
      (blendedUniforms?.alpha.value ?? 0) *
        (blendedUniforms?.waveAlphaMultiplier.value ?? 0),
    ).toBeCloseTo(0.14, 6);
  });

  test('keeps additive procedural wave blends above normal blend order on webgpu', async () => {
    const scenarios = [
      {
        label: 'main wave',
        previousSource: `
title=Additive Procedural Main Wave Previous
wave_mode=0
wave_usedots=0
wave_additive=1
wave_a=0.8
        `.trim(),
        currentSource: `
title=Normal Procedural Main Wave Current
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.8
        `.trim(),
        previousId: 'additive-procedural-main-wave-previous',
        currentId: 'normal-procedural-main-wave-current',
        expectedRenderOrder: 81,
        assertGeometry(
          previousFrame: ReturnType<
            ReturnType<typeof createMilkdropVM>['step']
          >,
          frameState: ReturnType<ReturnType<typeof createMilkdropVM>['step']>,
        ) {
          expect(previousFrame.mainWave.positions.length).toBeGreaterThan(0);
          expect(frameState.mainWave.positions.length).toBeGreaterThan(0);
        },
      },
      {
        label: 'custom wave',
        previousSource: `
title=Additive Procedural Custom Wave Previous
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_usedots=0
wavecode_0_additive=1
wavecode_0_a=0.35
        `.trim(),
        currentSource: `
title=Normal Procedural Custom Wave Current
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_usedots=0
wavecode_0_additive=0
wavecode_0_a=0.35
        `.trim(),
        previousId: 'additive-procedural-custom-wave-previous',
        currentId: 'normal-procedural-custom-wave-current',
        expectedRenderOrder: 91,
        assertGeometry(
          previousFrame: ReturnType<
            ReturnType<typeof createMilkdropVM>['step']
          >,
          frameState: ReturnType<ReturnType<typeof createMilkdropVM>['step']>,
        ) {
          expect(previousFrame.customWaves).toHaveLength(1);
          expect(frameState.customWaves).toHaveLength(1);
        },
      },
    ] as const;

    for (const scenario of scenarios) {
      const previousPreset = compileMilkdropPresetSource(
        scenario.previousSource,
        {
          id: scenario.previousId,
        },
      );
      const currentPreset = compileMilkdropPresetSource(
        scenario.currentSource,
        {
          id: scenario.currentId,
        },
      );

      const previousVm = createMilkdropVM(previousPreset);
      previousVm.setRenderBackend('webgpu');
      previousVm.setWebGpuOptimizationFlags(
        applyNativeWebGpuMaterialCompatibilityFlags(
          DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
        ),
      );
      const currentVm = createMilkdropVM(currentPreset);
      currentVm.setRenderBackend('webgpu');
      currentVm.setWebGpuOptimizationFlags(
        applyNativeWebGpuMaterialCompatibilityFlags(
          DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
        ),
      );
      const previousFrame = previousVm.step(makeSignals({ time: 0.1 }));
      const frameState = currentVm.step(makeSignals({ time: 0.3 }));

      scenario.assertGeometry(previousFrame, frameState);

      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
      const adapter = await createMilkdropRendererAdapter({
        scene,
        camera,
        backend: 'webgpu',
      });

      adapter.attach();
      adapter.render({
        frameState,
        blendState: {
          mode: 'gpu',
          previousFrame,
          alpha: 0.35,
        },
      });

      const root = scene.children[0] as RenderTreeNode;
      const blendedWave = flattenRenderTree(root).find(
        (child) =>
          child.material instanceof ShaderMaterial &&
          child.material.blending === ADDITIVE_BLEND.blending &&
          child.renderOrder === scenario.expectedRenderOrder,
      ) as { material?: ShaderMaterial; renderOrder?: number } | undefined;

      expect(blendedWave?.material).toBeInstanceOf(ShaderMaterial);
      expect(blendedWave?.material).toMatchObject(ADDITIVE_BLEND);
      expect(blendedWave?.renderOrder).toBe(scenario.expectedRenderOrder);
    }
  });

  test('renders GPU blend snapshots on webgl without requiring CPU-cloned wave state', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGL GPU Blend
wave_mode=0
wave_a=1
      `.trim(),
      { id: 'webgl-gpu-blend' },
    );
    const vm = createMilkdropVM(preset);
    const previousFrame = vm.step(makeSignals({ time: 0.1 }));
    const frameState = vm.step(makeSignals({ time: 0.3 }));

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
      frameState,
      blendState: {
        mode: 'gpu',
        previousFrame,
        alpha: 0.5,
      },
    });

    const root = scene.children[0] as RenderTreeNode;
    const blendedWave = getRenderedBatchNode(root, [80, 81]);

    expect(blendedWave?.material).toBeInstanceOf(ShaderMaterial);
    expect(getGeometryInstanceCount(blendedWave)).toBeGreaterThan(0);
    expect(
      getFloat32AttributeArray(blendedWave, 'instanceColorAlpha')?.[3],
    ).toBeCloseTo(0.5, 6);
  });

  test('keeps WebGL fallback on explicit strip geometry for descriptors that WebGPU synthesizes procedurally', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGL Fallback Renderer
mesh_density=14
motion_vectors=1
motion_vectors_x=6
motion_vectors_y=4
wave_mode=5
wave_usedots=0
wave_thick=5
wavecode_0_enabled=1
wavecode_0_samples=40
wavecode_0_spectrum=1
wavecode_0_usedots=0
wavecode_0_thick=4
      `.trim(),
      { id: 'webgl-fallback-renderer' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgl');
    const signals = makeSignals();
    signals.frame = 2;
    signals.time = 0.2;
    const frameState = vm.step(signals);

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

    const root = scene.children[0] as {
      children: Array<{
        material?: unknown;
        children?: Array<{ material?: unknown }>;
      }>;
    };
    const meshLines = root.children[1] as { material?: unknown };
    const mainWaveGroup = root.children[2] as {
      children: Array<{ material?: unknown }>;
    };
    const customWaveGroup = root.children[3] as {
      children: Array<{ children?: Array<{ material?: unknown }> }>;
    };
    const motionVectorGroup = root.children[7] as {
      children: Array<{ children?: Array<{ material?: unknown }> }>;
    };

    expect(frameState.gpuGeometry.mainWave).toBeNull();
    expect(frameState.gpuGeometry.customWaves).toHaveLength(0);
    expect(frameState.gpuGeometry.meshField).toBeNull();
    expect(frameState.gpuGeometry.motionVectorField).toBeNull();
    expect(meshLines.material).toBeInstanceOf(LineBasicMaterial);
    expect(mainWaveGroup.children).toHaveLength(0);
    // Both custom-wave lanes are empty: this preset batches its waves.
    for (const lane of customWaveGroup.children) {
      expect(lane.children ?? []).toHaveLength(0);
    }
    expect(motionVectorGroup.children[0]?.children ?? []).toHaveLength(0);

    const tree = scene.children[0] as RenderTreeNode;
    const mainWaveMesh = getRenderedBatchNode(tree, [20, 21]);
    const customWaveMesh = getRenderedBatchNode(tree, [30, 31]);
    const motionVectorMesh = getRenderedBatchNode(tree, [70, 71]);

    expect(mainWaveMesh?.material).toBeInstanceOf(ShaderMaterial);
    expect(getGeometryInstanceCount(mainWaveMesh)).toBeGreaterThan(0);
    expect(
      getFloat32AttributeArray(mainWaveMesh, 'instanceControl')?.[2],
    ).toBeCloseTo(0.00625, 6);
    expect(customWaveMesh?.material).toBeInstanceOf(ShaderMaterial);
    expect(getGeometryInstanceCount(customWaveMesh)).toBeGreaterThan(0);
    expect(
      getFloat32AttributeArray(customWaveMesh, 'instanceControl')?.[2],
    ).toBeCloseTo(0.005, 6);
    expect(motionVectorMesh?.material).toBeInstanceOf(ShaderMaterial);
    expect(getGeometryInstanceCount(motionVectorMesh)).toBeGreaterThan(0);
  });

  test('marks endpoint caps in WebGL batched line metadata', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGL Line Join Metadata
motion_vectors=1
motion_vectors_x=2
motion_vectors_y=1
mv_a=0.7
      `.trim(),
      { id: 'webgl-line-join-metadata' },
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

    const root = scene.children[0] as RenderTreeNode;
    const motionVectorMesh = getRenderedBatchNode(root, [70, 71]);
    const joinArray = getFloat32AttributeArray(
      motionVectorMesh,
      'instanceJoin',
    );

    expect(motionVectorMesh?.material).toBeInstanceOf(ShaderMaterial);
    expect(joinArray?.[2]).toBe(1);
    expect(joinArray?.[3]).toBe(1);
  });

  test('applies subtractive blend mode on waves via CustomBlending', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Subtractive Wave
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.8
      `.trim(),
      { id: 'subtractive-wave' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    frameState.mainWave.blendMode = 'subtractive';

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgl',
      batcher: null,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveGroup = getRootChildByRenderOrder(root, 20);
    expect(waveGroup).toBeDefined();
    const waveLine = waveGroup?.children?.[0] as RenderTreeNode;
    const lineChild = waveLine.children?.[0] as {
      material?: LineBasicMaterial;
    };
    const lineMaterial = lineChild?.material;

    expect(lineMaterial).toBeDefined();
    expect(lineMaterial?.blending).toBe(CustomBlending);
    expect(lineMaterial?.blendSrc).toBe(OneFactor);
    expect(lineMaterial?.blendDst).toBe(OneFactor);
    expect(lineMaterial?.blendEquation).toBe(ReverseSubtractEquation);
  });

  test('handles custom blend modes in WebGPU wave batching natively', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Subtractive WebGPU Wave
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.8
      `.trim(),
      { id: 'subtractive-webgpu-wave' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    frameState.mainWave.blendMode = 'subtractive';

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
    const batchedWave = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceLine') !== undefined &&
        child.material instanceof ShaderMaterial &&
        child.material.blending === CustomBlending &&
        child.material.blendEquation === ReverseSubtractEquation,
    );

    expect(batchedWave).toBeDefined();
  });

  test('applies multiplicative blend mode on shapes via CustomBlending', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Multiplicative Shape
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_additive=0
shapecode_0_a=0.7
shapecode_0_r=1
shapecode_0_g=0.2
shapecode_0_b=0.1
      `.trim(),
      { id: 'multiplicative-shape' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    expect(frameState.shapes[0]).toBeDefined();
    const shape = frameState.shapes[0];
    if (!shape) {
      throw new Error('expected shape');
    }
    shape.blendMode = 'multiplicative';

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgl',
      batcher: null,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const shapesGroup = getRootChildByRenderOrder(root, 50);
    const shapeObject = shapesGroup?.children?.[0] as RenderTreeNode;
    const fillMesh = shapeObject?.children?.[0] as
      | { material?: MeshBasicMaterial }
      | undefined;
    const fillMaterial = fillMesh?.material;

    expect(fillMaterial).toBeDefined();
    expect(fillMaterial?.blending).toBe(CustomBlending);
    expect(fillMaterial?.blendSrc).toBe(DstColorFactor);
    expect(fillMaterial?.blendDst).toBe(ZeroFactor);
  });

  test('handles custom blend modes in WebGPU shape batching natively', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Multiplicative WebGPU Shape
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_additive=0
shapecode_0_a=0.7
shapecode_0_r=1
shapecode_0_g=0.2
shapecode_0_b=0.1
      `.trim(),
      { id: 'multiplicative-webgpu-shape' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const shape = frameState.shapes[0];
    if (!shape) {
      throw new Error('expected shape');
    }
    shape.blendMode = 'multiplicative';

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
    const batchedShape = flattenRenderTree(root).find(
      (child) =>
        child.geometry?.getAttribute?.('instanceTransform') !== undefined &&
        (child.renderOrder ?? 0) >= 50 &&
        (child.renderOrder ?? 0) < 54,
    );

    expect(batchedShape).toBeDefined();
  });

  test('ensures wave blend state precedes shape blend state in render order', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Blend Order Check
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.8
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_rad=0.22
shapecode_0_additive=0
shapecode_0_a=0.7
      `.trim(),
      { id: 'blend-order-check' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    frameState.mainWave.blendMode = 'subtractive';
    expect(frameState.shapes[0]).toBeDefined();
    const shape = frameState.shapes[0];
    if (!shape) {
      throw new Error('expected shape');
    }
    shape.blendMode = 'multiplicative';

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      backend: 'webgl',
      batcher: null,
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveGroup = getRootChildByRenderOrder(root, 20);
    const shapesGroup = getRootChildByRenderOrder(root, 50);

    expect(waveGroup).toBeDefined();
    expect(shapesGroup).toBeDefined();
    expect(waveGroup?.renderOrder).toBe(20);
    expect(shapesGroup?.renderOrder).toBe(50);
    expect(waveGroup?.renderOrder ?? Infinity).toBeLessThan(
      shapesGroup?.renderOrder ?? -Infinity,
    );

    const waveLine = waveGroup?.children?.[0] as RenderTreeNode;
    const waveLineChild = waveLine.children?.[0] as {
      material?: LineBasicMaterial;
    };
    const waveMaterial = waveLineChild?.material;
    const shapeObject = shapesGroup?.children?.[0] as RenderTreeNode;
    const fillMesh = shapeObject?.children?.[0] as
      | { material?: MeshBasicMaterial }
      | undefined;
    const shapeMaterial = fillMesh?.material;

    expect(waveMaterial).toBeDefined();
    expect(shapeMaterial).toBeDefined();
    expect(waveMaterial?.blending).toBe(CustomBlending);
    expect(waveMaterial?.blendSrc).toBe(OneFactor);
    expect(waveMaterial?.blendDst).toBe(OneFactor);
    expect(waveMaterial?.blendEquation).toBe(ReverseSubtractEquation);
    expect(shapeMaterial?.blending).toBe(CustomBlending);
    expect(shapeMaterial?.blendSrc).toBe(DstColorFactor);
    expect(shapeMaterial?.blendDst).toBe(ZeroFactor);
  });

  test('aligns WebGL border fill depth to 0.285 matching WebGPU depth layers', async () => {
    const borderPreset = compileMilkdropPresetSource(
      `
ob_size=0.05
ob_r=1.0
ob_g=0.5
ob_b=0.2
ob_a=0.8
      `.trim(),
      { id: 'border-depth' },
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
      frameState: createMilkdropVM(borderPreset).step(makeSignals()),
      blendState: null,
    });

    const borders = drawnInstances(
      scene.children[0] as RenderTreeNode,
      60,
      'instanceInsets',
      ['instanceInsets'],
    );
    expect(borders).toHaveLength(1);
    expect(borders[0]?.instanceInsets?.[0]).toBeCloseTo(0.285, 6);
  });
});
