import { afterEach, describe, expect, mock, test } from 'bun:test';
import { notifyFrameDrawn } from '../../src/js/core/frame-drawn.ts';
import {
  isWebGLCanvas,
  markWebGLCanvas,
} from '../../src/js/core/webgl-canvas-registry.ts';
import { captureStagePicture } from '../../src/js/frontend/hooks/use-preset-previews.ts';
import { encodePresetPreviewImage } from '../../src/js/milkdrop/preset-preview.ts';

/** A canvas that keeps its first context type, as a browser's does. */
function createStageCanvas() {
  const asked: string[] = [];
  let bound: string | null = null;
  const canvas = {
    width: 4,
    height: 4,
    getContext: mock((kind: string) => {
      asked.push(kind);
      bound ??= kind;
      return bound === kind ? {} : null;
    }),
    toDataURL: () => 'data:image/webp;stage',
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, asked };
}

const realCreateElement = document.createElement.bind(document);
afterEach(() => {
  document.createElement = realCreateElement;
});

/** The 2D copy the encoder reads; `pixels()` is what the stage shows then. */
function stubCopyCanvas(pixels: () => Uint8ClampedArray) {
  document.createElement = ((tag: string) =>
    tag === 'canvas'
      ? {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: () => {},
            getImageData: () => ({ data: pixels() }),
          }),
          toDataURL: () => 'data:image/webp;copy',
        }
      : realCreateElement(tag)) as typeof document.createElement;
}

const BLANK = new Uint8ClampedArray(4 * 4 * 4);
const PAINTED = BLANK.map((_, index) => (index % 8 < 4 ? 200 : 20));

describe('photographing the stage', () => {
  test('never claims a canvas its renderer has not claimed yet', () => {
    const { canvas, asked } = createStageCanvas();
    stubCopyCanvas(() => BLANK);

    expect(encodePresetPreviewImage(canvas, { requirePainted: true })).toBe('');
    encodePresetPreviewImage(canvas);

    expect(asked).toEqual([]);
    expect(canvas.getContext('webgpu')).not.toBeNull();
  });

  test('reads the pixels of a canvas a WebGL renderer owns', () => {
    const { canvas, asked } = createStageCanvas();
    expect(isWebGLCanvas(canvas)).toBe(false);
    markWebGLCanvas(canvas);
    expect(isWebGLCanvas(canvas)).toBe(true);

    encodePresetPreviewImage(canvas);

    expect(asked[0]).toBe('webgl2');
  });

  test('waits past empty frames for the first real picture', async () => {
    const { canvas, asked } = createStageCanvas();
    let frame = 0;
    stubCopyCanvas(() => (frame > 2 ? PAINTED : BLANK));
    const loop = setInterval(() => {
      frame += 1;
      notifyFrameDrawn(frame);
    }, 2);

    const picture = await captureStagePicture(canvas, 5);
    clearInterval(loop);

    expect(picture).toBe('data:image/webp;copy');
    expect(asked).toEqual([]);
  });

  test('gives up without a picture when nothing is drawn', async () => {
    const { canvas, asked } = createStageCanvas();
    expect(await captureStagePicture(canvas, 1)).toBeNull();
    expect(asked).toEqual([]);
  });
});
