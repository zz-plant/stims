/**
 * Which canvases one of our own WebGL renderers already draws to.
 *
 * `canvas.getContext('webgl2')` is not a question. On a canvas with no context
 * yet it creates one, and a canvas keeps its first context type for life, so
 * `getContext('webgpu')` returns null there from then on. Code that only wants
 * to read pixels back must ask this registry first and leave any other canvas
 * alone.
 */
const webglCanvases = new WeakSet<HTMLCanvasElement>();

/** Call right after a WebGLRenderer is created on `canvas`. */
export function markWebGLCanvas(canvas: HTMLCanvasElement) {
  webglCanvases.add(canvas);
}

export function isWebGLCanvas(canvas: HTMLCanvasElement): boolean {
  return webglCanvases.has(canvas);
}
