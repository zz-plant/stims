/**
 * Experience configurations (#1790) through the engine session: a link
 * restores its scene, driver and seed and plays on the session clock;
 * stopping, audio and remounts leave nothing running; saving and sharing
 * describe what the stage shows.
 */
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimulationClock } from '../../src/js/core/simulation-clock.ts';
import type { SceneSignal } from '../../src/js/core/toy-runtime.ts';
import { EXPERIENCE_CONFIGS_STORAGE_KEY } from '../../src/js/frontend/engine/experience-configurations.ts';
import {
  createExperienceManifest,
  decodeExperienceManifest,
  type ExperienceManifest,
  encodeExperienceManifest,
} from '../../src/js/milkdrop/experience-manifest.ts';
import { findReferenceExperience } from '../../src/js/milkdrop/reference-experiences.ts';

const RUNTIME_PATH = '../../src/js/milkdrop/runtime';
const STARTER_PATH = '../../src/js/core/toy-runtime-starter';
const realRuntime = { ...(await import(`${RUNTIME_PATH}.ts`)) };
const realStarter = { ...(await import(`${STARTER_PATH}.ts`)) };

const SCENE_ID = 'stims-living-geometry';
const living = findReferenceExperience(SCENE_ID);
if (!living) throw new Error('missing Living Geometry');
const bundled = readFileSync(
  join(import.meta.dir, `../../public/milkdrop-presets/${SCENE_ID}.milk`),
  'utf8',
);

function manifest(): ExperienceManifest {
  const result = createExperienceManifest({
    id: 'slow-coral',
    title: 'Slow coral',
    experience: living as NonNullable<typeof living>,
    source: bundled,
    driver: 'touch',
    seed: 99,
    parameters: { growth: 0.05 },
    modulators: [
      {
        target: 'perturbation',
        source: { kind: 'lfo', shape: 'sine', hz: 0.2, phase: 0 },
        depth: 0.3,
      },
    ],
  });
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.manifest;
}

function fakeRuntime() {
  const record = {
    held: false,
    signal: 'synthetic' as SceneSignal,
    clock: null as SimulationClock | null,
  };
  const runtime = {
    toy: {},
    setFrameHold: (held: boolean) => {
      record.held = held;
    },
    stepHeldFrame: () => {
      // A held frame advances the attached clock by one step, as the real
      // runtime does.
      if (!record.held) return false;
      record.clock?.step();
      return true;
    },
    isFrameHeld: () => record.held,
    setSceneSignal: (signal: SceneSignal) => {
      record.signal = signal;
    },
    attachSimulationClock: (clock: SimulationClock | null) => {
      record.clock = clock;
    },
    startAudio: async () => {},
    stopAudio: () => {},
    dispose: () => {},
  };
  return { record, runtime };
}

