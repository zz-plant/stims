import { ShaderMaterial } from 'three';
import '../../src/js/milkdrop/renderer-backends/webgpu-procedural-materials.ts';
import type { MilkdropRuntimeSignals } from '../../src/js/milkdrop/types.ts';

export type RenderTreeNode = {
  children?: RenderTreeNode[];
  geometry?: {
    getAttribute?: (name: string) => unknown;
  };
  visible?: boolean;
  material?: unknown;
  type?: string;
  instanceCount?: number;
  renderOrder?: number;
  scale?: { x: number; y: number };
};

export function flattenRenderTree(node: RenderTreeNode): RenderTreeNode[] {
  const children = Array.isArray(node.children) ? node.children : [];
  return [node, ...children.flatMap((child) => flattenRenderTree(child))];
}

export function getGeometryInstanceCount(node: RenderTreeNode | undefined) {
  return (
    node?.geometry as
      | {
          instanceCount?: number;
        }
      | undefined
  )?.instanceCount;
}

export function getRenderedBatchNode(
  root: RenderTreeNode,
  renderOrder: number | number[],
) {
  const allowedRenderOrders = Array.isArray(renderOrder)
    ? renderOrder
    : [renderOrder];
  return flattenRenderTree(root).find(
    (child) =>
      child.material instanceof ShaderMaterial &&
      allowedRenderOrders.includes(child.renderOrder ?? -1) &&
      (getGeometryInstanceCount(child) ?? 0) > 0,
  );
}

export function isWebGPUSegmentBatchNode(node: RenderTreeNode) {
  return node.geometry?.getAttribute?.('instanceLine') !== undefined;
}

export function getFloat32AttributeArray(
  node: RenderTreeNode | undefined,
  name: string,
): Float32Array | null {
  const attribute = node?.geometry?.getAttribute?.(name) as
    | {
        array?: ArrayLike<number>;
        itemSize?: number;
      }
    | undefined;
  if (!attribute?.array) {
    return null;
  }
  const full = Float32Array.from(attribute.array);
  // Instanced attribute buffers are capacity-allocated (rounded up past the
  // live instance count), so only the slots covered by instanceCount hold
  // meaningful data.
  const instanceCount = (
    node?.geometry as { instanceCount?: number } | undefined
  )?.instanceCount;
  const itemSize = attribute.itemSize;
  if (
    typeof instanceCount === 'number' &&
    typeof itemSize === 'number' &&
    instanceCount * itemSize <= full.length
  ) {
    return full.slice(0, instanceCount * itemSize);
  }
  return full;
}

export function getRootChildByRenderOrder(
  root: RenderTreeNode,
  renderOrder: number,
): RenderTreeNode | undefined {
  return (root.children ?? []).find(
    (child) => child.renderOrder === renderOrder,
  );
}

/** Live instances of every drawn batch node (it and its ancestors visible)
 * at `renderOrder` that carries `marker`, each as attribute name → that
 * instance's values. Layer orders: shapes 50, borders 60, blend-shapes 100.
 * Markers: shape fills carry instancePrimaryColorAlpha, shape outline rings
 * instanceScales, border rings instanceInsets. */
export function drawnInstances(
  root: RenderTreeNode,
  renderOrder: number,
  marker: string,
  attributes: string[],
): Array<Record<string, number[]>> {
  const instances: Array<Record<string, number[]>> = [];
  const visit = (node: RenderTreeNode) => {
    if (node.visible === false) return;
    if (
      node.renderOrder === renderOrder &&
      node.geometry?.getAttribute?.(marker) !== undefined
    ) {
      const count = getGeometryInstanceCount(node) ?? 0;
      for (let index = 0; index < count; index += 1) {
        const instance: Record<string, number[]> = {};
        for (const name of attributes) {
          const itemSize =
            (
              node.geometry?.getAttribute?.(name) as
                | { itemSize?: number }
                | undefined
            )?.itemSize ?? 0;
          const values = getFloat32AttributeArray(node, name) ?? [];
          instance[name] = Array.from(
            values.slice(index * itemSize, (index + 1) * itemSize),
          );
        }
        instances.push(instance);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(root);
  return instances;
}

export function makeSignals(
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
