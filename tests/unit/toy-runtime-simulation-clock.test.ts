import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * The runtime side of sessions without sound (issue #1788): the scene reads
 * silence instead of the decorative sine spectrum, an attached clock owns
 * frame time without making the picture jump, and pausing that clock freezes
 * the scene.
 */

mock.module('../../src/js/core/web-toy', () => ({
  default: class FakeWebToy {
    renderer = {
      setAnimationLoop: mock(() => {}),
    };
    updateRendererSettings() {}
    stopAudio() {}
    dispose() {}
  },
}));

mock.module('../../src/js/core/toy-audio', () => ({
  startToyAudio: async (toy: unknown) => ({
    toy,
    analyser: null,
    time: 0,
    realTimeMs: 0,
  }),
  resolveToyAudioOptions: () => ({}),
}));

mock.module('../../src/js/core/animation-loop', () => ({
  getContextFrequencyData: () => new Uint8Array(8),
}));

const freshImport = async () =>
  import(`../../src/js/core/toy-runtime.ts?ts=${Date.now()}-${Math.random()}`);

interface SeenFrame {
  time: number;
  maxBin: number;
  waveform: number[];
}

describe('toy runtime with a simulation clock', () => {
  const rafCallbacks: Array<FrameRequestCallback> = [];
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;
  let wall = 0;

  beforeEach(() => {
    rafCallbacks.length = 0;
    wall = performance.now();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  });

  const pump = (count: number) => {
    for (let i = 0; i < count; i += 1) {
      wall += 1000 / 60;
      const pending = rafCallbacks.splice(0, rafCallbacks.length);
      for (const cb of pending) cb(wall);
    }
  };

  const setup = async () => {
    const { createToyRuntime } = await freshImport();
    const { createSimulationClock } = await import(
      '../../src/js/core/simulation-clock.ts'
    );
    const frames: SeenFrame[] = [];
    const runtime = createToyRuntime({
      container: document.createElement('div'),
      performance: { applyRendererSettings: false },
      plugins: [
        {
          update: (frame: {
            time: number;
            frequencyData: Uint8Array;
            waveformData: Uint8Array;
          }) => {
            frames.push({
              time: frame.time,
              maxBin: Math.max(0, ...frame.frequencyData),
              waveform: [...new Set(frame.waveformData)],
            });
          },
        },
      ],
    });
    return { runtime, frames, createSimulationClock };
  };

  test('the absent signal feeds silence, never the decorative spectrum', async () => {
    const { runtime, frames } = await setup();
    runtime.resumePreview?.();
    pump(10);
    expect(frames.some((frame) => frame.maxBin > 0)).toBe(true);

    runtime.setSceneSignal?.('absent');
    expect(runtime.getSceneSignal?.()).toBe('absent');
    frames.length = 0;
    pump(10);
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame.maxBin).toBe(0);
      expect(frame.waveform).toEqual([128]);
    }
  });

  test('attaching a clock continues from the current picture', async () => {
    const { runtime, frames, createSimulationClock } = await setup();
    runtime.resumePreview?.();
    pump(30);
    const before = frames.at(-1)?.time ?? 0;
    expect(before).toBeGreaterThan(0);

    const clock = createSimulationClock({ seed: 2 });
    runtime.attachSimulationClock?.(clock);
    frames.length = 0;
    pump(10);
    const times = frames.map((frame) => frame.time);
    expect(times[0]).toBeGreaterThanOrEqual(before);
    // No rewind and no lurch: each frame moves forward by at most the clamp.
    for (let i = 1; i < times.length; i += 1) {
      const delta = (times[i] ?? 0) - (times[i - 1] ?? 0);
      expect(delta).toBeGreaterThanOrEqual(0);
      expect(delta).toBeLessThanOrEqual(0.1);
    }
    expect((times.at(-1) ?? 0) - before).toBeGreaterThan(0);
  });

  test('a paused clock freezes the scene; resume carries on without a jump', async () => {
    const { runtime, frames, createSimulationClock } = await setup();
    const clock = createSimulationClock();
    runtime.resumePreview?.();
    runtime.attachSimulationClock?.(clock);
    pump(10);
    const lastRunning = frames.at(-1)?.time ?? 0;

    clock.pause();
    frames.length = 0;
    pump(20);
    expect(frames).toHaveLength(0);

    wall += 60_000; // a minute away
    clock.resume();
    pump(5);
    expect(frames.length).toBeGreaterThan(0);
    expect((frames.at(-1)?.time ?? 0) - lastRunning).toBeLessThan(0.2);
  });

  test('detaching hands frame time back to the frame drivers', async () => {
    const { runtime, frames, createSimulationClock } = await setup();
    const clock = createSimulationClock();
    runtime.resumePreview?.();
    runtime.attachSimulationClock?.(clock);
    clock.pause();
    pump(5);
    expect(frames).toHaveLength(0);
    runtime.attachSimulationClock?.(null);
    pump(5);
    expect(frames.length).toBeGreaterThan(0);
  });
});
