import { expect, test } from 'bun:test';
import { Group, Texture } from 'three';
import { assembleMilkdropDirectFragmentShaders } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { createShapeBatchingLayer } from '../../src/js/milkdrop/renderer-adapter-webgpu-batching.ts';
import { createNativeWebGpuShapeBatchMaterialFactory } from '../../src/js/milkdrop/renderer-backends/webgpu-batching-materials.ts';
import {
  flattenRenderTree,
  type RenderTreeNode,
} from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

for (const [backend, createLayer] of [
  ['WebGL', () => createShapeBatchingLayer()],
  [
    'WebGPU',
    () =>
      createShapeBatchingLayer(createNativeWebGpuShapeBatchMaterialFactory()),
  ],
] as const) {
  test(`a textured shape follows the preset's texture wrap on ${backend}`, () => {
    const root = new Group();
    const layer = createLayer();
    layer.attach(root);
    const wrapUniform = (wrap: boolean) => {
      layer.setShapeTexture?.(new Texture(), wrap);
      layer.renderShapeGroup?.(
        'shapes',
        root,
        [
          {
            key: 'shape_1',
            x: 0,
            y: 0,
            radius: 0.8,
            sides: 4,
            rotation: 0,
            textured: true,
            textureZoom: 0.5,
            textureAngle: 0,
            color: { r: 1, g: 1, b: 1, a: 1 },
            borderColor: { r: 0, g: 0, b: 0, a: 0 },
            additive: false,
            thickOutline: false,
          },
        ],
        1,
      );
      const fill = flattenRenderTree(root as unknown as RenderTreeNode).find(
        (node) =>
          node.geometry?.getAttribute?.('instancePrimaryColorAlpha') !==
          undefined,
      )?.material as { batchUniforms: { textureWrap: { value: number } } };
      return fill.batchUniforms.textureWrap.value;
    };

    expect(wrapUniform(true)).toBe(1);
    expect(wrapUniform(false)).toBe(0);
    layer.dispose();
  });
}

test('the shaders read the previous frame through the wrap, and the finished frame', () => {
  const { warp, composite } = assembleMilkdropDirectFragmentShaders(
    'ret = texture2D(currentTex, uv * 2.0).xyz;',
    'ret = texture2D(previousTex, uv).xyz + texture2D(warpTex, uv).xyz;',
  );
  expect(warp).toContain('ret = sampleWarpSource( uv * 2.0).xyz;');
  expect(composite).toContain(
    'ret = sampleCompFrame( uv).xyz + sampleCompFrame( uv).xyz;',
  );
});
