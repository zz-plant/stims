import { afterEach, expect, test } from 'bun:test';
import {
  __milkdropCapturedVideoTextureTestUtils,
  clearMilkdropCapturedVideoStream,
  setMilkdropCapturedVideoCropTarget,
} from '../../src/js/core/services/captured-video-texture.ts';
import { importFresh, replaceProperty } from '../test-helpers.ts';

let restoreInnerWidth = () => {};
let restoreInnerHeight = () => {};

afterEach(() => {
  restoreInnerWidth();
  restoreInnerHeight();
  restoreInnerWidth = () => {};
  restoreInnerHeight = () => {};
  clearMilkdropCapturedVideoStream();
  document.body.innerHTML = '';
});

test('captured video source crop stays inside video dimensions at viewport edges', () => {
  restoreInnerWidth = replaceProperty(window, 'innerWidth', 1000);
  restoreInnerHeight = replaceProperty(window, 'innerHeight', 500);
  window.dispatchEvent(new Event('resize'));

  const target = document.createElement('div');
  target.getBoundingClientRect = () =>
    ({
      left: 950,
      top: 450,
      right: 1000,
      bottom: 500,
      width: 50,
      height: 50,
      x: 950,
      y: 450,
      toJSON: () => ({}),
    }) as DOMRect;
  setMilkdropCapturedVideoCropTarget(target);

  const source = __milkdropCapturedVideoTextureTestUtils.resolveSourceRect({
    videoWidth: 200,
    videoHeight: 100,
  } as HTMLVideoElement);

  expect(source.sx + source.sw).toBeLessThanOrEqual(200);
  expect(source.sy + source.sh).toBeLessThanOrEqual(100);
});

test('captured video limits use smaller mobile caps and lower fallback upload cadence', () => {
  const mobile =
    __milkdropCapturedVideoTextureTestUtils.resolveCapturedVideoLimits(true);
  const desktop =
    __milkdropCapturedVideoTextureTestUtils.resolveCapturedVideoLimits(false);

  expect(mobile.maxWidth).toBeLessThan(desktop.maxWidth);
  expect(mobile.maxHeight).toBeLessThan(desktop.maxHeight);
  expect(mobile.fallbackFrameIntervalMs).toBeGreaterThan(
    desktop.fallbackFrameIntervalMs,
  );
});

/**
 * Chrome can leave play() pending for good on the detached capture element
 * (a background tab, #2001). The source switch waits on this call, and while
 * it waited every later switch was refused as "still starting".
 */
test('a capture whose play() never settles still finishes starting', async () => {
  // The service creates its element lazily, so stub play() on the prototype
  // that element will be made from.
  const restorePlay = replaceProperty(
    Object.getPrototypeOf(document.createElement('video')),
    'play',
    () => new Promise<void>(() => {}),
  );
  const track = {
    kind: 'video',
    readyState: 'live',
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  // The DOM's own MediaStream, since the element's srcObject setter checks
  // the type, carrying a stand-in video track.
  const DomMediaStream = (
    window as unknown as { MediaStream: typeof MediaStream }
  ).MediaStream;
  const stream = Object.assign(new DomMediaStream(), {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  }) as unknown as MediaStream;

  // Fresh, because other suites replace this module process-wide.
  const service = await importFresh<
    typeof import('../../src/js/core/services/captured-video-texture.ts')
  >('../../src/js/core/services/captured-video-texture.ts');
  try {
    const hung = Symbol('hung');
    const outcome = await Promise.race([
      service.setMilkdropCapturedVideoStream(stream),
      new Promise<typeof hung>((resolve) => setTimeout(resolve, 3000, hung)),
    ]);
    expect(outcome).toBe(true);
  } finally {
    service.clearMilkdropCapturedVideoStream();
    restorePlay();
  }
});
