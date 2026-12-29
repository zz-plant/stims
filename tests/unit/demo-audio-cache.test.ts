import { afterEach, beforeEach, expect, test } from 'bun:test';
import { importFresh, replaceProperty } from '../test-helpers.ts';

type AudioHandler = typeof import('../../src/js/core/audio-handler.ts');

/** An audio graph node that accepts anything the demo asks of it. */
function fakeNode(): Record<string, unknown> {
  const param = () => ({
    value: 0,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
    cancelScheduledValues: () => {},
  });
  return new Proxy({} as Record<string | symbol, unknown>, {
    get(target, key) {
      if (!(key in target)) {
        target[key] =
          key === 'gain' ||
          key === 'frequency' ||
          key === 'Q' ||
          key === 'detune' ||
          key === 'playbackRate'
            ? param()
            : () => {};
      }
      return target[key];
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

/** Each context's close() waits until the test lets it finish. */
const pendingCloses: Array<() => void> = [];

class SlowClosingAudioContext {
  currentTime = 0;
  sampleRate = 48_000;
  state = 'running';
  destination = fakeNode();
  createGain = fakeNode;
  createOscillator = fakeNode;
  createBufferSource = fakeNode;
  createBiquadFilter = fakeNode;
  createBuffer = (_channels: number, length: number) => ({
    getChannelData: () => new Float32Array(length),
  });
  createMediaStreamDestination = () => ({ stream: { id: Math.random() } });
  resume = async () => {};
  close = () =>
    new Promise<void>((resolve) => {
      pendingCloses.push(resolve);
    });
}

let restoreAudioContext = () => {};
let handler: AudioHandler;

beforeEach(async () => {
  restoreAudioContext = replaceProperty(
    globalThis,
    'AudioContext',
    SlowClosingAudioContext,
  );
  handler = await importFresh<AudioHandler>(
    '../../src/js/core/audio-handler.ts',
  );
});

afterEach(() => {
  for (const finish of pendingCloses.splice(0)) finish();
  restoreAudioContext();
});

/**
 * Demo, then another source, then demo again (#2001). The first demo's
 * close is asynchronous, and the second asked for the shared demo while it
 * was still closing.
 */
test('a demo started while the last one closes gets a live stream of its own', async () => {
  const first = handler.getCachedDemoAudioStream();
  const closing = first.cleanup();

  const second = handler.getCachedDemoAudioStream();
  expect(second.stream).not.toBe(first.stream);

  for (const finish of pendingCloses.splice(0)) finish();
  await closing;

  // The old close finishing must not drop the new demo from the cache.
  const third = handler.getCachedDemoAudioStream();
  expect(third.stream).toBe(second.stream);
  const released = Promise.all([second.cleanup(), third.cleanup()]);
  for (const finish of pendingCloses.splice(0)) finish();
  await released;
});
