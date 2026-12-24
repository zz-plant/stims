import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS } from '../../src/js/milkdrop/webgpu-optimization-flags.ts';
import { makeSignals } from '../fixtures/milkdrop-vm-fixtures.ts';

test('does not allocate GPU VM buffers while compute execution is disabled', () => {
  const preset = compileMilkdropPresetSource('title=CPU VM', { id: 'cpu-vm' });
  const vm = createMilkdropVM(preset, {
    ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
    gpuComputeVM: false,
  });
  let bufferAllocations = 0;
  vm.setGpuDevice({
    createBuffer() {
      bufferAllocations += 1;
      return {};
    },
  } as unknown as GPUDevice);

  expect(bufferAllocations).toBe(0);
});

describe('milkdrop vm', () => {
  test('defers variable snapshot construction until the frame state is read', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Lazy Snapshot
per_frame_1=q1=q1+1;
      `.trim(),
      { id: 'lazy-snapshot' },
    );

    const vm = createMilkdropVM(preset);
    let snapshotCalls = 0;
    const originalGetStateSnapshot = vm.getStateSnapshot.bind(vm);
    vm.getStateSnapshot = () => {
      snapshotCalls += 1;
      return originalGetStateSnapshot();
    };

    const frameState = vm.step(makeSignals({ frame: 1 }));
    expect(snapshotCalls).toBe(0);

    // Single-variable reads resolve lazily without building a snapshot.
    expect(frameState.variables.q1).toBeCloseTo(1, 6);
    expect(snapshotCalls).toBe(0);

    // Enumeration is what forces the full snapshot, and only once.
    expect(Object.keys(frameState.variables)).toContain('q1');
    expect(snapshotCalls).toBe(1);

    expect(Object.keys(frameState.variables)).toContain('q1');
    expect(frameState.variables.q1).toBeCloseTo(1, 6);
    expect(snapshotCalls).toBe(1);
  });

  test('supports typed-array megabuf reads and writes across frames', () => {
    const preset = compileMilkdropPresetSource(`
[preset00]
title=megabuf
per_frame_1=megabuf(4)=megabuf(4)+bass
per_frame_2=q1=megabuf(4)
`);
    const vm = createMilkdropVM(preset);
    const first = vm.step(makeSignals({ frame: 1 }));

    expect(first.variables.q1).toBeGreaterThan(0);
    expect(
      vm.step(makeSignals({ frame: 2 })).variables.q1,
    ).toBeGreaterThanOrEqual(first.variables.q1);
  });

  test('exposes the live viewport aspect to VM equations', () => {
    const preset = compileMilkdropPresetSource(`
[preset00]
title=aspect
per_frame_1=q1=aspect
`);
    const vm = createMilkdropVM(preset);

    expect(
      vm.step(makeSignals({ frame: 1, aspect: 16 / 9 })).variables.q1,
    ).toBeCloseTo(16 / 9, 6);
  });

  test('exposes MilkDrop aspect, pixel, and mesh builtins to VM equations', () => {
    const preset = compileMilkdropPresetSource(`
[preset00]
title=viewport-builtins
mesh_density=24
per_frame_1=q1=aspectx
per_frame_2=q2=aspecty
per_frame_3=q3=pixelsx
per_frame_4=q4=pixelsy
per_frame_5=q5=meshx
per_frame_6=q6=meshy
`);
    const vm = createMilkdropVM(preset);

    const landscape = vm.step(
      makeSignals({ frame: 1, aspect: 16 / 9 }),
    ).variables;
    expect(landscape.q1).toBeCloseTo(1, 6);
    expect(landscape.q2).toBeCloseTo(16 / 9, 6);
    expect(landscape.q3).toBeGreaterThan(0);
    expect(landscape.q4).toBeGreaterThan(0);
    expect((landscape.q3 ?? 0) / (landscape.q4 ?? 1)).toBeCloseTo(16 / 9, 2);
    expect(landscape.q5).toBe(24);
    expect(landscape.q6).toBe(24);

    const portrait = vm.step(
      makeSignals({ frame: 2, aspect: 9 / 16 }),
    ).variables;
    expect(portrait.q1).toBeCloseTo(16 / 9, 6);
    expect(portrait.q2).toBeCloseTo(1, 6);
  });

  test('per-pixel rad and ang are fixed per vertex, measured from the screen centre in aspect space', () => {
    // MilkDrop and projectM precompute rad = hypot(x*aspectx, y*aspecty) and
    // ang = atan2(y*aspecty, x*aspectx) over the [-1,1] mesh (y up), once per
    // grid: moving cx/cy moves the zoom/rot centre, not rad or ang.
    const preset = compileMilkdropPresetSource(`
[preset00]
title=per-pixel-rad
mesh_density=24
per_frame_1=cx = 0.2; cy = 0.8; q1 = 0; q2 = 10; q3 = 0;
per_pixel_1=q1 = max(q1, rad); q2 = min(q2, rad);
per_pixel_2=q3 = if(above(x, 0.99)*below(y, 0.3), ang, q3);
`);
    const vm = createMilkdropVM(preset);

    const square = vm.step(makeSignals({ frame: 1, aspect: 1 })).variables;
    expect(square.q1).toBeCloseTo(Math.SQRT2, 5);
    // an even density has no vertex at the centre; the nearest sits half a cell off
    expect(square.q2).toBeCloseTo(Math.SQRT2 / 23, 5);
    // the top-right corner lies up and to the right of the centre
    expect(square.q3).toBeCloseTo(Math.PI / 4, 5);

    // landscape: y spans aspecty = 9/16 of the height in MilkDrop space
    const wide = vm.step(makeSignals({ frame: 2, aspect: 16 / 9 })).variables;
    expect(wide.q1).toBeCloseTo(Math.hypot(1, 9 / 16), 5);
    expect(wide.q3).toBeCloseTo(Math.atan2(9 / 16, 1), 5);
  });

  test('generates parity-oriented frame state with custom waves, shapes, borders, and post state', () => {
    const preset = compileMilkdropPresetSource(
      `
title=VM Smoke
bBrighten=1
ob_size=0.02
wavecode_0_enabled=1
wavecode_0_samples=48
wave_0_per_point1=y = y + sin(sample * pi * 4) * 0.08;
shapecode_0_enabled=1
shapecode_0_sides=7
shape_0_per_frame1=rad = 0.18 + bass_att * 0.04;
per_frame_1=q1 = q1 + 1; wave_a = min(1, wave_a + 0.1);
per_pixel_1=rot = rot + 0.001;
      `.trim(),
      { id: 'vm-smoke' },
    );

    const vm = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralMainWave: false,
    });
    const frameState = vm.step(makeSignals({ frame: 1 }));

    expect(frameState.presetId).toBe('vm-smoke');
    expect(frameState.title).toBe('VM Smoke');
    expect(frameState.mainWave.positions.length).toBeGreaterThan(0);
    expect(frameState.mainWave.positions.length % 3).toBe(0);
    expect(frameState.customWaves.length).toBe(1);
    expect(frameState.mesh.positions.length).toBeGreaterThan(0);
    expect(frameState.shapes.length).toBeGreaterThan(0);
    expect(frameState.borders.length).toBeGreaterThan(0);
    expect(frameState.post.brighten).toBe(true);
    expect(frameState.variables.q1).toBeCloseTo(1, 6);
  });

  test('does not inject Stims-only starter visuals into simple imported presets', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Border Only
fDecay=1
zoom=0
warp=1
ob_size=0.2
ob_r=0
ob_g=0
ob_b=0
ob_a=0
ib_size=0.1
ib_r=1
ib_g=0
ib_b=0
ib_a=1
      `.trim(),
      { id: 'border-only-import', origin: 'imported' },
    );

    const vm = createMilkdropVM(preset);
    const frameState = vm.step(makeSignals({ frame: 1 }));

    expect(frameState.shapes).toEqual([]);
    expect(frameState.post.videoEchoEnabled).toBe(false);
    expect(frameState.post.videoEchoAlpha).toBe(0);
    expect(frameState.borders).toHaveLength(2);
  });

  test('refreshes runtime signal lookups when the same signals object is reused', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Signal Refresh
per_frame_1=q1 = q1 + beat_pulse;
per_frame_2=wave_a = beat_pulse;
      `.trim(),
      { id: 'signal-refresh' },
    );

    const vm = createMilkdropVM(preset);
    const signals = makeSignals({ frame: 1, time: 0.1, beatPulse: 0.1 });

    const first = vm.step(signals);
    const firstQ1 = first.variables.q1;
    const firstAlpha = first.mainWave.alpha;

    signals.frame = 2;
    signals.time = 0.2;
    signals.beat = 0;
    signals.beatPulse = 0.35;
    signals.beat_pulse = 0.35;

    const second = vm.step(signals);

    expect(firstQ1).toBeCloseTo(0.1, 6);
    expect(second.variables.q1).toBeCloseTo(0.45, 6);
    expect(firstAlpha).toBeCloseTo(0.1, 6);
    expect(second.mainWave.alpha).toBeCloseTo(0.35, 6);
  });

  test('converts MilkDrop custom-wave per-point coordinates to renderer space', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Custom Wave Coordinate Conversion
wavecode_0_enabled=1
wavecode_0_samples=8
wave_0_per_point1=x=0.5;y=0.5;
      `.trim(),
      { id: 'custom-wave-coordinate-conversion' },
    );

    const frameState = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralCustomWaves: false,
    }).step(makeSignals({ frame: 1 }));
    const firstPoint = frameState.customWaves[0]?.positions;

    expect(firstPoint).toBeDefined();
    expect(firstPoint?.[0]).toBeCloseTo(0, 6);
    expect(firstPoint?.[1]).toBeCloseTo(0, 6);
    expect(firstPoint?.[0]).not.toBeCloseTo(0.5, 6);
    expect(firstPoint?.[1]).not.toBeCloseTo(0.5, 6);
  });

  test('converts bundled-style projected custom-wave coordinates to renderer space', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Custom Wave Projection Coordinate Conversion
wavecode_0_enabled=1
wavecode_0_samples=8
wave_0_per_point1=xp=0;yp=0;zp=1;
wave_0_per_point2=x=xp/zp+0.5;y=yp/zp+0.5;
      `.trim(),
      { id: 'custom-wave-projection-coordinate-conversion' },
    );

    const frameState = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralCustomWaves: false,
    }).step(makeSignals({ frame: 1 }));
    const firstPoint = frameState.customWaves[0]?.positions;

    expect(firstPoint).toBeDefined();
    expect(firstPoint?.[0]).toBeCloseTo(0, 6);
    expect(firstPoint?.[1]).toBeCloseTo(0, 6);
  });

  test('preserves 512-sample custom waves for imported projectM presets', () => {
    const preset = compileMilkdropPresetSource(
      `
title=High Sample Custom Wave
wavecode_0_enabled=1
wavecode_0_samples=512
wave_0_per_point1=x = sample * 2 - 1;
wave_0_per_point2=y = sin(sample * pi * 8) * 0.25;
      `.trim(),
      { id: 'high-sample-custom-wave' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.customWaves).toHaveLength(1);
    expect(frameState.customWaves[0]?.positions.length).toBe(512 * 3);
  });

  test('reserves 2048-sample custom waves for high-detail headroom', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Adaptive High Sample Custom Wave
wavecode_0_enabled=1
wavecode_0_samples=2048
wave_0_per_point1=x = sample * 2 - 1;
wave_0_per_point2=y = sin(sample * pi * 8) * 0.25;
      `.trim(),
      { id: 'adaptive-high-sample-custom-wave' },
    );
    const vm = createMilkdropVM(preset);

    const balanced = vm.step(makeSignals({ frame: 1 }));
    const balancedPositionCount = balanced.customWaves[0]?.positions.length;
    vm.setDetailScale(2);
    const highDetail = vm.step(makeSignals({ frame: 2 }));

    expect(balancedPositionCount).toBe(1024 * 3);
    expect(highDetail.customWaves[0]?.positions).toHaveLength(2048 * 3);
  });

  test('emits custom-wave per-point colors when points override frame color', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Per Point Color Custom Wave
wavecode_0_enabled=1
wavecode_0_samples=8
wavecode_0_r=0.25
wavecode_0_g=0.25
wavecode_0_b=0.25
wavecode_0_a=0.5
wave_0_per_point1=r = if(equal(sample, 0), 1, if(equal(sample, 1), 0, r));
wave_0_per_point2=g = if(equal(sample, 0), 0, if(equal(sample, 1), 1, g));
wave_0_per_point3=b = if(equal(sample, 0), 0, if(equal(sample, 1), 1, b));
      `.trim(),
      { id: 'per-point-color-custom-wave' },
    );

    const frameState = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralCustomWaves: false,
    }).step(makeSignals({ frame: 1 }));

    const customWave = frameState.customWaves[0];
    expect(customWave?.colors).toBeDefined();
    // RGBA quadruplets: the fourth slot carries the per-point alpha.
    expect(customWave?.colors).toHaveLength(8 * 4);
    expect(Array.from(customWave?.colors?.slice(0, 3) ?? [])).toEqual([
      1, 0, 0,
    ]);
    expect(Array.from(customWave?.colors?.slice(-4, -1) ?? [])).toEqual([
      0, 1, 1,
    ]);
    // Nothing wrote `a`, so every point holds the wave's own alpha, and the
    // renderer must not apply it a second time.
    expect(customWave?.colors?.[3]).toBeCloseTo(0.5, 6);
    expect(customWave?.perPointAlpha).toBe(true);
  });

  // 629 of the 2686 bundled presets write a per-point alpha. Dropping it drew
  // every point at full wave alpha, which over-injected the feedback loop.
  test('emits custom-wave per-point alpha when points override frame alpha', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Per Point Alpha Custom Wave
wavecode_0_enabled=1
wavecode_0_samples=8
wavecode_0_a=1
wave_0_per_point1=a = 0.25 + sample * 0.5;
      `.trim(),
      { id: 'per-point-alpha-custom-wave' },
    );

    const frameState = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralCustomWaves: false,
    }).step(makeSignals({ frame: 1 }));

    const customWave = frameState.customWaves[0];
    expect(customWave?.perPointAlpha).toBe(true);
    expect(customWave?.colors).toHaveLength(8 * 4);
    // sample runs 0 -> 1 across the wave, so alpha runs 0.25 -> 0.75.
    expect(customWave?.colors?.[3]).toBeCloseTo(0.25, 6);
    expect(customWave?.colors?.[8 * 4 - 1]).toBeCloseTo(0.75, 6);
  });

  test('normalizes legacy bUseDots custom-wave fields to dot draw mode', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Legacy Dot Custom Wave
wavecode_0_enabled=1
wavecode_0_bUseDots=1
wavecode_0_samples=16
wave_0_per_point1=x = sample * 2 - 1;
      `.trim(),
      { id: 'legacy-dot-custom-wave' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.customWaves).toHaveLength(1);
    expect(frameState.customWaves[0]?.drawMode).toBe('dots');
  });

  test('keeps custom-wave t registers local to each wave slot', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Wave Local T Registers
wavecode_0_enabled=1
wavecode_0_samples=8
wave_0_per_frame1=t1=0.1;
wave_0_per_point1=y=t1;
wavecode_1_enabled=1
wavecode_1_samples=8
wave_1_per_frame1=t1=0.4;
wave_1_per_point1=y=t1;
      `.trim(),
      { id: 'wave-local-t-registers' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.customWaves).toHaveLength(2);
    // y up: MilkDrop y 0.1 and 0.4 sit below centre
    expect(frameState.customWaves[0]?.positions[1]).toBeCloseTo(-0.8, 6);
    expect(frameState.customWaves[1]?.positions[1]).toBeCloseTo(-0.2, 6);
    expect(frameState.variables.t1).toBeCloseTo(0, 6);
  });

  test('does not leak arbitrary custom-wave point locals between wave slots', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Wave Point Local Isolation
wavecode_0_enabled=1
wavecode_0_samples=8
wave_0_per_point1=xp=999;
wave_0_per_point2=y=0.25;
wavecode_1_enabled=1
wavecode_1_samples=8
wave_1_per_point1=y=xp;
      `.trim(),
      { id: 'wave-point-local-isolation' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.customWaves).toHaveLength(2);
    expect(frameState.customWaves[0]?.positions[1]).toBeCloseTo(-0.5, 6);
    expect(frameState.customWaves[1]?.positions[1]).toBeCloseTo(-1, 6);
  });

  test('keeps shape texture-control locals and projectM instance aliases available at runtime', () => {
    const signals = makeSignals({ frame: 1 });
    const preset = compileMilkdropPresetSource(
      `
title=Shape Texture Runtime
shapecode_0_enabled=1
shapecode_0_sides=6
shapecode_0_textured=1
shapecode_0_tex_zoom=0.9
shapecode_0_tex_ang=0.25
shape_0_init1=ang=tex_ang+instance*0.1;
      `.trim(),
      { id: 'shape-texture-runtime' },
    );

    const frameState = createMilkdropVM(preset).step(signals);

    expect(preset.ir.compatibility.parity.missingAliasesOrFunctions).toEqual(
      [],
    );
    expect(frameState.compatibility.featureAnalysis.featuresUsed).toContain(
      'shape-texture-controls',
    );
    expect(frameState.shapes[0]).toMatchObject({
      sides: 6,
      textured: true,
      textureZoom: 0.9,
      textureAngle: 0.25,
    });
    expect(frameState.shapes[0]?.rotation).toBeCloseTo(0.25, 6);
  });

  test('runs custom shape per-frame code once per instance', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Instanced Shapes
shapecode_0_enabled=1
shapecode_0_num_inst=8
shapecode_0_sides=4
shapecode_0_rad=0.01
shape_0_per_frame1=x = instance / num_inst;
shape_0_per_frame2=y = 0.5;
      `.trim(),
      { id: 'instanced-shapes' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.shapes).toHaveLength(8);
    expect(frameState.shapes.map((shape) => shape.key)).toEqual([
      'shape_1_0',
      'shape_1_1',
      'shape_1_2',
      'shape_1_3',
      'shape_1_4',
      'shape_1_5',
      'shape_1_6',
      'shape_1_7',
    ]);
    // `x` is remapped from 0..1 preset space into -1..1 device space.
    expect(
      frameState.shapes.map((shape) => Number(shape.x.toFixed(3))),
    ).toEqual([-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75]);
    // Small radii must survive instead of being clamped up into blobs.
    expect(frameState.shapes[0]?.radius).toBeLessThan(0.02);
  });

  test('draws screen-covering shapes at their authored radius — dark hall-of-fame regression', () => {
    // A 0.9 cap shrank zylot's rad=3.97 black overlay until its opaque rim
    // sat on screen, and shrank the rad=1.53 textured copy with it.
    const preset = compileMilkdropPresetSource(
      readFileSync(
        'tests/fixtures/milkdrop/classic-no-post-fields.milk',
        'utf8',
      ),
      { id: 'classic-no-post-fields' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.shapes.map((shape) => shape.radius)).toEqual([
      expect.closeTo(3.971051, 5),
      expect.closeTo(1.527755, 5),
    ]);
  });

  test('keeps a single draw for shapes that do not request instances', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Single Shape
shapecode_0_enabled=1
shapecode_0_sides=5
shape_0_per_frame1=rad = 0.2;
      `.trim(),
      { id: 'single-shape' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.shapes).toHaveLength(1);
    expect(frameState.shapes[0]?.key).toBe('shape_1');
  });

  test('supports bundled preset legacy audio aliases at compile time and runtime', () => {
    const signals = makeSignals({ frame: 1 });
    const preset = compileMilkdropPresetSource(
      `
title=Legacy Audio Aliases
per_frame_1=volume = 0.3*(bass+mid+att)
per_frame_2=v = med + med_att
      `.trim(),
      { id: 'legacy-audio-aliases' },
    );

    const frameState = createMilkdropVM(preset).step(signals);

    expect(preset.ir.compatibility.parity.missingAliasesOrFunctions).toEqual(
      [],
    );
    expect(frameState.variables.volume).toBeCloseTo(
      0.3 * (signals.bass + signals.mid + signals.treb),
      6,
    );
    expect(frameState.variables.v).toBeCloseTo(
      signals.mid + signals.mid_att,
      6,
    );
  });

  test('treats a legacy audio alias the preset assigns as its own variable', () => {
    // MilkDrop has no med/att/med_att signals; a preset that assigns one owns
    // it, starting at 0 (shifter-swarm and zylot-star-ornament zero them in
    // per_frame_init and read them every frame).
    const signals = makeSignals({ frame: 1 });
    const preset = compileMilkdropPresetSource(
      `
title=Owned Legacy Aliases
per_frame_init_1=att = 0;
per_frame_1=v = att;
per_frame_2=med = med + 1;
per_frame_3=w = med_att;
      `.trim(),
      { id: 'owned-legacy-aliases' },
    );
    const vm = createMilkdropVM(preset);
    vm.step(signals);
    vm.step(makeSignals({ frame: 2 }));
    const frameState = vm.step(makeSignals({ frame: 3 }));

    expect(frameState.variables.v).toBe(0);
    // Persists across frames like any user variable, instead of restarting
    // from mid each frame.
    expect(frameState.variables.med).toBe(3);
    // Not assigned anywhere, so the alias still applies.
    expect(frameState.variables.w).toBeCloseTo(signals.mid_att, 6);
  });

  test('starts a custom wave per-point legacy alias local at 0', () => {
    // shifter-spectro's `med = if((it+1)%2,med,1-med)` alternates from 0;
    // seeded from mid (~0.5) it collapsed to a constant 0.5.
    const preset = compileMilkdropPresetSource(
      `
title=Per Point Med Local
wavecode_0_enabled=1
wavecode_0_samples=8
wave_0_per_point1=med = 1 - med;
wave_0_per_point2=r = med;
      `.trim(),
      { id: 'per-point-med-local' },
    );

    const frameState = createMilkdropVM(preset, {
      ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
      proceduralCustomWaves: false,
    }).step(makeSignals({ frame: 1 }));

    const colors = frameState.customWaves[0]?.colors;
    expect(colors).toHaveLength(8 * 4);
    const reds = Array.from({ length: 8 }, (_, point) => colors?.[point * 4]);
    expect(reds).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
  });

  test('seeds legacy basstime as a projectM global for orb-radiation style usage', () => {
    const signals = makeSignals({ frame: 1 });
    const preset = compileMilkdropPresetSource(
      `
title=Basstime Legacy Global
per_frame_1=diff = 2
per_frame_2=state = 0
per_frame_3=xs = xs + equal(state,0)*cos(basstime*1.2)*diff
per_frame_4=q1 = basstime
per_frame_5=basstime = basstime + bass_att*0.03
      `.trim(),
      { id: 'basstime-legacy-global' },
    );

    const frameState = createMilkdropVM(preset).step(signals);

    expect(preset.ir.compatibility.parity.missingAliasesOrFunctions).toEqual(
      [],
    );
    expect(frameState.variables.xs).toBeCloseTo(2, 6);
    expect(frameState.variables.q1).toBeCloseTo(0, 6);
    expect(frameState.variables.basstime).toBeCloseTo(
      signals.bass_att * 0.03,
      6,
    );
  });

  test('applies wave_brighten normalization and gamma-adjusted post state', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Wave Brighten
wave_r=0.2
wave_g=0.4
wave_b=0.6
wave_brighten=1
fGammaAdj=1.75
      `.trim(),
      { id: 'wave-brighten' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.mainWave.color.r).toBeCloseTo(1 / 3, 5);
    expect(frameState.mainWave.color.g).toBeCloseTo(2 / 3, 5);
    expect(frameState.mainWave.color.b).toBeCloseTo(1, 5);
    expect(frameState.post.gammaAdj).toBeCloseTo(1.75, 6);
  });

  test('applies Rovastar feedback aliases to runtime post visuals', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Rovastar Feedback Aliases VM
bTexWrap=1
bDarkenCenter=1
      `.trim(),
      { id: 'rovastar-feedback-aliases-vm' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals({ frame: 1 }));

    expect(frameState.post.textureWrap).toBe(true);
    expect(frameState.post.darkenCenter).toBe(true);
    expect(frameState.variables.texture_wrap).toBeCloseTo(1, 6);
    expect(frameState.variables.darken_center).toBeCloseTo(1, 6);
    expect(frameState.variables.btexwrap).toBeUndefined();
    expect(frameState.variables.bdarkencenter).toBeUndefined();
  });

  test.each([
    ['init', 'init_1=echo_orient=3;'],
    ['per-frame', 'per_frame_1=echo_orient=3;'],
  ])(
    'applies echo_orient program aliases to runtime post state in %s programs',
    (_label, programLine) => {
      const preset = compileMilkdropPresetSource(
        `
title=Echo Orientation VM Alias
video_echo=1
${programLine}
        `.trim(),
        { id: 'echo-orientation-vm-alias' },
      );

      const frameState = createMilkdropVM(preset).step(
        makeSignals({ frame: 1 }),
      );

      expect(frameState.post.videoEchoEnabled).toBe(true);
      expect(frameState.post.videoEchoOrientation).toBe(3);
      expect(frameState.variables.video_echo_orientation).toBeCloseTo(3, 6);
      expect(frameState.variables.echo_orient).toBeUndefined();
    },
  );

  test.each([
    ['init', 'init_1=echo_orient=echo_orient+1; q1=echo_orient;'],
    ['per-frame', 'per_frame_1=echo_orient=echo_orient+1; q1=echo_orient;'],
  ])(
    'keeps echo_orient self-references and follow-up reads normalized in %s programs',
    (_label, programLine) => {
      const preset = compileMilkdropPresetSource(
        `
title=Echo Orientation VM Self Reference
video_echo=1
video_echo_orientation=2
${programLine}
        `.trim(),
        { id: 'echo-orientation-vm-self-reference' },
      );

      const frameState = createMilkdropVM(preset).step(
        makeSignals({ frame: 1 }),
      );

      expect(frameState.post.videoEchoOrientation).toBe(3);
      expect(frameState.variables.video_echo_orientation).toBeCloseTo(3, 6);
      expect(frameState.variables.q1).toBeCloseTo(3, 6);
      expect(frameState.variables.echo_orient).toBeUndefined();
    },
  );
});

describe('milkdrop vm live field updates', () => {
  test('setField applies a built-in immediately and it survives per-frame reload', () => {
    const preset = compileMilkdropPresetSource('title=Live Builtin', {
      id: 'live-builtin',
    });
    const vm = createMilkdropVM(preset);

    vm.setField('zoom', 1.5);
    expect(vm.getStateSnapshot().zoom).toBeCloseTo(1.5, 6);

    // Per-frame reload resets built-ins to their base; the live value was
    // written into the base too, so it must survive a step.
    vm.step(makeSignals({ frame: 1 }));
    expect(vm.getStateSnapshot().zoom).toBeCloseTo(1.5, 6);
  });

  test('setField writes aliased spellings to the canonical field', () => {
    const preset = compileMilkdropPresetSource('title=Live Alias', {
      id: 'live-alias',
    });
    const vm = createMilkdropVM(preset);

    vm.setField('fZoom', 2.0);
    expect(vm.getStateSnapshot().zoom).toBeCloseTo(2.0, 6);
  });

  test('setField persists a user variable across frames without a recompile', () => {
    const preset = compileMilkdropPresetSource('title=Live User Var', {
      id: 'live-user-var',
    });
    const vm = createMilkdropVM(preset);

    vm.setField('q1', 0.42);
    vm.step(makeSignals({ frame: 1 }));
    expect(vm.getStateSnapshot().q1).toBeCloseTo(0.42, 6);
  });
});

describe('handing a running preset off for a live crossfade', () => {
  // Everything here accumulates frame to frame — q registers, megabuf, the
  // RNG, wave and shape locals — so state lost or shared in the hand-off
  // shows up as a diverged frame rather than passing by coincidence.
  const outgoing = compileMilkdropPresetSource(
    `
title=Outgoing
wavecode_0_enabled=1
wavecode_0_samples=32
wave_0_per_frame1=t1 = t1 + 0.1;
wave_0_per_point1=y = y + sin(sample * pi * 4 + t1) * 0.08;
shapecode_0_enabled=1
shapecode_0_sides=5
shape_0_per_frame1=ang = ang + 0.05 * bass; rad = 0.1 + 0.05 * sin(q1);
per_frame_1=q1 = q1 + bass; megabuf(7) = megabuf(7) + 1; q2 = megabuf(7);
per_frame_2=q3 = rand(1000); zoom = 1 + 0.01 * sin(q1);
    `.trim(),
    { id: 'handoff-outgoing' },
  );
  const incoming = compileMilkdropPresetSource(
    `
title=Incoming
wavecode_0_enabled=1
wavecode_0_samples=16
wave_0_per_point1=x = x + cos(sample * pi * 2) * 0.05;
per_frame_1=q1 = q1 - treb; megabuf(7) = megabuf(7) + 5; q2 = megabuf(7);
per_frame_2=q3 = rand(10); rot = 0.01 * q1;
    `.trim(),
    { id: 'handoff-incoming' },
  );
  const flags = {
    ...DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
    proceduralMainWave: false,
  };

  // Frame states point into buffers the VM reuses, so copy what matters
  // before anything else steps.
  const fingerprint = (
    vm: ReturnType<typeof createMilkdropVM>,
    frame: ReturnType<ReturnType<typeof createMilkdropVM>['step']>,
  ) => ({
    state: vm.getStateSnapshot(),
    q1: frame.variables.q1,
    mainWave: Array.from(frame.mainWave.positions),
    customWaves: frame.customWaves.map((wave) => Array.from(wave.positions)),
    shapes: JSON.parse(JSON.stringify(frame.shapes)),
    mesh: Array.from(frame.mesh.positions),
  });

  const run = (
    vm: ReturnType<typeof createMilkdropVM>,
    from: number,
    to: number,
  ) => {
    for (let frame = from; frame <= to; frame += 1) {
      vm.step(makeSignals({ frame, frequencyValue: 100 + frame }));
    }
  };

  test('the outgoing preset carries on exactly where it was', () => {
    const reference = createMilkdropVM(outgoing, flags);
    const host = createMilkdropVM(outgoing, flags);
    run(reference, 1, 20);
    run(host, 1, 20);

    const handedOff = host.handOffRunningPreset(incoming);

    for (let frame = 21; frame <= 40; frame += 1) {
      const signals = makeSignals({ frame, frequencyValue: 100 + frame });
      // Alternate which deck steps first: module-level scratch shared
      // between VMs would make the order matter.
      if (frame % 2 === 0) host.step(signals);
      const actual = fingerprint(handedOff, handedOff.step(signals));
      if (frame % 2 === 1) host.step(signals);
      expect(actual).toEqual(fingerprint(reference, reference.step(signals)));
    }
  });

  test('the host starts the incoming preset from a clean init', () => {
    const fresh = createMilkdropVM(incoming, flags);
    const host = createMilkdropVM(outgoing, flags);
    run(host, 1, 20);

    const handedOff = host.handOffRunningPreset(incoming);

    for (let frame = 21; frame <= 40; frame += 1) {
      const signals = makeSignals({ frame, frequencyValue: 100 + frame });
      handedOff.step(signals);
      expect(fingerprint(host, host.step(signals))).toEqual(
        fingerprint(fresh, fresh.step(signals)),
      );
    }
  });

  test('each VM reports its own preset after the hand-off', () => {
    const host = createMilkdropVM(outgoing, flags);
    run(host, 1, 5);
    const handedOff = host.handOffRunningPreset(incoming);
    const signals = makeSignals({ frame: 6 });

    expect(handedOff.step(signals).presetId).toBe('handoff-outgoing');
    expect(host.step(signals).presetId).toBe('handoff-incoming');
    expect(handedOff.getStateSnapshot().q2).toBe(6);
    expect(host.getStateSnapshot().q2).toBe(5);
  });
});
