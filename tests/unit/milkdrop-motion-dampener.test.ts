import { describe, expect, spyOn, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { predictabilitySmoothingAlpha } from '../../src/js/core/services/sensory-translation.ts';
import {
  applyBreathingExpansion,
  applyMotionDampening,
  applyPredictabilitySmoothing,
} from '../../src/js/milkdrop/runtime/motion-dampener.ts';
import type {
  MilkdropFrameState,
  MilkdropRuntimeSignals,
} from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

/**
 * Only the seams the dampener touches, at values well away from identity so
 * every assertion has room to move. `variables` is a Proxy with no set trap,
 * as the VM's is — a write to it must not be what the dampener relies on.
 */
function buildFrameState(
  variables: Record<string, number> = new Proxy(
    {
      zoom: 1.5,
      rot: 0.4,
      dx: 0.2,
      dy: -0.1,
      warp: 0.8,
      sx: 1.2,
      cx: 0.3,
      q1: 7,
    },
    { set: () => true },
  ),
): MilkdropFrameState {
  // A 2x2 lattice whose every vertex has been pushed away from its source.
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
  const positions = new Float32Array([
    -0.5, -0.5, 0.5, -0.9, -0.9, 0.5, 0.2, 0.2,
  ]);
  return {
    warpField: { density: 2, positions, uvs, indices: new Uint32Array(6) },
    post: {
      warp: 0.6,
      shaderControls: {
        zoom: 1.4,
        rotation: 0.5,
        offsetX: 0.25,
        offsetY: -0.25,
        warpScale: 1,
      },
    },
    variables,
    gpuGeometry: {
      mainWave: null,
      customWaves: [],
      meshField: {
        density: 12,
        zoom: 1.5,
        zoomExponent: 1.3,
        rotation: 0.4,
        warp: 0.8,
        warpAnimSpeed: 1,
        centerX: 0.5,
        centerY: 0.5,
        scaleX: 1.2,
        scaleY: 0.8,
        translateX: 0.2,
        translateY: -0.1,
      },
      motionVectorField: {
        zoom: 1.5,
        zoomExponent: 1,
        rotation: 0.4,
        warp: 0,
        warpAnimSpeed: 1,
        centerX: 0.5,
        centerY: 0.5,
        scaleX: 1,
        scaleY: 1,
        translateX: 0.2,
        translateY: 0,
      },
    },
  } as unknown as MilkdropFrameState;
}

describe('applyMotionDampening', () => {
  test('a scale of 1 returns the frame untouched', () => {
    const frameState = buildFrameState();
    const before = JSON.stringify(frameState.gpuGeometry.meshField);
    const result = applyMotionDampening(frameState, 1);
    expect(result).toBe(frameState);
    expect(JSON.stringify(frameState.gpuGeometry.meshField)).toBe(before);
    expect(frameState.variables.zoom).toBe(1.5);
    expect(frameState.warpField?.positions[0]).toBe(-0.5);
  });

  test('a scale of 0 rests every transform at identity', () => {
    const frameState = applyMotionDampening(buildFrameState(), 0);
    const mesh = frameState.gpuGeometry.meshField;
    expect(mesh).toMatchObject({
      zoom: 1,
      zoomExponent: 1,
      rotation: 0,
      warp: 0,
      scaleX: 1,
      scaleY: 1,
      translateX: 0,
      translateY: 0,
    });
    expect(frameState.gpuGeometry.motionVectorField).toMatchObject({
      zoom: 1,
      rotation: 0,
      translateX: 0,
    });
    expect(frameState.post.warp).toBe(0);
    expect(frameState.post.shaderControls).toMatchObject({
      zoom: 1,
      rotation: 0,
      offsetX: 0,
      offsetY: 0,
      warpScale: 0,
    });
    // Every warp-field vertex now samples itself: position == lattice.
    const { positions, uvs } = frameState.warpField ?? {
      positions: new Float32Array(),
      uvs: new Float32Array(),
    };
    for (let index = 0; index < positions.length; index += 1) {
      expect(positions[index]).toBeCloseTo((uvs[index] ?? 0) * 2 - 1, 6);
    }
  });

  test('a partial scale moves each value proportionally toward identity', () => {
    const frameState = applyMotionDampening(buildFrameState(), 0.5);
    const mesh = frameState.gpuGeometry.meshField;
    expect(mesh?.zoom).toBeCloseTo(1.25, 6);
    expect(mesh?.rotation).toBeCloseTo(0.2, 6);
    expect(mesh?.scaleY).toBeCloseTo(0.9, 6);
    expect(mesh?.translateX).toBeCloseTo(0.1, 6);
    expect(frameState.post.shaderControls.zoom).toBeCloseTo(1.2, 6);
    expect(frameState.post.shaderControls.offsetY).toBeCloseTo(-0.125, 6);
    // Vertex 0: lattice -1, pushed to -0.5, halfway back is -0.75.
    expect(frameState.warpField?.positions[0]).toBeCloseTo(-0.75, 6);
  });

  test('overlays the read-only variable proxy instead of writing to it', () => {
    const frameState = applyMotionDampening(buildFrameState(), 0);
    expect(frameState.variables.zoom).toBe(1);
    expect(frameState.variables.rot).toBe(0);
    expect(frameState.variables.dx).toBe(0);
    expect(frameState.variables.sx).toBe(1);
    // Not motion: centres and registers pass through.
    expect(frameState.variables.cx).toBe(0.3);
    expect(frameState.variables.q1).toBe(7);
  });

  test('leaves centres alone — they position the transform, they are not it', () => {
    const frameState = applyMotionDampening(buildFrameState(), 0);
    expect(frameState.gpuGeometry.meshField?.centerX).toBe(0.5);
    expect(frameState.gpuGeometry.meshField?.centerY).toBe(0.5);
  });

  test('clamps out-of-range and non-finite scales', () => {
    expect(
      applyMotionDampening(buildFrameState(), -3).gpuGeometry.meshField?.zoom,
    ).toBe(1);
    expect(
      applyMotionDampening(buildFrameState(), 7).gpuGeometry.meshField?.zoom,
    ).toBe(1.5);
    expect(
      applyMotionDampening(buildFrameState(), Number.NaN).gpuGeometry.meshField
        ?.zoom,
    ).toBe(1.5);
  });
});

describe('comfort overlays on the VM variables', () => {
  const signals = {
    time: 1,
    deltaMs: 16.67,
    frame: 60,
    fps: 60,
    aspect: 1,
    bass: 0.5,
    mid: 0.5,
    treb: 0.5,
    frequencyData: new Uint8Array(64).fill(128),
    waveformData: new Float32Array(512),
  } as unknown as MilkdropRuntimeSignals;

  function steppedVm() {
    const preset = compileMilkdropPresetSource(
      [
        '[preset00]',
        'zoom=1.0',
        'per_frame_1=zoom = 1.25; rot = 0.2; dx = 0.1; q1 = 3; q2 = 4;',
        'wavecode_0_enabled=1',
        'wave_0_per_frame1=t1 = 2;',
      ].join('\n'),
      { id: 'comfort-overlay-fixture' },
    );
    const vm = createMilkdropVM(preset);
    return { vm, frame: vm.step(signals) };
  }

  // Each overlay is a view over the one before it, ending at the VM's
  // read-only proxy. Reading a name through them must cost what reading the
  // VM proxy costs: the proxy snapshots its whole state only to enumerate.
  test('reads through every overlay without snapshotting the VM state', () => {
    const { vm, frame } = steppedVm();
    const snapshot = spyOn(vm, 'getStateSnapshot');
    const overlaid = applyMotionDampening(
      applyBreathingExpansion(applyPredictabilitySmoothing(frame, 0.5), 0.02),
      0.5,
    );
    const { variables } = overlaid;

    expect(variables.zoom).toBeCloseTo(1 + (1.25 * 1.02 - 1) * 0.5, 6);
    expect(variables.rot).toBeCloseTo(0.1, 6);
    expect(variables.dx).toBeCloseTo(0.05, 6);
    // First frame of the smoothing filter: no history, so q passes through.
    expect(variables.q1).toBe(3);
    expect(variables.q2).toBe(4);
    expect('q1' in variables).toBe(true);
    expect(snapshot).not.toHaveBeenCalled();
  });

  test('enumerating through the overlays lists the VM keys with overlaid values', () => {
    const { frame } = steppedVm();
    const overlaid = applyMotionDampening(
      applyPredictabilitySmoothing(frame, 0.5),
      0,
    );
    const copy = { ...overlaid.variables };

    expect(copy.zoom).toBe(1);
    expect(copy.rot).toBe(0);
    expect(copy.q1).toBe(3);
    expect(copy.wave1_t1).toBe(2);
    expect(Object.keys(overlaid.variables)).toEqual(
      Object.keys({ ...frame.variables }),
    );
  });
});

describe('applyPredictabilitySmoothing', () => {
  /**
   * One VM's variables across frames: the filter keys its history on this
   * object, as it keys on the VM's stable proxy in the frame loop.
   */
  function vmVariables(values: Record<string, number>) {
    const backing = { ...values };
    const variables = new Proxy(backing, { set: () => true });
    return {
      variables,
      next(update: Record<string, number>) {
        Object.assign(backing, update);
      },
    };
  }

  test('at predictability 0 every seam passes straight through', () => {
    const vm = vmVariables({ zoom: 1, rot: 0, q1: 0 });
    applyPredictabilitySmoothing(buildFrameState(vm.variables), 0);
    vm.next({ zoom: 2, rot: 1, q1: 10 });
    const frame = applyPredictabilitySmoothing(
      buildFrameState(vm.variables),
      0,
    );
    expect(frame.variables).toBe(vm.variables);
    expect(frame.variables.zoom).toBe(2);
    expect(frame.gpuGeometry.meshField?.zoom).toBe(1.5);
  });

  test('eases every motion seam toward its new value, not only q', () => {
    const predictability = 1;
    const alpha = predictabilitySmoothingAlpha(predictability);
    const vm = vmVariables({ zoom: 1, rot: 0, dx: 0, warp: 0, q1: 0, cx: 0.5 });

    // Frame 1 sets the history: everything at rest.
    const first = buildFrameState(vm.variables);
    const mesh1 = first.gpuGeometry.meshField;
    const vectors1 = first.gpuGeometry.motionVectorField;
    if (!mesh1 || !vectors1) throw new Error('fixture lost its fields');
    Object.assign(mesh1, { zoom: 1, rotation: 0, translateX: 0 });
    Object.assign(vectors1, { zoom: 1, rotation: 0 });
    // A gesture already under way: an override, not the preset sentinel.
    Object.assign(first.post.shaderControls, { zoom: 1.1, rotation: 0.05 });
    first.post.warp = 0;
    const restPositions = Float32Array.from(
      first.warpField?.uvs ?? [],
      (uv) => uv * 2 - 1,
    );
    first.warpField?.positions.set(restPositions);
    applyPredictabilitySmoothing(first, predictability);

    // Frame 2 jumps every seam at once.
    vm.next({ zoom: 2, rot: 1, dx: 0.4, warp: 1, q1: 10, cx: 0.9 });
    const second = applyPredictabilitySmoothing(
      buildFrameState(vm.variables),
      predictability,
    );
    const eased = (from: number, to: number) => from + alpha * (to - from);

    expect(second.variables.zoom).toBeCloseTo(eased(1, 2), 6);
    expect(second.variables.rot).toBeCloseTo(eased(0, 1), 6);
    expect(second.variables.dx).toBeCloseTo(eased(0, 0.4), 6);
    expect(second.variables.warp).toBeCloseTo(eased(0, 1), 6);
    expect(second.variables.q1).toBeCloseTo(eased(0, 10), 6);
    // A centre positions the transform; it is not motion and is not eased.
    expect(second.variables.cx).toBe(0.9);

    expect(second.gpuGeometry.meshField?.zoom).toBeCloseTo(eased(1, 1.5), 6);
    expect(second.gpuGeometry.meshField?.rotation).toBeCloseTo(
      eased(0, 0.4),
      6,
    );
    expect(second.gpuGeometry.motionVectorField?.zoom).toBeCloseTo(
      eased(1, 1.5),
      6,
    );
    expect(second.post.shaderControls.zoom).toBeCloseTo(eased(1.1, 1.4), 6);
    expect(second.post.warp).toBeCloseTo(eased(0, 0.6), 6);
    // Vertex 0: rest at -1, pushed to -0.5 this frame.
    expect(second.warpField?.positions[0]).toBeCloseTo(eased(-1, -0.5), 6);
  });

  test('a released gesture hands the camera straight back to the preset', () => {
    // The feedback composite uses the preset's own zoom and rotation only
    // while a shader control sits exactly at zoom 1 / rotation 0 / offset 0.
    const vm = vmVariables({ zoom: 1.02, rot: 0.01 });
    const pinch = buildFrameState(vm.variables);
    Object.assign(pinch.post.shaderControls, { zoom: 1.4, rotation: 0.3 });
    applyPredictabilitySmoothing(pinch, 1);

    for (let frame = 0; frame < 3; frame += 1) {
      const released = buildFrameState(vm.variables);
      Object.assign(released.post.shaderControls, {
        zoom: 1,
        rotation: 0,
        offsetX: 0,
        offsetY: 0,
      });
      applyPredictabilitySmoothing(released, 1);
      expect(released.post.shaderControls.zoom).toBe(1);
      expect(released.post.shaderControls.rotation).toBe(0);
    }

    // The next gesture starts from where the hand is, not from the old pinch.
    const next = buildFrameState(vm.variables);
    Object.assign(next.post.shaderControls, { zoom: 0.8, rotation: 0 });
    applyPredictabilitySmoothing(next, 1);
    expect(next.post.shaderControls.zoom).toBe(0.8);
  });

  test('a new mesh density starts its vertex history afresh', () => {
    const vm = vmVariables({ zoom: 1 });
    applyPredictabilitySmoothing(buildFrameState(vm.variables), 1);
    const frame = buildFrameState(vm.variables);
    if (!frame.warpField) throw new Error('fixture lost its warp field');
    const positions = new Float32Array([0.25, 0.25, 0.75, 0.75, 0.1, 0.1]);
    frame.warpField = { ...frame.warpField, positions };
    applyPredictabilitySmoothing(frame, 1);
    expect(Array.from(positions)).toEqual(
      Array.from(new Float32Array([0.25, 0.25, 0.75, 0.75, 0.1, 0.1])),
    );
  });

  // The dial's promise, end to end on a compiled preset: a camera that
  // jumps at random every frame moves in far smaller steps when the dial is
  // up. The preset's rand() still runs; only the jumps reaching the stage
  // are eased.
  test('turning the dial up shrinks random frame-to-frame camera jumps', () => {
    const signals = {
      time: 0,
      deltaMs: 16.67,
      frame: 0,
      fps: 60,
      aspect: 1,
      bass: 0.5,
      mid: 0.5,
      treb: 0.5,
      frequencyData: new Uint8Array(64).fill(128),
      waveformData: new Float32Array(512),
    } as unknown as MilkdropRuntimeSignals;

    function jumpiness(predictability: number): number {
      const preset = compileMilkdropPresetSource(
        [
          '[preset00]',
          'per_frame_1=zoom = 0.9 + rand(100) * 0.002;',
          'per_frame_2=rot = (rand(100) - 50) * 0.002;',
        ].join('\n'),
        { id: `jumpy-camera-${predictability}` },
      );
      const vm = createMilkdropVM(preset);
      let total = 0;
      let previous: { zoom: number; rot: number } | null = null;
      for (let frame = 0; frame < 120; frame += 1) {
        const state = applyPredictabilitySmoothing(
          vm.step({ ...signals, frame, time: frame / 60 }),
          predictability,
        );
        const current = {
          zoom: state.variables.zoom ?? 1,
          rot: state.variables.rot ?? 0,
        };
        if (previous) {
          total +=
            Math.abs(current.zoom - previous.zoom) +
            Math.abs(current.rot - previous.rot);
        }
        previous = current;
      }
      return total;
    }

    const raw = jumpiness(0);
    const steady = jumpiness(1);
    expect(raw).toBeGreaterThan(0);
    expect(steady).toBeLessThan(raw * 0.25);
    // Ordered along the dial, not just at the ends, and the lower half does
    // something visible too (#1681: 0 and 0.5 used to measure the same).
    const quarter = jumpiness(0.25);
    const half = jumpiness(0.5);
    expect(quarter).toBeLessThan(raw * 0.8);
    expect(half).toBeLessThan(quarter);
    expect(half).toBeGreaterThan(steady);
  });
});

describe('applyBreathingExpansion', () => {
  function withSampleUvs() {
    const frame = buildFrameState();
    const field = frame.warpField;
    if (!field) throw new Error('fixture has a warp field');
    field.sampleUvs = new Float32Array([
      0.25, 0.25, 0.75, 0.5, 0.5, 0.75, 1, 1,
    ]);
    return frame;
  }

  // The WebGL warp mesh (per-pixel presets that write a warp variable) reads
  // neither `variables.zoom` nor the shader controls, so the swell has to
  // reach it directly or it never shows on those presets (#1681).
  test('swells the warp mesh about the screen centre', () => {
    const frame = applyBreathingExpansion(withSampleUvs(), 0.02);
    const field = frame.warpField;
    // Scatter positions spread by the factor.
    expect(field?.positions[0]).toBeCloseTo(-0.5 * 1.02, 6);
    expect(field?.positions[3]).toBeCloseTo(-0.9 * 1.02, 6);
    // Gather sample points pull in toward the centre by it.
    expect(field?.sampleUvs?.[0]).toBeCloseTo(0.5 - 0.25 / 1.02, 6);
    expect(field?.sampleUvs?.[6]).toBeCloseTo(0.5 + 0.5 / 1.02, 6);
    // The lattice it samples from does not move.
    expect([...(field?.uvs ?? [])]).toEqual([0, 0, 1, 0, 0, 1, 1, 1]);
  });

  test('an exhale draws the mesh in, and no swell leaves it alone', () => {
    const exhale = applyBreathingExpansion(withSampleUvs(), -0.02);
    expect(exhale.warpField?.positions[0]).toBeCloseTo(-0.5 * 0.98, 6);
    expect(exhale.warpField?.sampleUvs?.[0]).toBeCloseTo(0.5 - 0.25 / 0.98, 6);

    const still = applyBreathingExpansion(withSampleUvs(), 0);
    expect(still.warpField?.positions[0]).toBe(-0.5);
    expect(still.warpField?.sampleUvs?.[0]).toBe(0.25);
  });

  test('motion dampening after it still scales the swell back', () => {
    const swollen = applyBreathingExpansion(withSampleUvs(), 0.02);
    const rested = applyMotionDampening(swollen, 0);
    // At motion scale 0 every vertex samples itself again, swell or not.
    expect(rested.warpField?.positions[0]).toBeCloseTo(-1, 6);
    expect(rested.warpField?.sampleUvs?.[0]).toBeCloseTo(0, 6);
  });
});
