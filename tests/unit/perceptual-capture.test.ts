/**
 * Capturing real scenes for the perceptual lab (#1791), shared by the capture
 * command and the self-check page: blocks average in linear light, a WebGL
 * readback comes out top row first, a pass steps the fake clock with the
 * same audio on every call, and a pair of passes makes a record that passes
 * its check.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CaptureStepOptions,
  captureLimitations,
  captureScenePass,
  reduceFrame,
  sceneCharacterizeOptions,
} from '../../src/js/core/perceptual-capture.ts';
import {
  characterizeCapture,
  parsePerceptualEvidence,
} from '../../src/js/core/perceptual-evidence.ts';
import { sourceRevisionOf } from '../../src/js/milkdrop/experience-manifest.ts';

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

/**
 * A stand-in for the render hook and its WebGL context: each frame the hook
 * steps draws a vertical bar that moves one column to the right, `speed`
 * columns per frame, on a 16x8 drawing buffer.
 */
function fakeScene(speed: number) {
  const width = 16;
  const height = 8;
  const calls: CaptureStepOptions[] = [];
  let drawn = 0;
  const step = (options: CaptureStepOptions) => {
    calls.push(options);
    if (options.startTime === 0) drawn = 0;
    drawn += options.frames;
    return {};
  };
  const gl = {
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    readPixels(
      _x: number,
      _y: number,
      w: number,
      h: number,
      _format: number,
      _type: number,
      out: Uint8Array,
    ) {
      const bar = (drawn * speed) % w;
      for (let i = 0; i < w * h; i += 1) {
        const v = i % w === bar ? 255 : 0;
        out.set([v, v, v, 255], i * 4);
      }
    },
  } as unknown as WebGL2RenderingContext;
  return { step, gl, calls };
}

describe('captureScenePass', () => {
  test('warms up from time zero, then keeps one reduced frame per step', () => {
    const { step, gl, calls } = fakeScene(1);
    const pass = captureScenePass(step, gl, {
      frames: 3,
      warmupFrames: 5,
      deltaMs: 1000 / 60,
      beatPulse: true,
      silent: false,
      factor: 2,
    });
    expect(calls[0]).toEqual({
      frames: 5,
      deltaMs: 1000 / 60,
      startTime: 0,
      beatPulse: true,
    });
    expect(calls.slice(1)).toEqual(
      Array.from({ length: 3 }, () => ({
        frames: 1,
        deltaMs: 1000 / 60,
        beatPulse: true,
      })),
    );
    expect(pass).toMatchObject({
      width: 8,
      height: 4,
      sourceWidth: 16,
      sourceHeight: 8,
    });
    expect(pass.frames).toHaveLength(3);
    // The bar is at column 6, 7, 8 of 16, so in block 3, 3, 4 of 8.
    const lit = pass.frames.map((rgba) =>
      Array.from({ length: 8 }, (_, x) => rgba[x * 4]).findIndex((v) => v > 0),
    );
    expect(lit).toEqual([3, 3, 4]);
  });

  test('asks for silence on every call of a silent pass', () => {
    const { step, gl, calls } = fakeScene(1);
    captureScenePass(step, gl, {
      frames: 2,
      warmupFrames: 0,
      deltaMs: 20,
      beatPulse: true,
      silent: true,
      factor: 1,
    });
    // A warm-up of none still renders one frame, so the clock resets.
    expect(calls[0]).toEqual({
      frames: 1,
      deltaMs: 20,
      startTime: 0,
      referenceAudio: 'silence',
    });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.referenceAudio).toBe('silence');
      expect(call.beatPulse).toBeUndefined();
    }
  });

  test('gives the same frames on a second run', () => {
    const options = {
      frames: 4,
      warmupFrames: 2,
      deltaMs: 1000 / 60,
      beatPulse: false,
      silent: false,
      factor: 1,
    };
    const scene = fakeScene(3);
    const first = captureScenePass(scene.step, scene.gl, options);
    const second = captureScenePass(scene.step, scene.gl, options);
    expect(second.frames).toEqual(first.frames);
  });
});

describe('captureLimitations', () => {
  test('names the measured sizes when frames were reduced', () => {
    expect(
      captureLimitations({
        width: 300,
        height: 168,
        sourceWidth: 1200,
        sourceHeight: 672,
      }),
    ).toEqual([
      'Rendered at 1200x672 and reduced in linear light to 300x168 before measuring. The flash result is a screening at that size; lab:flash-audit, which reads full-size frames, is the flash authority.',
    ]);
    expect(
      captureLimitations({
        width: 960,
        height: 540,
        sourceWidth: 960,
        sourceHeight: 540,
      }),
    ).toEqual([]);
  });
});

describe('sceneCharacterizeOptions', () => {
  const SCENE = 'stims-liquid-light';
  const source = readFileSync(
    join(import.meta.dir, `../../public/milkdrop-presets/${SCENE}.milk`),
    'utf8',
  );
  const passOptions = {
    frames: 40,
    warmupFrames: 0,
    deltaMs: 1000 / 30,
    beatPulse: true,
    factor: 2,
  };

  test('makes a record that names the source and audio and passes its check', () => {
    const moving = fakeScene(1);
    const still = fakeScene(0);
    const options = sceneCharacterizeOptions({
      presetId: SCENE,
      sourceRevision: sourceRevisionOf(source),
      pass: captureScenePass(moving.step, moving.gl, {
        ...passOptions,
        silent: false,
      }),
      silentPass: captureScenePass(still.step, still.gl, {
        ...passOptions,
        silent: true,
      }),
      deltaMs: passOptions.deltaMs,
      beatPulse: true,
      warmupSeconds: 1.5,
      measuredAt: '2026-12-03T12:00:00.000Z',
    });
    expect(options.subject).toEqual({
      presetId: SCENE,
      sourceRevision: sourceRevisionOf(source),
    });
    expect(options.scenario).toEqual({
      driver: 'audio',
      seed: 0,
      audio: 'synthetic-beats',
    });
    expect(options.renderer).toBe('webgl');
    expect(options.governor).toBe('off');
    expect(options.limitations?.join(' ')).toContain(
      'Rendered at 16x8 and reduced in linear light to 8x4',
    );

    const record = characterizeCapture(options);
    expect(record.metrics.audioDependence.status).toBe('measured');
    expect(parsePerceptualEvidence(JSON.parse(JSON.stringify(record))).ok).toBe(
      true,
    );
  });
});
