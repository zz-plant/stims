import { describe, expect, test } from 'bun:test';
import { Color, type ShaderMaterial } from 'three';
import {
  createFieldRegisterUniformState,
  createProceduralFieldUniformState,
  createProceduralInteractionUniformState,
  FIELD_REGISTER_UNIFORM_COUNT,
  REGISTER_SLOT_UNIFORM_KEYS,
  syncPreviousProceduralFieldUniforms,
  syncProceduralFieldUniforms,
  syncProceduralInteractionUniforms,
} from '../../src/js/milkdrop/renderer-helpers/procedural-field-uniforms.ts';

function makeBaseSignals(overrides: Record<string, number> = {}) {
  return {
    time: 12.5,
    frame: 42,
    fps: 60,
    aspect: 1.777,
    bass: 0.8,
    mid: 0.5,
    mids: 0.45,
    treble: 0.3,
    bassAtt: 0.7,
    midAtt: 0.4,
    midsAtt: 0.35,
    trebleAtt: 0.25,
    beat: 1,
    beatPulse: 0.9,
    rms: 0.6,
    vol: 0.55,
    music: 0.65,
    weightedEnergy: 0.75,
    ...overrides,
  };
}

describe('procedural-field-uniforms', () => {
  test('initializes all 32 positional register slots and baseline field uniforms', () => {
    const registers = createFieldRegisterUniformState();
    expect(Object.keys(registers)).toHaveLength(FIELD_REGISTER_UNIFORM_COUNT);
    expect(REGISTER_SLOT_UNIFORM_KEYS).toHaveLength(
      FIELD_REGISTER_UNIFORM_COUNT,
    );
    expect(registers.registerSlot0.value).toBe(0);
    expect(registers.registerSlot31.value).toBe(0);

    const state = createProceduralFieldUniformState();
    const stateMap = state as unknown as Record<string, { value: number }>;
    expect(state.zoom.value).toBe(1);
    expect(state.zoomExponent.value).toBe(1);
    expect(state.meshSize.value).toBe(48);
    expect(state.tint.value).toBeInstanceOf(Color);
    expect(stateMap.registerSlot15?.value).toBe(0);
  });

  test('syncProceduralFieldUniforms packs sparse registers in program.registerInputs order and zeroes unused slots', () => {
    const uniforms = createProceduralFieldUniformState();
    const uniformMap = uniforms as unknown as Record<string, { value: number }>;
    if (uniformMap.registerSlot2) uniformMap.registerSlot2.value = 999;
    const material = { uniforms } as unknown as ShaderMaterial;

    syncProceduralFieldUniforms(material, {
      zoom: 1.05,
      zoomExponent: 1.2,
      rotation: 0.15,
      warp: 0.4,
      warpAnimSpeed: 1.5,
      centerX: 0.1,
      centerY: -0.1,
      scaleX: 1.1,
      scaleY: 0.9,
      translateX: 0.02,
      translateY: -0.03,
      time: 12.5,
      trebleAtt: 0.25,
      tint: { r: 0.2, g: 0.4, b: 0.8 },
      alpha: 0.75,
      signals: makeBaseSignals(),
      density: 64,
      registers: { q1: 3.14, user_foo: -2.5, unused_bar: 42 },
      program: { registerInputs: ['user_foo', 'q1'] },
    });

    expect(uniforms.zoom.value).toBe(1.05);
    expect(uniforms.meshSize.value).toBe(64);
    expect(uniforms.tint.value.r).toBeCloseTo(0.2, 5);
    expect(uniforms.tint.value.b).toBeCloseTo(0.8, 5);
    expect(uniforms.alpha.value).toBe(0.75);
    expect(uniforms.signalBass.value).toBe(0.8);
    expect(uniforms.signalPixelsX.value).toBeGreaterThan(0);
    expect(uniforms.signalPixelsY.value).toBeGreaterThan(0);
    // Positional packing follows program.registerInputs order
    expect(uniformMap.registerSlot0?.value).toBe(-2.5);
    expect(uniformMap.registerSlot1?.value).toBe(3.14);
    // Stale slot cleared when not in registerInputs
    expect(uniformMap.registerSlot2?.value).toBe(0);
  });

  test('syncProceduralInteractionUniforms applies transforms and resets cleanly to identity on null', () => {
    const uniforms = createProceduralInteractionUniformState();
    const material = { uniforms } as unknown as ShaderMaterial;

    syncProceduralInteractionUniforms(material, {
      offsetX: 0.25,
      offsetY: -0.5,
      rotation: 0.7,
      scale: 1.3,
      alphaMultiplier: 0.6,
    });
    expect(uniforms.interactionOffsetX.value).toBe(0.25);
    expect(uniforms.interactionOffsetY.value).toBe(-0.5);
    expect(uniforms.interactionRotation.value).toBe(0.7);
    expect(uniforms.interactionScale.value).toBe(1.3);
    expect(uniforms.interactionAlpha.value).toBe(0.6);

    syncProceduralInteractionUniforms(material, null);
    expect(uniforms.interactionOffsetX.value).toBe(0);
    expect(uniforms.interactionOffsetY.value).toBe(0);
    expect(uniforms.interactionRotation.value).toBe(0);
    expect(uniforms.interactionScale.value).toBe(1);
    expect(uniforms.interactionAlpha.value).toBe(1);
  });

  test('syncPreviousProceduralFieldUniforms mirrors transform, signals, and default density', () => {
    const uniforms = {
      previousZoom: { value: 0 },
      previousZoomExponent: { value: 0 },
      previousRotation: { value: 0 },
      previousWarp: { value: 0 },
      previousWarpAnimSpeed: { value: 0 },
      previousCenterX: { value: 0 },
      previousCenterY: { value: 0 },
      previousScaleX: { value: 0 },
      previousScaleY: { value: 0 },
      previousTranslateX: { value: 0 },
      previousTranslateY: { value: 0 },
      previousSignalTime: { value: 0 },
      previousSignalFrame: { value: 0 },
      previousSignalFps: { value: 0 },
      previousSignalAspect: { value: 0 },
      previousSignalBass: { value: 0 },
      previousSignalMid: { value: 0 },
      previousSignalMids: { value: 0 },
      previousSignalTreble: { value: 0 },
      previousSignalBassAtt: { value: 0 },
      previousSignalMidAtt: { value: 0 },
      previousSignalMidsAtt: { value: 0 },
      previousSignalTrebleAtt: { value: 0 },
      previousSignalBeat: { value: 0 },
      previousSignalBeatPulse: { value: 0 },
      previousSignalRms: { value: 0 },
      previousSignalVol: { value: 0 },
      previousSignalMusic: { value: 0 },
      previousSignalWeightedEnergy: { value: 0 },
      previousSignalPixelsX: { value: 0 },
      previousSignalPixelsY: { value: 0 },
      previousMeshSize: { value: 0 },
    };
    const material = { uniforms } as unknown as ShaderMaterial;

    syncPreviousProceduralFieldUniforms(material, {
      zoom: 0.98,
      zoomExponent: 1.0,
      rotation: -0.05,
      warp: 0.2,
      warpAnimSpeed: 1.0,
      centerX: 0,
      centerY: 0,
      scaleX: 1,
      scaleY: 1,
      translateX: 0.01,
      translateY: 0.02,
      signals: makeBaseSignals({ frame: 41, bass: 0.9 }),
    });

    expect(uniforms.previousZoom.value).toBe(0.98);
    expect(uniforms.previousSignalFrame.value).toBe(41);
    expect(uniforms.previousSignalBass.value).toBe(0.9);
    expect(uniforms.previousMeshSize.value).toBe(48);
    expect(uniforms.previousSignalPixelsX.value).toBeGreaterThan(0);
  });
});
