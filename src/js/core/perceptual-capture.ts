/**
 * Frame reduction for capturing real scenes into the perceptual lab (#1791).
 *
 * The capture command (scripts/lab-perceptual-capture.ts) renders a scene in
 * a browser and reads each frame back with `gl.readPixels`. A full 960x540
 * readback is about 2 MB, and a five-second capture at 60 fps is 300 of them
 * per pass, too much to carry out of the page. So the page reduces each frame
 * here first, and the reduced frames are what the lab measures.
 *
 * The reduction averages each block in linear light, the way the eye adds
 * light, and re-encodes the result as sRGB bytes, so a fine black-and-white
 * pattern becomes the grey it looks like from a distance rather than the
 * darker grey that averaging the encoded bytes would give. It also turns the
 * rows over: readPixels returns them bottom row first, and the lab expects
 * the top row first, so that drift and rotation keep their direction.
 *
 * The same module renders a pass (`captureScenePass`) and turns a pair of
 * passes into record options, so the capture command and the self-check page
 * (selfcheck/) measure a scene the same way.
 *
 * Loaded by the page from the dev server as well as by tests.
 */

import type { CharacterizeOptions } from './perceptual-evidence.ts';
import type { PerceptualCapture } from './perceptual-metrics.ts';

const SRGB_TO_LINEAR = (() => {
  const table = new Float64Array(256);
  for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    table[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return table;
})();

function linearToSrgbByte(linear: number): number {
  const c = Math.min(1, Math.max(0, linear));
  const encoded = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

export interface ReducedFrame {
  width: number;
  height: number;
  /** RGBA, rows top to bottom, alpha 255. */
  rgba: Uint8ClampedArray;
}

export interface ReduceFrameOptions {
  /** Each output pixel averages a `factor` x `factor` block. 1 keeps size. */
  factor: number;
  /** True for a WebGL readback, whose first row is the bottom of the image. */
  bottomUp: boolean;
}

/**
 * Average `factor` x `factor` blocks of an RGBA frame in linear light.
 * Columns and rows that don't fill a whole block at the right and bottom
 * edges are dropped.
 */
export function reduceFrame(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: ReduceFrameOptions,
): ReducedFrame {
  const { factor, bottomUp } = options;
  if (!Number.isInteger(factor) || factor < 1) {
    throw new Error(`factor must be a whole number, 1 or more; got ${factor}.`);
  }
  if (pixels.length !== width * height * 4) {
    throw new Error(
      `Frame has ${pixels.length} bytes; ${width}x${height} RGBA needs ${width * height * 4}.`,
    );
  }
  const outWidth = Math.floor(width / factor);
  const outHeight = Math.floor(height / factor);
  if (outWidth < 1 || outHeight < 1) {
    throw new Error(
      `A ${width}x${height} frame is smaller than one ${factor}x${factor} block.`,
    );
  }
  const rgba = new Uint8ClampedArray(outWidth * outHeight * 4);
  const blockArea = factor * factor;
  for (let oy = 0; oy < outHeight; oy += 1) {
    // Image rows oy*factor onward, counted from the top. A bottom-up
    // readback stores image row t at row height - 1 - t.
    const y0 = bottomUp ? height - (oy + 1) * factor : oy * factor;
    for (let ox = 0; ox < outWidth; ox += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y0 + factor; y += 1) {
        let p = (y * width + ox * factor) * 4;
        for (let x = 0; x < factor; x += 1) {
          r += SRGB_TO_LINEAR[pixels[p]];
          g += SRGB_TO_LINEAR[pixels[p + 1]];
          b += SRGB_TO_LINEAR[pixels[p + 2]];
          p += 4;
        }
      }
      const o = (oy * outWidth + ox) * 4;
      rgba[o] = linearToSrgbByte(r / blockArea);
      rgba[o + 1] = linearToSrgbByte(g / blockArea);
      rgba[o + 2] = linearToSrgbByte(b / blockArea);
      rgba[o + 3] = 255;
    }
  }
  return { width: outWidth, height: outHeight, rgba };
}

/** The agent render hook's options that a capture uses. */
export interface CaptureStepOptions {
  frames: number;
  deltaMs: number;
  startTime?: number;
  beatPulse?: boolean;
  referenceAudio?: 'silence';
}

/** `window.__STIMS_AGENT_RENDER_FRAMES__`: renders frames on a fake clock. */
export type CaptureStep = (options: CaptureStepOptions) => unknown;

export interface ScenePassOptions {
  /** Frames to keep, after the warm-up. */
  frames: number;
  warmupFrames: number;
  deltaMs: number;
  /** Overlay the engine's 2 Hz beat on its synthetic signal. */
  beatPulse: boolean;
  /** Digital silence in place of the synthetic signal. */
  silent: boolean;
  /** Reduction factor for `reduceFrame`. */
  factor: number;
}

export interface ScenePass {
  /** Size of the kept frames. */
  width: number;
  height: number;
  /** Size the scene rendered at, before reduction. */
  sourceWidth: number;
  sourceHeight: number;
  frames: Uint8ClampedArray[];
}

/**
 * Render one pass of a scene and keep its reduced frames.
 *
 * Every frame is rendered `deltaMs` of simulated time after the last, however
 * long it really takes, so a software renderer on a slow machine sees the
 * same timeline as a graphics card. The synthetic signal is a function of
 * that same clock, so the audio is the same on every run too. `startTime: 0`
 * resets the clock, the preset's VM and the feedback buffers first, so a
 * pass doesn't depend on what the page drew before it.
 *
 * Runs in the page that holds the scene: the capture command calls it
 * through Playwright, the self-check page calls it directly.
 */
export function captureScenePass(
  step: CaptureStep,
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  options: ScenePassOptions,
): ScenePass {
  const { frames, warmupFrames, deltaMs, beatPulse, silent, factor } = options;
  // Silence has to be asked for on every call: a call without it refills
  // the synthetic signal.
  const audio: Pick<CaptureStepOptions, 'beatPulse' | 'referenceAudio'> = silent
    ? { referenceAudio: 'silence' }
    : { beatPulse };
  step({ frames: Math.max(1, warmupFrames), deltaMs, startTime: 0, ...audio });

  const sourceWidth = gl.drawingBufferWidth;
  const sourceHeight = gl.drawingBufferHeight;
  const pixels = new Uint8Array(sourceWidth * sourceHeight * 4);
  const kept: Uint8ClampedArray[] = [];
  let width = 0;
  let height = 0;
  for (let f = 0; f < frames; f += 1) {
    step({ frames: 1, deltaMs, ...audio });
    gl.readPixels(
      0,
      0,
      sourceWidth,
      sourceHeight,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels,
    );
    const reduced = reduceFrame(pixels, sourceWidth, sourceHeight, {
      factor,
      bottomUp: true,
    });
    width = reduced.width;
    height = reduced.height;
    kept.push(reduced.rgba);
  }
  return { width, height, sourceWidth, sourceHeight, frames: kept };
}

/**
 * The whole-number reduction that brings a frame closest to `targetWidth`
 * without going under it, so captures from screens of different sizes and
 * pixel densities are measured on grids of about the same size.
 */
export function reductionFactorFor(
  sourceWidth: number,
  targetWidth: number,
): number {
  if (!(sourceWidth > 0) || !(targetWidth > 0)) {
    throw new Error(
      `Widths must be positive; got ${sourceWidth} and ${targetWidth}.`,
    );
  }
  return Math.max(1, Math.floor(sourceWidth / targetWidth));
}

/** What a capture's record says about how its frames were made. */
export function captureLimitations(pass: {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
}): string[] {
  if (pass.width === pass.sourceWidth && pass.height === pass.sourceHeight) {
    return [];
  }
  return [
    `Rendered at ${pass.sourceWidth}x${pass.sourceHeight} and reduced in linear light to ${pass.width}x${pass.height} before measuring. The flash result is a screening at that size; lab:flash-audit, which reads full-size frames, is the flash authority.`,
  ];
}

/** What `characterizeCapture` needs for one scene's pair of passes. */
export function sceneCharacterizeOptions(input: {
  presetId: string;
  /** `sourceRevisionOf` the scene's bundled .milk text. */
  sourceRevision: string;
  pass: ScenePass;
  silentPass: ScenePass;
  deltaMs: number;
  beatPulse: boolean;
  warmupSeconds: number;
  measuredAt: string;
}): CharacterizeOptions {
  const toCapture = (pass: ScenePass): PerceptualCapture => ({
    width: pass.width,
    height: pass.height,
    deltaMs: input.deltaMs,
    frames: pass.frames,
  });
  return {
    capture: toCapture(input.pass),
    silentCapture: toCapture(input.silentPass),
    subject: {
      presetId: input.presetId,
      sourceRevision: input.sourceRevision,
    },
    scenario: {
      driver: 'audio',
      seed: 0,
      audio: input.beatPulse ? 'synthetic-beats' : 'synthetic',
    },
    renderer: 'webgl',
    warmupSeconds: input.warmupSeconds,
    governor: 'off',
    measuredAt: input.measuredAt,
    limitations: captureLimitations(input.pass),
  };
}
