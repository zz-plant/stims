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
 * Pure, and loaded by the page from the dev server as well as by tests.
 */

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
