/**
 * Frame reduction for the perceptual capture command (#1791): blocks average
 * in linear light, a WebGL readback comes out top row first, and a flat frame
 * keeps its exact bytes.
 */
import { describe, expect, test } from 'bun:test';
import { reduceFrame } from '../../src/js/core/perceptual-capture.ts';

/** RGBA frame from per-pixel [r, g, b], rows in the order given. */
function frame(
  width: number,
  height: number,
  color: (x: number, row: number) => [number, number, number],
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    for (let x = 0; x < width; x += 1) {
      out.set([...color(x, row), 255], (row * width + x) * 4);
    }
  }
  return out;
}

const pixel = (
  reduced: { width: number; rgba: Uint8ClampedArray },
  x: number,
  y: number,
) =>
  Array.from(
    reduced.rgba.subarray(
      (y * reduced.width + x) * 4,
      (y * reduced.width + x) * 4 + 4,
    ),
  );

describe('reduceFrame', () => {
  test('averages a black and white checkerboard to the grey it looks like', () => {
    const checker = frame(4, 4, (x, row) =>
      (x + row) % 2 === 0 ? [255, 255, 255] : [0, 0, 0],
    );
    const reduced = reduceFrame(checker, 4, 4, { factor: 2, bottomUp: false });
    expect(reduced.width).toBe(2);
    expect(reduced.height).toBe(2);
    // Half the light is linear 0.5, which encodes to sRGB byte 188. Averaging
    // the encoded bytes would give 128, a much darker grey.
    expect(pixel(reduced, 0, 0)).toEqual([188, 188, 188, 255]);
    expect(pixel(reduced, 1, 1)).toEqual([188, 188, 188, 255]);
  });

  test('keeps every byte of a flat frame', () => {
    for (let v = 0; v < 256; v += 1) {
      const flat = frame(3, 3, () => [v, v, v]);
      const reduced = reduceFrame(flat, 3, 3, { factor: 3, bottomUp: false });
      expect(pixel(reduced, 0, 0)).toEqual([v, v, v, 255]);
    }
  });

  test('turns a bottom-up readback top row first', () => {
    // Stored bottom row first: the image's top is the last stored row.
    const red: [number, number, number] = [255, 0, 0];
    const blue: [number, number, number] = [0, 0, 255];
    const readback = frame(2, 4, (_x, row) => (row >= 2 ? red : blue));
    const reduced = reduceFrame(readback, 2, 4, { factor: 2, bottomUp: true });
    expect(pixel(reduced, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(reduced, 0, 1)).toEqual([0, 0, 255, 255]);

    const asIs = reduceFrame(readback, 2, 4, { factor: 2, bottomUp: false });
    expect(pixel(asIs, 0, 0)).toEqual([0, 0, 255, 255]);
  });

  test('drops the bottom rows that do not fill a block, in either order', () => {
    // Five image rows, top to bottom: red, red, blue, blue, green. With 2x2
    // blocks the green bottom row is left over.
    const top: Array<[number, number, number]> = [
      [255, 0, 0],
      [255, 0, 0],
      [0, 0, 255],
      [0, 0, 255],
      [0, 255, 0],
    ];
    const topDown = frame(2, 5, (_x, row) => top[row]);
    const bottomUp = frame(2, 5, (_x, row) => top[4 - row]);
    const a = reduceFrame(topDown, 2, 5, { factor: 2, bottomUp: false });
    const b = reduceFrame(bottomUp, 2, 5, { factor: 2, bottomUp: true });
    expect(a.height).toBe(2);
    expect(Array.from(b.rgba)).toEqual(Array.from(a.rgba));
    expect(pixel(b, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(b, 0, 1)).toEqual([0, 0, 255, 255]);
  });

  test('refuses a factor or a frame it cannot reduce', () => {
    const f = frame(2, 2, () => [0, 0, 0]);
    expect(() =>
      reduceFrame(f, 2, 2, { factor: 0, bottomUp: false }),
    ).toThrow();
    expect(() =>
      reduceFrame(f, 2, 2, { factor: 1.5, bottomUp: false }),
    ).toThrow();
    expect(() =>
      reduceFrame(f, 2, 2, { factor: 3, bottomUp: false }),
    ).toThrow();
    expect(() =>
      reduceFrame(f, 3, 2, { factor: 1, bottomUp: false }),
    ).toThrow();
  });
});
