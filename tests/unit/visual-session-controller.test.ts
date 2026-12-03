import { describe, expect, test } from 'bun:test';
import type { SimulationClock } from '../../src/js/core/simulation-clock.ts';
import type { SceneSignal } from '../../src/js/core/toy-runtime.ts';
import { createVisualSessionController } from '../../src/js/frontend/engine/visual-session-controller.ts';

/** A stand-in runtime that records what the controller asks of it. */
function fakeRuntime() {
  const record = {
    held: false,
    steps: 0,
    signal: 'synthetic' as SceneSignal,
    clock: null as SimulationClock | null,
  };
  return {
    record,
    runtime: {
      setFrameHold: (held: boolean) => {
        record.held = held;
      },
      stepHeldFrame: () => {
        if (!record.held) return false;
        record.steps += 1;
        return true;
      },
      isFrameHeld: () => record.held,
      setSceneSignal: (signal: SceneSignal) => {
        record.signal = signal;
      },
      attachSimulationClock: (clock: SimulationClock | null) => {
        record.clock = clock;
      },
    },
  };
}

describe('visual session controller', () => {
  test('a new session holds one stationary frame on silence', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    const state = controller.begin({ driver: 'autonomous', seed: 4 });
    expect(state.phase).toBe('preview');
    expect(record).toMatchObject({ held: true, steps: 1, signal: 'absent' });
    expect(record.clock).toBe(controller.getClock());
    expect(controller.getClock()?.isPaused()).toBe(true);
    expect(controller.getClock()?.seed).toBe(4);
  });

  test('start releases the hold and runs the clock; pause holds both', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.begin({});
    controller.start();
    expect(record.held).toBe(false);
    expect(controller.getClock()?.isPaused()).toBe(false);
    controller.pause();
    expect(record.held).toBe(true);
    expect(controller.getClock()?.isPaused()).toBe(true);
    expect(controller.wantsHold()).toBe(true);
  });

  test('the scene stays on silence even when modulation is switched on', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.begin({});
    controller.start();
    controller.setAudioModulation(true);
    expect(record.signal).toBe('absent');
  });

  test('refreshStill draws one more frame only while held', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.begin({});
    expect(controller.refreshStill()).toBe(true);
    expect(record.steps).toBe(2);
    controller.start();
    expect(controller.refreshStill()).toBe(false);
  });

  test('stop hands the runtime back to its ordinary drivers', () => {
    const { record, runtime } = fakeRuntime();
    const changes: Array<string | null> = [];
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
      onChange: (state) => changes.push(state?.phase ?? null),
    });
    controller.begin({});
    controller.stop();
    expect(record).toMatchObject({
      held: false,
      signal: 'synthetic',
      clock: null,
    });
    expect(controller.getState()).toBeNull();
    expect(changes.at(-1)).toBeNull();
  });
});

describe('visual session controller and a late renderer', () => {
  test('a held preview gets another still frame once the renderer is ready', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.noteRendererReady(false);
    controller.begin({ driver: 'still' });
    // The first stationary frame went out before anything could draw it.
    expect(record.steps).toBe(1);
    expect(controller.noteRendererReady(false)).toBe(false);
    expect(controller.noteRendererReady(true)).toBe(true);
    expect(record.steps).toBe(2);
    // Only the transition queues a frame; repeats do not advance the still.
    expect(controller.noteRendererReady(true)).toBe(false);
    expect(record.steps).toBe(2);
  });

  test('a running session is not stepped when the renderer arrives', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.begin({ driver: 'autonomous' });
    controller.start();
    expect(controller.noteRendererReady(true)).toBe(false);
    expect(record.steps).toBe(1);
  });

  test('a renderer rebuilt during a held preview refreshes it again', () => {
    const { record, runtime } = fakeRuntime();
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
    });
    controller.begin({ driver: 'autonomous' });
    controller.noteRendererReady(true);
    controller.noteRendererReady(false);
    controller.noteRendererReady(true);
    expect(record.steps).toBe(3);
  });

  test('onAdvance hears every frame the runtime advances, and nothing else', () => {
    const { record, runtime } = fakeRuntime();
    const times: number[] = [];
    const controller = createVisualSessionController({
      getRuntime: () => runtime,
      onAdvance: (tick) => times.push(tick.time),
    });
    controller.begin({ driver: 'autonomous', seed: 3 });
    const attached = record.clock;
    if (!attached) throw new Error('no clock attached');
    // The controller still reports the session's own clock.
    expect(controller.getClock()?.seed).toBe(3);
    expect(attached.seed).toBe(3);
    // Pausing, resuming and reading the clock are not advances.
    attached.snapshot();
    expect(times).toEqual([]);
    controller.start();
    attached.tick(0);
    attached.tick(16);
    attached.step();
    expect(times).toHaveLength(3);
    expect(times[2]).toBeGreaterThan(times[0] ?? 0);
    controller.stop();
    expect(record.clock).toBeNull();
  });
});
