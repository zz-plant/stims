// RenderTarget comes from 'three', not 'three/webgpu': both re-export the
// same three.core class, and the 'three/webgpu' import dragged that whole
// bundle onto the WebGL boot path.
import {
  HalfFloatType,
  LinearFilter,
  RenderTarget,
  type RenderTargetOptions,
  WebGLRenderTarget,
} from 'three';

export type FeedbackRenderTargetBackend = 'webgl' | 'webgpu';

export type FeedbackRenderTargetOptions = {
  resolutionScale: number;
  useHalfFloatFeedback: boolean;
  samples: number;
  /**
   * Give the target a depth attachment. Only the target the MilkDrop scene's
   * geometry is drawn into needs one. Every other feedback target is written
   * by single fullscreen-quad passes with depth testing off, where a depth
   * attachment does nothing but get cleared and stored each pass: memory
   * traffic that tile-based phone GPUs and integrated laptop GPUs pay for
   * and that changes no pixel.
   */
  depthBuffer: boolean;
};

export function createWebGLFeedbackRenderTarget(
  width: number,
  height: number,
  options: FeedbackRenderTargetOptions,
): WebGLRenderTarget {
  return createFeedbackRenderTarget(
    'webgl',
    width,
    height,
    options,
  ) as WebGLRenderTarget;
}

export function createFeedbackRenderTarget(
  backend: FeedbackRenderTargetBackend,
  width: number,
  height: number,
  {
    resolutionScale,
    useHalfFloatFeedback,
    samples,
    depthBuffer,
  }: FeedbackRenderTargetOptions,
): RenderTarget {
  const scaledWidth = Math.max(1, Math.round(width * resolutionScale));
  const scaledHeight = Math.max(1, Math.round(height * resolutionScale));
  const options: RenderTargetOptions = {
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    anisotropy: 4,
    depthBuffer,
    ...(useHalfFloatFeedback
      ? {
          type: HalfFloatType,
        }
      : {}),
  };

  if (backend === 'webgpu') {
    const target = new RenderTarget(scaledWidth, scaledHeight, options);
    target.samples = samples;
    return target;
  }

  const target = new WebGLRenderTarget(scaledWidth, scaledHeight, options);
  target.samples = samples;
  return target;
}
