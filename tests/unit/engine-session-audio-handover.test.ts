import { afterAll, describe, expect, mock, test } from 'bun:test';
import type { SimulationClock } from '../../src/js/core/simulation-clock.ts';
import type { SceneSignal } from '../../src/js/core/toy-runtime.ts';

// `mock.module()` outlives this file in a shared worker, so capture the real
// modules first and put them back afterwards (see toy-runtime-starter.test).
const RUNTIME_PATH = '../../src/js/milkdrop/runtime';
const STARTER_PATH = '../../src/js/core/toy-runtime-starter';
const realRuntime = { ...(await import(`${RUNTIME_PATH}.ts`)) };
const realStarter = { ...(await import(`${STARTER_PATH}.ts`)) };

/** A runtime stand-in recording what the engine asks of it. */
function fakeRuntime(options: { failAudio?: boolean } = {}) {
  const record = {
    held: false,
    signal: 'synthetic' as SceneSignal,
    clock: null as SimulationClock | null,
    audioStarts: 0,
  };
  const runtime = {
    toy: {},
    setFrameHold: (held: boolean) => {
      record.held = held;
    },
    stepHeldFrame: () => record.held,
    isFrameHeld: () => record.held,
    setSceneSignal: (signal: SceneSignal) => {
      record.signal = signal;
    },
    attachSimulationClock: (clock: SimulationClock | null) => {
      record.clock = clock;
    },
    startAudio: async () => {
      if (options.failAudio) throw new Error('Permission denied');
      record.audioStarts += 1;
    },
    stopAudio: () => {},
    dispose: () => {},
  };
  return { record, runtime };
}

function fakeExperience() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStateSnapshot: () => ({
      activePresetId: 'scene',
      backend: 'webgl' as const,
      status: null,
      adaptiveQuality: null,
      catalogEntries: [],
      sessionState: null,
      audioEnergy: 0,
      audioBass: 0,
      audioMid: 0,
      audioTreble: 0,
      tempoBpm: null,
      shaderExecution: null,
      appliedShaderExecution: null,
      draftUnsaved: false,
      autoplay: false,
      transitionMode: 'blend' as const,
      blendDuration: 0.3,
      rendererReady: true,
    }),
    attachRuntime: () => {},
    update: () => {},
    dispose: () => {},
    openTab: () => {},
    setActiveCollectionTag: () => {},
  };
}

async function mountWithSession(failAudio = false) {
  const fake = fakeRuntime({ failAudio });
  mock.module(RUNTIME_PATH, () => ({
    ...realRuntime,
    createMilkdropExperience: () => fakeExperience(),
  }));
  mock.module(STARTER_PATH, () => ({
    ...realStarter,
    createToyRuntimeStarter: () => () => fake.runtime,
  }));
  const { createMilkdropEngineAdapter } = await import(
    `../../src/js/frontend/engine/milkdrop-engine-session.ts?ts=${Date.now()}-${Math.random()}`
  );
  const engine = createMilkdropEngineAdapter();
  await engine.mount(document.createElement('div'), {
    presetId: null,
    collectionTag: null,
    panel: null,
    audioSource: null,
    agentMode: false,
    previewMode: false,
    visualDriver: 'autonomous',
    seed: 3,
    reducedMotion: false,
  });
  return { engine, record: fake.record };
}

afterAll(() => {
  mock.module(RUNTIME_PATH, () => realRuntime);
  mock.module(STARTER_PATH, () => realStarter);
});

describe('engine session handing an autonomous session to audio', () => {
  test('starting audio from a paused session releases the frozen picture', async () => {
    const { engine, record } = await mountWithSession();
    engine.startVisualMotion();
    engine.setPlaybackPaused(true);
    expect(record.held).toBe(true);
    expect(record.signal).toBe('absent');

    await engine.setAudioSource({ source: 'demo' });

    expect(record.audioStarts).toBe(1);
    // The audio loop drives the picture: no hold, no session clock, and the
    // silent signal is gone.
    expect(record.held).toBe(false);
    expect(record.clock).toBeNull();
    expect(record.signal).not.toBe('absent');
    expect(engine.getVisualSessionClock()).toBeNull();
    engine.dispose();
  });

  test('a preview that never started also hands over to audio', async () => {
    const { engine, record } = await mountWithSession();
    expect(record.held).toBe(true);
    await engine.setAudioSource({ source: 'demo' });
    expect(record.held).toBe(false);
    expect(engine.getVisualSessionClock()).toBeNull();
    engine.dispose();
  });

  test('audio that fails to start leaves the session as it was', async () => {
    const { engine, record } = await mountWithSession(true);
    engine.startVisualMotion();
    engine.setPlaybackPaused(true);
    await expect(
      engine.setAudioSource({ source: 'microphone' }),
    ).rejects.toThrow('Permission denied');
    expect(record.held).toBe(true);
    expect(record.signal).toBe('absent');
    expect(engine.getVisualSessionClock()).not.toBeNull();
    engine.dispose();
  });

  test('a second song or microphone of the same kind is started, not ignored', async () => {
    const { engine, record } = await mountWithSession();
    for (const source of ['file', 'microphone'] as const) {
      const before = record.audioStarts;
      const first = { getTracks: () => [] } as unknown as MediaStream;
      const second = { getTracks: () => [] } as unknown as MediaStream;
      await engine.setAudioSource({ source, stream: first });
      await engine.setAudioSource({ source, stream: first });
      expect(record.audioStarts).toBe(before + 1);
      await engine.setAudioSource({ source, stream: second });
      expect(record.audioStarts).toBe(before + 2);
    }
    engine.dispose();
  });
});
