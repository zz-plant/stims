import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { OrthographicCamera, Scene, type Vector2 } from 'three';
import { createMilkdropRendererAdapterCore } from '../../src/js/milkdrop/renderer-adapter.ts';
import type {
  MilkdropFeedbackManager,
  MilkdropRuntimeSignals,
} from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

function makeSignals(
  overrides: Partial<MilkdropRuntimeSignals> = {},
): MilkdropRuntimeSignals {
  const frequencyData = new Uint8Array(64);
  frequencyData.fill(160);
  const waveformData = new Uint8Array(64);
  for (let index = 0; index < waveformData.length; index += 1) {
    const ratio = index / Math.max(1, waveformData.length - 1);
    waveformData[index] = Math.round(
      128 + Math.sin(ratio * Math.PI * 4 + Math.PI / 6) * 56,
    );
  }

  return {
    time: 1 / 60,
    deltaMs: 16.67,
    frame: 1,
    fps: 60,
    bass: 0.7,
    mid: 0.5,
    mids: 0.5,
    treb: 0.4,
    treble: 0.4,
    bassAtt: 0.6,
    midAtt: 0.45,
    bass_att: 0.6,
    mid_att: 0.45,
    midsAtt: 0.45,
    mids_att: 0.45,
    treb_att: 0.35,
    trebleAtt: 0.35,
    treble_att: 0.35,
    rms: 0.5,
    vol: 0.5,
    music: 0.58,
    beat: 1,
    beatPulse: 0.2,
    beat_pulse: 0.2,
    transient: 0,
    spectralFlux: 0,
    bandFlux: 0,
    beatBass: 0,
    beatMid: 0,
    beatTreble: 0,
    beat_bass: 0,
    beat_mid: 0,
    beat_treb: 0,
    weightedEnergy: 0.58,
    inputX: 0,
    inputY: 0,
    input_x: 0,
    input_y: 0,
    inputDx: 0,
    inputDy: 0,
    input_dx: 0,
    input_dy: 0,
    inputSpeed: 0,
    input_speed: 0,
    inputPressed: 0,
    input_pressed: 0,
    inputJustPressed: 0,
    input_just_pressed: 0,
    inputJustReleased: 0,
    input_just_released: 0,
    inputCount: 0,
    input_count: 0,
    gestureScale: 1,
    gesture_scale: 1,
    gestureRotation: 0,
    gesture_rotation: 0,
    gestureTranslateX: 0,
    gestureTranslateY: 0,
    gesture_translate_x: 0,
    gesture_translate_y: 0,
    hoverActive: 0,
    hover_active: 0,
    hoverX: 0,
    hoverY: 0,
    hover_x: 0,
    hover_y: 0,
    wheelDelta: 0,
    wheel_delta: 0,
    wheelAccum: 0,
    wheel_accum: 0,
    dragIntensity: 0,
    drag_intensity: 0,
    dragAngle: 0,
    drag_angle: 0,
    accentPulse: 0,
    accent_pulse: 0,
    actionAccent: 0,
    action_accent: 0,
    actionModeNext: 0,
    action_mode_next: 0,
    actionModePrevious: 0,
    action_mode_previous: 0,
    actionPresetNext: 0,
    action_preset_next: 0,
    actionPresetPrevious: 0,
    action_preset_previous: 0,
    actionQuickLook1: 0,
    action_quick_look_1: 0,
    actionQuickLook2: 0,
    action_quick_look_2: 0,
    actionQuickLook3: 0,
    action_quick_look_3: 0,
    actionRemix: 0,
    action_remix: 0,
    inputSourcePointer: 0,
    input_source_pointer: 0,
    inputSourceKeyboard: 0,
    input_source_keyboard: 0,
    inputSourceGamepad: 0,
    input_source_gamepad: 0,
    inputSourceMouse: 0,
    input_source_mouse: 0,
    inputSourceTouch: 0,
    input_source_touch: 0,
    inputSourcePen: 0,
    input_source_pen: 0,
    motionX: 0,
    motionY: 0,
    motionZ: 0,
    motion_x: 0,
    motion_y: 0,
    motion_z: 0,
    motionEnabled: 0,
    motion_enabled: 0,
    motionStrength: 0,
    motion_strength: 0,
    frequencyData,
    waveformData,
    ...overrides,
  };
}

test('sizes the feedback chain to the drawing buffer and follows resizes', () => {
  const preset = compileMilkdropPresetSource('title=Feedback sizing', {
    id: 'feedback-sizing',
  });
  const frameState = createMilkdropVM(preset).step(makeSignals());
  const created: Array<[number, number]> = [];
  const resized: Array<[number, number]> = [];
  const feedback = {
    applyCompositeState() {},
    render() {
      return true;
    },
    swap() {},
    resize(width: number, height: number) {
      resized.push([width, height]);
    },
    dispose() {},
  } as MilkdropFeedbackManager;

  // A 0.6x render scale on a 1x screen: the canvas is 1366x768 in CSS
  // pixels but draws into a 820x461 buffer.
  let css: [number, number] = [1366, 768];
  let buffer: [number, number] = [820, 461];
  const adapter = createMilkdropRendererAdapterCore({
    scene: new Scene(),
    camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
    renderer: {
      getSize: (target: Vector2) => target.set(css[0], css[1]),
      getDrawingBufferSize: (target: Vector2) =>
        target.set(buffer[0], buffer[1]),
      render() {},
      setRenderTarget() {},
    },
    backend: 'webgl',
    preset,
    createFeedbackManager: (width, height) => {
      created.push([width, height]);
      return feedback;
    },
  });
  adapter.attach();
  expect(created).toEqual([[820, 461]]);

  adapter.render({ frameState, blendState: null });
  expect(resized).toEqual([]);

  // The window grows on a 2x screen: CSS size now caps the buffer.
  css = [800, 600];
  buffer = [1600, 1200];
  adapter.render({ frameState, blendState: null });
  expect(resized).toEqual([[800, 600]]);

  adapter.render({ frameState, blendState: null });
  expect(resized).toEqual([[800, 600]]);
});
