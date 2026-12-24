/**
 * The WebGPU blur passes: one level across, then down.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). The
 * kernel and sizes are shared with WebGL (feedback-blur.ts), whose passes are
 * in feedback-manager-shared.ts. The two have to agree pixel for pixel, so
 * compare them with `bun run lab:backend-diff` after editing either.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import type { Texture } from 'three';
import { NodeMaterial, TSL } from 'three/webgpu';
import {
  BLUR_EDGE_DARKEN_SLOPE,
  BLUR_HORIZONTAL_TAPS,
  BLUR_VERTICAL_TAPS,
  type MilkdropBlurTap,
} from './feedback-blur.ts';
import { sampleFeedbackTarget } from './feedback-manager-webgpu-composite.ts';

const { Fn, clamp, float, max, min, sqrt, texture, uniform, uv, vec2, vec4 } =
  TSL;

function createBlurUniforms(initialSource: Texture) {
  return {
    sourceTex: texture(initialSource),
    /** One texel of the source, along the pass's own axis. */
    texelStep: uniform(1),
    storeScale: uniform(1),
    storeBias: uniform(0),
    edgeDarken: uniform(0),
  };
}

type BlurUniforms = ReturnType<typeof createBlurUniforms>;

function sumTaps(
  uniforms: BlurUniforms,
  taps: readonly MilkdropBlurTap[],
  alongX: boolean,
): any {
  let sum: any = null;
  for (const { offset, weight } of taps) {
    const distance = uniforms.texelStep.mul(offset);
    const step = alongX ? vec2(distance, 0) : vec2(0, distance);
    const pair = sampleFeedbackTarget(uniforms.sourceTex, uv().add(step))
      .rgb.add(sampleFeedbackTarget(uniforms.sourceTex, uv().sub(step)).rgb)
      .mul(weight);
    sum = sum ? sum.add(pair) : pair;
  }
  return sum;
}

function createBlurMaterial(
  initialSource: Texture,
  output: (uniforms: BlurUniforms) => any,
) {
  const uniforms = createBlurUniforms(initialSource);
  const material = new NodeMaterial();
  material.outputNode = Fn(() => vec4(output(uniforms), 1))();
  material.needsUpdate = true;
  return Object.assign(material, { uniforms });
}

export type BlurMaterial = ReturnType<typeof createBlurMaterial>;

export function createHorizontalBlurMaterial(source: Texture): BlurMaterial {
  return createBlurMaterial(source, (uniforms) =>
    clamp(
      sumTaps(uniforms, BLUR_HORIZONTAL_TAPS, true)
        .mul(uniforms.storeScale)
        .add(uniforms.storeBias),
      0,
      1,
    ),
  );
}

export function createVerticalBlurMaterial(source: Texture): BlurMaterial {
  return createBlurMaterial(source, (uniforms) => {
    const at = uv();
    const edge = sqrt(min(min(at.x, at.y), float(1).sub(max(at.x, at.y))));
    return sumTaps(uniforms, BLUR_VERTICAL_TAPS, false).mul(
      float(1)
        .sub(uniforms.edgeDarken)
        .add(
          uniforms.edgeDarken.mul(
            clamp(edge.mul(BLUR_EDGE_DARKEN_SLOPE), 0, 1),
          ),
        ),
    );
  });
}

/**
 * Lays this frame's geometry over the warped previous frame. The blend pass
 * does both at once; a preset that reads the blur needs the picture between.
 */
export function createGeometryOverWarpMaterial(warp: Texture, scene: Texture) {
  const uniforms = { warpTex: texture(warp), sceneTex: texture(scene) };
  const material = new NodeMaterial();
  material.outputNode = Fn(() => {
    const carried = sampleFeedbackTarget(uniforms.warpTex, uv()).rgb;
    const drawn = sampleFeedbackTarget(uniforms.sceneTex, uv());
    const coverage = clamp(drawn.a, 0, 1);
    return vec4(
      clamp(carried.mul(float(1).sub(coverage)).add(drawn.rgb), 0, 1),
      1,
    );
  })();
  material.needsUpdate = true;
  return Object.assign(material, { uniforms });
}
