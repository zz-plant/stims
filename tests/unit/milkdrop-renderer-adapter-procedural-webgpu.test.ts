import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  Group,
  LineSegments,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { ADDITIVE_BLEND } from '../../src/js/milkdrop/renderer-adapter-shared.ts';
import { createWebGPUBatchingLayer } from '../../src/js/milkdrop/renderer-adapter-webgpu-batching.ts';
import {
  buildCustomWaveProgramWgslCode,
  buildMilkdropTransformWgslCode,
  MILKDROP_FIELD_WGSL_HELPERS_SOURCE,
} from '../../src/js/milkdrop/renderer-backends/webgpu-procedural-materials.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS } from '../../src/js/milkdrop/webgpu-optimization-flags.ts';
import {
  flattenRenderTree,
  getFloat32AttributeArray,
  getGeometryInstanceCount,
  isWebGPUSegmentBatchNode,
  makeSignals,
  type RenderTreeNode,
} from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

describe('milkdrop renderer adapter procedural WebGPU paths', () => {
  test('renders motion vector overlays as line objects', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Motion Vectors
motion_vectors=1
motion_vectors_x=5
motion_vectors_y=3
mv_a=0.25
per_pixel_1=zoom=1.08; rot=0.15; warp=0.3;
      `.trim(),
      { id: 'motion-vectors' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    expect(frameState.motionVectors.length).toBeGreaterThan(0);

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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const matchingMotionVectorMesh = flattenRenderTree(root).find(
      (child) =>
        isWebGPUSegmentBatchNode(child) &&
        getGeometryInstanceCount(child) === frameState.motionVectors.length,
    );

    expect(matchingMotionVectorMesh).toBeDefined();
  });

  test('renders mesh geometry directly on webgpu when per-pixel VM work is absent', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Mesh
mesh_density=14
zoom=1.12
rot=0.18
warp=0.22
warpanimspeed=1.4
      `.trim(),
      { id: 'procedural-mesh' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals());

    expect(frameState.mesh.positions).toHaveLength(0);
    expect(frameState.gpuGeometry.meshField).not.toBeNull();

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
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{ material?: unknown; geometry?: unknown }>;
    };
    const meshLines = root.children[1] as {
      material?: unknown;
      geometry?: unknown;
    };

    expect(meshLines.material).toBeInstanceOf(NodeMaterial);
    expect(meshLines.geometry).toBeDefined();
  });

  test('renders lowered per-pixel mesh programs directly on webgpu', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Mesh Per Pixel
mesh_density=10
per_pixel_1=q1=sin(time+x*2.5);
per_pixel_2=x=x+q1*0.04;
per_pixel_3=zoom=zoom+abs(y)*0.08;
      `.trim(),
      { id: 'procedural-mesh-per-pixel' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals({ time: 0.75 }));

    expect(frameState.mesh.positions).toHaveLength(0);
    expect(frameState.gpuGeometry.meshField?.program).not.toBeNull();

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
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{ material?: unknown }>;
    };
    const meshLines = root.children[1] as {
      material?: ShaderMaterial;
    };

    expect(meshLines.material).toBeInstanceOf(NodeMaterial);
    expect(meshLines.material?.userData.fieldProgramSignature).toBe(
      frameState.gpuGeometry.meshField?.program?.signature,
    );
  });

  test('normalizes lowered field shader centers after per-pixel programs run', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Mesh Center
mesh_density=10
per_pixel_1=cx=x;
per_pixel_2=cy=y;
per_pixel_3=sx=2;
      `.trim(),
      { id: 'procedural-mesh-center' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals({ time: 0.75 }));

    expect(frameState.gpuGeometry.meshField?.centerX).toBeCloseTo(0, 6);
    expect(frameState.gpuGeometry.meshField?.centerY).toBeCloseTo(0, 6);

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
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{ material?: unknown }>;
    };
    const meshLines = root.children[1] as {
      material?: ShaderMaterial;
    };

    expect(meshLines.material).toBeInstanceOf(NodeMaterial);

    // The NodeMaterial's shader text lives in wgslFn nodes rather than a
    // vertexShader string, so the center-normalization behavior is asserted
    // against the generated WGSL transform source directly.
    const transformWgsl = buildMilkdropTransformWgslCode(
      frameState.gpuGeometry.meshField?.program ?? null,
    );
    expect(transformWgsl).toContain(
      'var fieldCenterX = milkdropDenormalizeTransformCenterX(paramCenterX);',
    );
    expect(transformWgsl).toContain(
      'var fieldCenterY = milkdropDenormalizeTransformCenterY(paramCenterY);',
    );
    expect(transformWgsl).toContain(
      'let normalizedCenterX = milkdropNormalizeTransformCenterX(fieldCenterX);',
    );
    expect(transformWgsl).toContain(
      'let normalizedCenterY = milkdropNormalizeTransformCenterY(fieldCenterY);',
    );
    expect(MILKDROP_FIELD_WGSL_HELPERS_SOURCE).toContain(
      'return select(value, (value - 0.5) * 2.0, value >= 0.0 && value <= 1.0);',
    );
    expect(MILKDROP_FIELD_WGSL_HELPERS_SOURCE).toContain(
      'return select(value, (0.5 - value) * 2.0, value >= 0.0 && value <= 1.0);',
    );
    expect(transformWgsl).toContain(
      '(rendererFieldX - normalizedCenterX) * fieldScaleX',
    );
    expect(transformWgsl).toContain(
      '(rendererFieldY - normalizedCenterY) * fieldScaleY',
    );
  });

  test('binds high q registers and aspect builtins in generated transform WGSL', () => {
    const preset = compileMilkdropPresetSource(
      `
title=High Register Field
per_frame_1=q20=bass;
per_frame_2=q32=treb;
per_pixel_1=zoom=zoom+q20*0.01+q32*0.001+aspectx*0-aspecty*0+log10(rad+1);
      `.trim(),
      { id: 'high-register-field' },
    );
    const program =
      preset.ir.compatibility.gpuDescriptorPlans.webgpu.proceduralMesh
        ?.fieldProgram;
    expect(program).not.toBeNull();
    expect(program?.registerInputs).toEqual(['q20', 'q32']);

    const transformWgsl = buildMilkdropTransformWgslCode(program);
    // Slots are positional in the sorted registerInputs list: q20 first,
    // q32 second, both in the first packed vector.
    expect(transformWgsl).toContain('let fieldRegisterIn_q20 = registersA.x;');
    expect(transformWgsl).toContain('let fieldRegisterIn_q32 = registersA.y;');
    // Only ceil(2/4) = 1 register vector is declared as a parameter.
    expect(transformWgsl).toContain('registersA: vec4<f32>');
    expect(transformWgsl).not.toContain('registersB: vec4<f32>');
    expect(transformWgsl).toContain('signalAspectXValue');
    expect(transformWgsl).toContain('signalAspectYValue');
    // log10 lowers through the domain-guarded helper (tier-differential
    // convergence), not a raw WGSL log().
    expect(transformWgsl).toContain('milkdropLog10(');
  });

  test('lowers per-frame user variables as frame-constant register inputs', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Per Frame Var Bus
per_frame_1=mx=0.3+0.2*sin(time);
per_frame_2=wavescale=1.5+bass*0.1;
per_pixel_1=dx=(x-mx)*0.01*wavescale;
      `.trim(),
      { id: 'per-frame-var-bus' },
    );
    const program =
      preset.ir.compatibility.gpuDescriptorPlans.webgpu.proceduralMesh
        ?.fieldProgram;
    expect(program).not.toBeNull();
    expect(program?.registerInputs).toEqual(['mx', 'wavescale']);

    const transformWgsl = buildMilkdropTransformWgslCode(program);
    expect(transformWgsl).toContain('let fieldRegisterIn_mx = registersA.x;');
    expect(transformWgsl).toContain(
      'let fieldRegisterIn_wavescale = registersA.y;',
    );
    expect(transformWgsl).toContain('fieldRegisterIn_mx');
  });

  test("declares a custom wave's dx/dy/zoom locals in the point WGSL instead of writing mesh state", () => {
    // A per-point block that writes `dx` used to lower to an assignment of
    // `fieldTranslateX` — mesh-warp state the point function never declares —
    // so the WGSL module failed to parse and the wave's pipeline was never
    // created (31 bundled presets, 2026-09-15).
    const preset = compileMilkdropPresetSource(
      `
title=Wave Local Named Like Warp State
wavecode_0_enabled=1
wavecode_0_samples=64
wave_0_per_point1=dx=sin(sample*6.283)*0.1;
wave_0_per_point2=dy=cos(sample*6.283)*0.1;
wave_0_per_point3=zoom=1;
wave_0_per_point4=x=0.5+dx*zoom;
wave_0_per_point5=y=0.5+dy*zoom;
      `.trim(),
      { id: 'wave-local-named-like-warp-state' },
    );
    const wave =
      preset.ir.compatibility.gpuDescriptorPlans.webgpu.proceduralWaves.find(
        (entry) => entry.target === 'custom-wave',
      );
    const program = wave?.fieldProgram ?? null;
    expect(program).not.toBeNull();
    expect(program?.temporaries).toEqual(['dx', 'dy', 'zoom']);

    const pointWgsl = buildCustomWaveProgramWgslCode(
      program as NonNullable<typeof program>,
      'point',
    );
    for (const local of ['fieldTranslateX', 'fieldTranslateY', 'fieldZoom']) {
      expect(pointWgsl).toContain(`var ${local}: f32 = 0.0;`);
    }
  });

  test('binds viewport/mesh builtins and overwritten pi in transform WGSL', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Viewport Builtin Field
per_pixel_1=pi=3.14159;
per_pixel_2=dx=cos(x*pixelsx*0.001+pi)*0.01+sin(y*meshx)*0.001;
per_pixel_3=dy=sin(y*pixelsy*0.001)*0.01;
      `.trim(),
      { id: 'viewport-builtin-field' },
    );
    const program =
      preset.ir.compatibility.gpuDescriptorPlans.webgpu.proceduralMesh
        ?.fieldProgram;
    expect(program).not.toBeNull();
    expect(program?.temporaries).toContain('pi');

    const transformWgsl = buildMilkdropTransformWgslCode(program);
    expect(transformWgsl).toContain('signalPixelsXValue');
    expect(transformWgsl).toContain('signalPixelsYValue');
    expect(transformWgsl).toContain('fieldMeshSizeValue');
    // Overwritable pi: declared as a var initialised to the constant, and
    // reads reference the var, not an inlined literal.
    expect(transformWgsl).toContain('var field_pi: f32 = 3.141592653589793;');
    // Stores wrap in milkdropFinite — the per-statement clamp matching the
    // CPU JIT's `_v` clamp (tier-differential convergence).
    expect(transformWgsl).toContain('field_pi = milkdropFinite(3.14159);');
    expect(transformWgsl).toContain('+ field_pi)');
  });

  test('renders motion vectors directly on webgpu when per-pixel VM work is absent', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Motion Vectors
motion_vectors=1
motion_vectors_x=6
motion_vectors_y=4
mv_a=0.3
zoom=1.05
rot=0.12
warp=0.26
warpanimspeed=1.25
      `.trim(),
      { id: 'procedural-motion-vectors' },
    );

    const vm = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralMotionVectors: true,
    });
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals());

    expect(frameState.motionVectors).toHaveLength(0);
    expect(frameState.gpuGeometry.motionVectorField).not.toBeNull();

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
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{
        children?: Array<{ type?: string; material?: unknown }>;
      }>;
    };
    const motionVectorGroup = root.children?.[2] as {
      children: Array<{
        type?: string;
        visible?: boolean;
        material?: unknown;
        children?: Array<{ type?: string }>;
      }>;
    };
    const cpuMotionVectors = motionVectorGroup.children[0];
    const proceduralMotionVectors = motionVectorGroup.children[1] as {
      visible?: boolean;
    };

    expect(cpuMotionVectors?.children).toHaveLength(0);
    expect(proceduralMotionVectors).toBeInstanceOf(LineSegments);
    expect(motionVectorGroup.children[1]?.material).toBeDefined();
  });

  test('renders legacy motion-vector overlays directly on webgpu', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Legacy Motion Vector Overlay
motion_vectors=1
motion_vectors_x=6
motion_vectors_y=4
mv_l=0.2
zoom=1.05
rot=0.12
warp=0.26
warpanimspeed=1.25
      `.trim(),
      { id: 'legacy-motion-vector-overlay' },
    );

    const vm = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralMotionVectors: true,
    });
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals());

    expect(frameState.motionVectors).toHaveLength(0);
    expect(frameState.gpuGeometry.motionVectorField?.legacyControls).toBe(true);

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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const motionVectorGroup = root.children?.[2] as {
      children: Array<{
        type?: string;
        visible?: boolean;
      }>;
    };

    const cpuMotionVectors = motionVectorGroup.children[0] as {
      children?: Array<unknown>;
    };
    const proceduralMotionVectors = motionVectorGroup.children[1] as {
      visible?: boolean;
      material?: unknown;
    };

    expect(cpuMotionVectors.children).toHaveLength(0);
    expect(proceduralMotionVectors.material).toBeDefined();
  });

  test('renders waveform-driven main wave on webgpu line-wave presets', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Wave Renderer
wave_mode=5
wave_usedots=0
wave_scale=1.2
wave_mystery=0.35
wave_x=0.58
wave_y=0.42
mesh_density=16
      `.trim(),
      { id: 'procedural-wave-renderer' },
    );

    const webgpuCpuFallbackFlags = {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralMainWave: false,
    };
    const vm = createMilkdropVM(preset, webgpuCpuFallbackFlags);
    vm.setRenderBackend('webgpu');
    const firstFrame = vm.step(makeSignals());
    const secondSignals = makeSignals();
    secondSignals.frame = 2;
    secondSignals.time = 0.3;
    const secondFrame = vm.step(secondSignals);

    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      backend: 'webgpu',
      webgpuOptimizationFlags: webgpuCpuFallbackFlags,
    });

    adapter.attach();
    adapter.render({
      frameState: firstFrame,
      blendState: null,
    });
    adapter.render({
      frameState: secondFrame,
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const batchedSegmentMeshes = flattenRenderTree(root).filter(
      isWebGPUSegmentBatchNode,
    );

    expect(firstFrame.gpuGeometry.mainWave).toBeNull();
    const populatedSegmentMeshes = batchedSegmentMeshes.filter(
      (mesh) => (getGeometryInstanceCount(mesh) ?? 0) > 0,
    );

    expect(populatedSegmentMeshes.length).toBeGreaterThan(0);
    populatedSegmentMeshes.forEach((mesh) => {
      expect(mesh.material).toBeInstanceOf(ShaderMaterial);
      expect(getGeometryInstanceCount(mesh) ?? 0).toBeGreaterThan(0);
    });
  });

  test('closes manually closed batched main waves on webgpu', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Closed Batched Wave
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.9
bModWaveAlphaByVolume=1
modwavealphastart=0.2
modwavealphaend=0.6
      `.trim(),
      { id: 'closed-batched-wave' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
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
      blendState: null,
    });

    const expectedSegmentCount = frameState.mainWave.positions.length / 3;
    const root = scene.children[0] as RenderTreeNode;
    const segmentCounts = flattenRenderTree(root)
      .filter(isWebGPUSegmentBatchNode)
      .map((child) => getGeometryInstanceCount(child) ?? 0);

    expect(frameState.mainWave.closed).toBe(true);
    expect(segmentCounts).toContain(expectedSegmentCount);
  });

  test.each(['webgl', 'webgpu'] as const)(
    'draws only the current main wave on %s, never earlier frames',
    async (backend) => {
      // MilkDrop draws a frame's wave once; it lingers only because the
      // feedback buffer decays. Redrawing earlier frames' waves on top (Stims
      // drew five, at full alpha) multiplies the light a feedback preset takes
      // in and pushes it to white.
      const preset = compileMilkdropPresetSource(
        `
title=Single Main Wave
wave_mode=0
wave_usedots=0
      `.trim(),
        { id: 'single-main-wave' },
      );
      const vm = createMilkdropVM(preset);
      const scene = new Scene();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
      const adapter =
        backend === 'webgpu'
          ? await createMilkdropRendererAdapter({ scene, camera, backend })
          : createMilkdropRendererAdapter({ scene, camera, backend });
      adapter.attach();

      let frameState = vm.step(makeSignals());
      adapter.render({ frameState, blendState: null });
      for (let frame = 2; frame <= 8; frame += 1) {
        frameState = vm.step(makeSignals({ frame, time: frame / 60 }));
        adapter.render({ frameState, blendState: null });
      }

      const root = scene.children[0] as RenderTreeNode;
      const drawnSegments = flattenRenderTree(root)
        .filter(
          (node) => isWebGPUSegmentBatchNode(node) && node.visible !== false,
        )
        .reduce(
          (total, node) => total + (getGeometryInstanceCount(node) ?? 0),
          0,
        );

      expect(frameState.mainWave.closed).toBe(true);
      expect(drawnSegments).toBe(frameState.mainWave.positions.length / 3);
    },
  );

  test('uploads compact line and control attributes for batched webgpu waves', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Compact Batched Wave Upload
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.7
      `.trim(),
      { id: 'compact-batched-wave-upload' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveMesh = flattenRenderTree(root).find(
      (child) =>
        isWebGPUSegmentBatchNode(child) &&
        getGeometryInstanceCount(child) ===
          frameState.mainWave.positions.length / 3,
    );
    const lineArray = getFloat32AttributeArray(waveMesh, 'instanceLine');
    const controlArray = getFloat32AttributeArray(waveMesh, 'instanceControl');
    const colorArray = getFloat32AttributeArray(waveMesh, 'instanceColorAlpha');
    const positions = frameState.mainWave.positions;

    expect(lineArray?.slice(0, 4)).toEqual(
      Float32Array.from([
        positions[0] ?? 0,
        positions[1] ?? 0,
        (positions[3] ?? 0) - (positions[0] ?? 0),
        (positions[4] ?? 0) - (positions[1] ?? 0),
      ]),
    );
    expect(controlArray?.slice(0, 3)).toEqual(
      Float32Array.from([
        positions[2] ?? 0.24,
        positions[5] ?? 0.24,
        0.0025 * Math.max(1, frameState.mainWave.thickness) * 0.5,
      ]),
    );
    expect(colorArray?.slice(0, 4)).toEqual(
      Float32Array.from([
        frameState.mainWave.color.r,
        frameState.mainWave.color.g,
        frameState.mainWave.color.b,
        frameState.mainWave.alpha,
      ]),
    );
  });

  test('preserves per-point depth across compact WebGPU wave uploads', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Compact Wave Depth
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.7
      `.trim(),
      { id: 'compact-wave-depth' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const positions = frameState.mainWave.positions;
    const segmentIndex = Array.from(
      { length: Math.max(0, positions.length / 3 - 1) },
      (_, index) => index,
    ).find((index) => {
      const startZ = positions[index * 3 + 2] ?? 0;
      const endZ = positions[index * 3 + 5] ?? 0;
      return Math.abs(endZ - startZ) > 1e-6;
    });

    expect(segmentIndex).toBeDefined();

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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveMesh = flattenRenderTree(root).find(
      (child) =>
        isWebGPUSegmentBatchNode(child) &&
        getGeometryInstanceCount(child) ===
          frameState.mainWave.positions.length / 3,
    );
    const controlArray = getFloat32AttributeArray(waveMesh, 'instanceControl');
    const controlOffset = (segmentIndex ?? 0) * 3;

    expect(controlArray?.slice(controlOffset, controlOffset + 3)).toEqual(
      Float32Array.from([
        positions[(segmentIndex ?? 0) * 3 + 2] ?? 0.24,
        positions[(segmentIndex ?? 0) * 3 + 5] ?? 0.24,
        0.0025 * Math.max(1, frameState.mainWave.thickness) * 0.5,
      ]),
    );
  });

  test('uploads adjacency-aware join metadata for closed WebGPU waves', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Closed Join Metadata
wave_mode=0
wave_usedots=0
wave_additive=0
wave_a=0.7
      `.trim(),
      { id: 'closed-join-metadata' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const waveMesh = flattenRenderTree(root).find(
      (child) =>
        isWebGPUSegmentBatchNode(child) &&
        getGeometryInstanceCount(child) ===
          frameState.mainWave.positions.length / 3,
    );
    const joinArray = Array.from(
      getFloat32AttributeArray(waveMesh, 'instanceJoin') ?? [],
    );

    expect(frameState.mainWave.closed).toBe(true);
    expect(
      joinArray.some((value, index) => index % 4 < 2 && value > 1.01),
    ).toBe(true);
    expect(
      joinArray.every((value, index) =>
        index % 4 < 2 ? value >= 1 : value === 0,
      ),
    ).toBe(true);
  });

  test('keeps additive wave materials transparent at full alpha', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Additive Wave Alpha
wave_mode=0
wave_usedots=0
wave_additive=1
wave_a=1.4
bModWaveAlphaByVolume=1
modwavealphastart=0.1
modwavealphaend=0.4
      `.trim(),
      { id: 'additive-wave-alpha' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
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
      blendState: null,
    });

    const root = scene.children[0] as RenderTreeNode;
    const additiveWaveMesh = flattenRenderTree(root).find(
      (child) =>
        isWebGPUSegmentBatchNode(child) &&
        child.material instanceof ShaderMaterial &&
        child.material.blending === ADDITIVE_BLEND.blending,
    );

    expect(additiveWaveMesh?.material).toBeInstanceOf(ShaderMaterial);
    expect(
      (additiveWaveMesh?.material as ShaderMaterial | undefined)?.transparent,
    ).toBe(true);
    // wave_a 1.4 clamps to 1, as MilkDrop and Butterchurn clamp it.
    expect(frameState.mainWave.alpha).toBe(1);
  });

  test('renders custom waves directly on webgpu-safe custom waves', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Procedural Custom Wave Renderer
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
wavecode_0_a=0.35
wave_0_per_point1=x = x + value1 * 0.1;
wave_0_per_point2=y = y + sin(sample * pi) * 0.05;
      `.trim(),
      { id: 'procedural-custom-wave-renderer' },
    );

    const vm = createMilkdropVM(preset);
    vm.setRenderBackend('webgpu');
    const frameState = vm.step(makeSignals());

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
      blendState: null,
    });

    const root = scene.children[0] as {
      children: Array<{ children?: Array<{ material?: unknown }> }>;
    };
    const renderedWaveChildren = root.children.flatMap(
      (group) => group.children ?? [],
    );

    expect(frameState.gpuGeometry.customWaves).toHaveLength(1);
    expect(renderedWaveChildren.length).toBeGreaterThan(0);
    expect(frameState.gpuGeometry.customWaves[0]?.thickness).toBe(1);
    expect(frameState.gpuGeometry.customWaves[0]?.fieldProgram).not.toBeNull();
  });

  test('builds thick custom waves with per-point code on the CPU', () => {
    // The field program's line is one pixel wide, so a thick wave drew at a
    // quarter of its brightness.
    const compile = (thick: number) =>
      compileMilkdropPresetSource(
        [
          'title=Thick Custom Wave',
          'wavecode_0_enabled=1',
          'wavecode_0_samples=40',
          `wavecode_0_thick=${thick}`,
          'wave_0_per_point1=x = x + value1 * 0.1;',
        ].join('\n'),
        { id: `thick-custom-wave-${thick}` },
      );
    const [thin, thick] = [0, 1].map((value) => {
      const vm = createMilkdropVM(compile(value));
      vm.setRenderBackend('webgpu');
      return vm.step(makeSignals());
    });

    expect(thin?.gpuGeometry.customWaves).toHaveLength(1);
    expect(thick?.gpuGeometry.customWaves).toHaveLength(0);
    expect(thick?.customWaves[0]?.proceduralBacked).toBe(false);
    expect(thick?.customWaves[0]?.thickness).toBe(2);
    expect(thick?.customWaves[0]?.positions.length).toBe(40 * 3);
  });

  test('falls back from the WebGPU custom-wave batcher when a field program is present', () => {
    const batcher = createWebGPUBatchingLayer();
    const root = new Group();
    const targetGroup = new Group();
    batcher.attach(root);

    const rendered = batcher.renderProceduralCustomWaveGroup?.(targetGroup, [
      {
        samples: [0.2, 0.4, 0.6],
        sampleValues2: [0.1, 0.3, 0.5],
        spectrum: false,
        centerX: 0,
        centerY: 0,
        scaling: 1,
        mystery: 0,
        time: 0,
        fieldProgram: {
          kind: 'gpu-field-program',
          statements: [
            { target: 'x', expression: { type: 'literal', value: 0 } },
          ],
          temporaries: [],
          registerInputs: [],
          signature: 'field-program',
        },
        color: { r: 1, g: 1, b: 1, a: 1 },
        alpha: 1,
        additive: false,
        thickness: 1,
      },
    ]);

    expect(rendered).toBe(false);
    batcher.dispose();
  });
});
