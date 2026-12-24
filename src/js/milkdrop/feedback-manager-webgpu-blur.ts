/**
 * The WebGPU blur pass: a nine-tap Gaussian, run once across and once down.
 *
 * Part of the WebGPU feedback pipeline (feedback-manager-webgpu-tsl.ts). It has
 * to agree pixel for pixel with the WebGL path, so compare the two with
 * `bun run lab:backend-diff` after editing it.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { type Texture, Vector2, Vector4 } from 'three';
import { TSL } from 'three/webgpu';
import { sampleFeedbackTarget } from './feedback-manager-webgpu-composite.ts';

const { Fn, float, texture, uniform, uv } = TSL;

const GAUSSIAN_BLUR_KERNEL_RADIUS = 4;

export function createGaussianBlurUniforms(initialSource: Texture) {
  return {
    sourceTex: texture(initialSource),
    texelSize: uniform(new Vector2(1, 1)),
    blurDirection: uniform(new Vector2(1, 0)),
    // Center weight + the 4 symmetric off-center weights, normalized so the
    // shader needs no weight-sum divide. Computed CPU-side per sigma change;
    // the previous in-shader exp() evaluated 9 identical Gaussians per pixel.
    kernelCenterWeight: uniform(1),
    kernelSideWeights: uniform(new Vector4(0, 0, 0, 0)),
    blurPixelStep: uniform(1),
  };
}

/** Normalized 9-tap Gaussian kernel for the given sigma. */
export function computeGaussianBlurKernelWeights(sigma: number) {
  const twoSigmaSq = Math.max(2 * sigma * sigma, 0.0001);
  const side = [1, 2, 3, 4].map((tap) => Math.exp(-(tap * tap) / twoSigmaSq));
  const sum = 1 + 2 * (side[0] + side[1] + side[2] + side[3]);
  return {
    center: 1 / sum,
    side: side.map((weight) => weight / sum) as [
      number,
      number,
      number,
      number,
    ],
  };
}

export function createGaussianBlurOutputNode(
  blurUniforms: ReturnType<typeof createGaussianBlurUniforms>,
) {
  return Fn(() => {
    const centerUv = uv();
    const offset = blurUniforms.blurDirection.mul(
      blurUniforms.texelSize.mul(blurUniforms.blurPixelStep),
    );
    const sideWeights = [
      blurUniforms.kernelSideWeights.x,
      blurUniforms.kernelSideWeights.y,
      blurUniforms.kernelSideWeights.z,
      blurUniforms.kernelSideWeights.w,
    ];
    let weightedColor = sampleFeedbackTarget(
      blurUniforms.sourceTex,
      centerUv,
    ).mul(blurUniforms.kernelCenterWeight);

    for (let tap = 1; tap <= GAUSSIAN_BLUR_KERNEL_RADIUS; tap += 1) {
      const weight = sideWeights[tap - 1];
      const tapOffset = offset.mul(float(tap));
      weightedColor = weightedColor.add(
        sampleFeedbackTarget(
          blurUniforms.sourceTex,
          centerUv.add(tapOffset),
        ).mul(weight),
      );
      weightedColor = weightedColor.add(
        sampleFeedbackTarget(
          blurUniforms.sourceTex,
          centerUv.sub(tapOffset),
        ).mul(weight),
      );
    }

    return weightedColor;
  })();
}
