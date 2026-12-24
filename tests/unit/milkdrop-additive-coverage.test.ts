import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  Group,
  type Mesh,
  OneFactor,
  OrthographicCamera,
  Scene,
  SrcAlphaFactor,
  ZeroFactor,
} from 'three';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

const frameOf = (lines: string[]) =>
  createMilkdropVM(
    compileMilkdropPresetSource(lines.join('\n'), { id: 'additive' }),
  ).step(makeSignals());

/** Every material the renderer puts on screen for one frame of a preset. */
async function drawnMaterials(backend: 'webgl' | 'webgpu', lines: string[]) {
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  const adapter =
    backend === 'webgpu'
      ? await createMilkdropRendererAdapter({ scene, camera, backend })
      : await createMilkdropRendererAdapter({ scene, camera, backend });
  adapter.attach();
  adapter.render({ frameState: frameOf(lines), blendState: null });
  const materials: Mesh['material'][] = [];
  scene.traverse((node) => {
    const mesh = node as Mesh;
    if (!(node instanceof Group) && mesh.material && mesh.visible) {
      materials.push(mesh.material);
    }
  });
  return materials.flat();
}

// The scene is laid over the last frame by its alpha. Light that is added must
// leave that alpha alone, or it hides the frame it should brighten.
for (const backend of ['webgl', 'webgpu'] as const) {
  test(`an additive shape or wave covers nothing on ${backend}`, async () => {
    const additive = (
      await drawnMaterials(backend, [
        'shapecode_0_enabled=1',
        'shapecode_0_additive=1',
        'wavecode_0_enabled=1',
        'wavecode_0_additive=1',
        'wavecode_0_usedots=1',
      ])
    ).filter(
      ({ blendSrc, blendDst }) =>
        blendSrc === SrcAlphaFactor && blendDst === OneFactor,
    );
    expect(additive.length).toBeGreaterThan(1);
    for (const { blendSrcAlpha, blendDstAlpha } of additive) {
      expect(blendSrcAlpha).toBe(ZeroFactor);
      expect(blendDstAlpha).toBe(OneFactor);
    }
  });
}

test("a shape's switches come on at 1, not before", () => {
  const shapeWith = (value: number) =>
    frameOf([
      'shapecode_0_enabled=1',
      `shape_0_per_frame1=additive = ${value};`,
      `shape_0_per_frame2=textured = ${value};`,
      `shape_0_per_frame3=thickoutline = ${value};`,
    ]).shapes[0];
  const on = { additive: true, textured: true, thickOutline: true };
  const off = { additive: false, textured: false, thickOutline: false };
  expect(shapeWith(0.8)).toMatchObject(off);
  expect(shapeWith(1)).toMatchObject(on);
  expect(shapeWith(1.4)).toMatchObject(on);
});