function fakeExperience(options: { original: string | null }) {
  const listeners = new Set<() => void>();
  const state = { activePresetId: null as string | null };
  const fields: Record<string, number>[] = [];
  // The VM's per-frame base, as setLiveField leaves it.
  const live = new Map<string, number>();
  const selections: string[] = [];
  const discardedDrafts: string[] = [];
  return {
    discardedDrafts,
    fields,
    live,
    selections,
    state,
    controller: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getStateSnapshot: () => ({
        activePresetId: state.activePresetId,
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
      setLiveField: (variable: string, value: number) => {
        fields.push({ [variable]: value });
        live.set(variable, value);
      },
      getBaseLiveField: (variable: string) => live.get(variable),
      getOriginalPresetSource: async () => options.original,
      getActiveCompiledPreset: () =>
        state.activePresetId
          ? { source: { id: state.activePresetId, raw: bundled } }
          : null,
      selectPreset: async (
        id: string,
        options?: { discardDraft?: boolean },
      ) => {
        selections.push(id);
        if (options?.discardDraft) discardedDrafts.push(id);
        // Loading a preset gives the VM fresh state.
        live.clear();
        state.activePresetId = id;
        for (const listener of listeners) listener();
      },
      attachRuntime: () => {},
      update: () => {},
      dispose: () => {},
      openTab: () => {},
      setActiveCollectionTag: () => {},
    },
  };
}

async function mount(
  token: string | null,
  {
    original = bundled,
    presetId = SCENE_ID,
    visualDriver = null,
  }: {
    original?: string | null;
    presetId?: string | null;
    visualDriver?: 'autonomous' | null;
  } = {},
) {
  const fake = fakeRuntime();
  const experience = fakeExperience({ original });
  experience.state.activePresetId = presetId;
  mock.module(RUNTIME_PATH, () => ({
    ...realRuntime,
    createMilkdropExperience: (opts: { initialPresetId?: string }) => {
      if (!experience.state.activePresetId && opts.initialPresetId) {
        experience.state.activePresetId = opts.initialPresetId;
      }
      return experience.controller;
    },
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
    presetId,
    collectionTag: null,
    panel: null,
    audioSource: null,
    agentMode: false,
    previewMode: false,
    visualDriver,
    seed: null,
    reducedMotion: false,
    configurationToken: token,
  });
  // Let the bundled source be read.
  await Promise.resolve();
  await Promise.resolve();
  return { engine, record: fake.record, experience };
}

afterEach(() => localStorage.removeItem(EXPERIENCE_CONFIGS_STORAGE_KEY));
afterAll(() => {
  mock.module(RUNTIME_PATH, () => realRuntime);
  mock.module(STARTER_PATH, () => realStarter);
});

describe('engine session with an experience configuration', () => {
  test('a link restores its driver and seed, shows its values in the preview and plays on the clock', async () => {
    const { engine, record, experience } = await mount(
      encodeExperienceManifest(manifest()),
    );
    const snapshot = engine.getSnapshot();
    expect(snapshot.visualSession).toMatchObject({
      driver: 'touch',
      seed: 99,
      phase: 'preview',
    });
    expect(snapshot.experienceConfiguration).toMatchObject({
      state: 'active',
      title: 'Slow coral',
    });
    expect(snapshot.configurableScene).toBe('Living Geometry');
    // The held preview already shows the configured starting values.
    expect(experience.fields).toContainEqual({ growth: 0.05 });

    engine.startVisualMotion();
    const clock = record.clock;
    if (!clock) throw new Error('no clock attached');
    const before = experience.fields.length;
    clock.tick(0);
    clock.tick(500);
    const written = experience.fields.slice(before);
    expect(written.length).toBeGreaterThan(0);
    const perturbation = written
      .map((entry) => entry.perturbation)
      .filter((value) => value !== undefined);
    expect(new Set(perturbation).size).toBeGreaterThan(1);
    engine.dispose();
  });

  test('a link with only a configuration opens its own scene', async () => {
    const { engine } = await mount(encodeExperienceManifest(manifest()), {
      presetId: null,
    });
    expect(engine.getSnapshot().activePresetId).toBe(SCENE_ID);
    engine.dispose();
  });

  test('a different bundled revision is refused, and the clock writes nothing', async () => {
    const { engine, record, experience } = await mount(
      encodeExperienceManifest(manifest()),
      { original: `${bundled}\n// a later revision` },
    );
    const status = engine.getSnapshot().experienceConfiguration;
    expect(status?.state).toBe('error');
    engine.startVisualMotion();
    const before = experience.fields.length;
    record.clock?.tick(0);
    record.clock?.tick(500);
    expect(experience.fields.length).toBe(before);
    engine.dispose();
  });

  test('an unreadable link says why and still opens a session without sound', async () => {
    const { engine } = await mount('x1~garbage');
    const snapshot = engine.getSnapshot();
    expect(snapshot.experienceConfiguration?.state).toBe('error');
    expect(snapshot.visualSession?.phase).toBe('preview');
    engine.dispose();
  });

  test('stopping the session and remounting leave no modulation running', async () => {
    const { engine, record, experience } = await mount(
      encodeExperienceManifest(manifest()),
    );
    engine.startVisualMotion();
    const clock = record.clock;
    if (!clock) throw new Error('no clock attached');
    engine.stopVisualSession();
    expect(engine.getSnapshot().experienceConfiguration).toBeNull();
    expect(record.clock).toBeNull();
    // Even a stale reference to the old clock no longer drives anything.
    const before = experience.fields.length;
    clock.tick(1000);
    clock.tick(2000);
    expect(experience.fields.length).toBe(before);
    engine.dispose();
  });

  test('saving keeps the configuration on the device and a link round-trips it', async () => {
    const original = manifest();
    const { engine } = await mount(encodeExperienceManifest(original));
    const saved = await engine.saveExperienceConfiguration('Evening coral');
    expect(saved).toEqual({
      ok: true,
      id: 'evening-coral',
      name: 'Evening coral',
    });
    expect(engine.listSavedExperienceConfigurations()).toEqual([
      expect.objectContaining({ id: 'evening-coral', name: 'Evening coral' }),
    ]);
    const stored = localStorage.getItem(EXPERIENCE_CONFIGS_STORAGE_KEY) ?? '';
    expect(stored).not.toContain('stageBrightness');

    const link = await engine.getExperienceConfigurationLink();
    if (!link.ok) throw new Error(link.message);
    expect(link.presetId).toBe(SCENE_ID);
    expect(link.driver).toBe('touch');
    const decoded = decodeExperienceManifest(link.token);
    if (!decoded.ok) throw new Error(decoded.errors.join('\n'));
    expect(decoded.manifest).toMatchObject({
      seed: original.seed,
      parameters: original.parameters,
      modulators: original.modulators,
      source: original.source,
    });

    // Restoring opens a fresh preview with the saved seed.
    engine.startVisualMotion();
    expect(engine.loadSavedExperienceConfiguration('evening-coral')).toBe(true);
    expect(engine.getSnapshot().visualSession).toMatchObject({
      phase: 'preview',
      seed: 99,
    });
    expect(engine.loadSavedExperienceConfiguration('gone')).toBe(false);

    expect(engine.deleteSavedExperienceConfiguration('evening-coral')).toBe(
      true,
    );
    expect(engine.listSavedExperienceConfigurations()).toEqual([]);
    expect(engine.loadSavedExperienceConfiguration('evening-coral')).toBe(
      false,
    );
    engine.dispose();
  });

  test('restoring the scene on stage reloads it, then writes the starting values', async () => {
    const original = manifest();
    const { engine, experience } = await mount(
      encodeExperienceManifest(original),
    );
    const saved = await engine.saveExperienceConfiguration('Evening coral');
    expect(saved.ok).toBe(true);
    engine.startVisualMotion();
    experience.selections.length = 0;
    expect(engine.loadSavedExperienceConfiguration('evening-coral')).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(experience.selections).toEqual([SCENE_ID]);
    // The configuration was saved against the shipped scene, so an edited
    // draft of it is overwritten rather than run under its name.
    expect(experience.discardedDrafts).toEqual([SCENE_ID]);
    // The reload cleared the VM; the configuration's value is back on it.
    expect(experience.live.get('growth')).toBe(0.05);
    engine.dispose();
  });

  test('saving captures a control moved live, not the value in the source', async () => {
    const { engine } = await mount(null, { visualDriver: 'autonomous' });
    engine.startVisualMotion();
    const scene = living as NonNullable<typeof living>;
    const growth = scene.controls.find((c) => c.variable === 'growth');
    if (!growth) throw new Error('Living Geometry declares no growth');
    const moved = growth.min + (growth.max - growth.min) * 0.25;
    engine.updateFieldLive('growth', moved);
    const link = await engine.getExperienceConfigurationLink();
    if (!link.ok) throw new Error(link.message);
    const decoded = decodeExperienceManifest(link.token);
    if (!decoded.ok) throw new Error(decoded.errors.join('\n'));
    expect(decoded.manifest.parameters.growth).toBeCloseTo(moved, 6);
    engine.dispose();
  });

  test('an overwrite the store refuses is reported as not saved', async () => {
    const { engine } = await mount(null, { visualDriver: 'autonomous' });
    engine.startVisualMotion();
    expect((await engine.saveExperienceConfiguration('Evening coral')).ok).toBe(
      true,
    );
    // Changed settings under the same name, and a store that refuses them:
    // the earlier entry is still there, but it isn't what was asked for.
    engine.updateFieldLive('growth', 0.06);
    const real = globalThis.localStorage;
    const full = {
      getItem: (key: string) => real.getItem(key),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (key: string) => real.removeItem(key),
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: full,
      configurable: true,
      writable: true,
    });
    try {
      const again = await engine.saveExperienceConfiguration('Evening coral');
      expect(again.ok).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: real,
        configurable: true,
        writable: true,
      });
    }
    engine.dispose();
  });

  test('presets that are not reference scenes offer nothing to save', async () => {
    const { engine } = await mount(null, {
      presetId: 'some-classic',
      visualDriver: 'autonomous',
    });
    engine.startVisualMotion();
    expect(engine.getSnapshot().configurableScene).toBeNull();
    const saved = await engine.saveExperienceConfiguration('Nope');
    expect(saved.ok).toBe(false);
    engine.dispose();
  });
});
