/**
 * Saved experience configurations (#1790) and their modulation on a real
 * simulation clock.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSimulationClock } from '../../src/js/core/simulation-clock.ts';
import {
  deleteSavedConfiguration,
  duplicateConfiguration,
  EXPERIENCE_CONFIGS_STORAGE_KEY,
  findSavedConfiguration,
  MAX_SAVED_CONFIGURATIONS,
  readSavedConfigurations,
  saveConfiguration,
} from '../../src/js/frontend/engine/experience-configurations.ts';
import {
  createExperienceManifest,
  type ExperienceManifest,
} from '../../src/js/milkdrop/experience-manifest.ts';
import { evaluateExperience } from '../../src/js/milkdrop/experience-modulation.ts';
import { findReferenceExperience } from '../../src/js/milkdrop/reference-experiences.ts';

const living = findReferenceExperience('stims-living-geometry');
if (!living) throw new Error('missing Living Geometry');
const livingSource = readFileSync(
  join(
    import.meta.dir,
    '../../public/milkdrop-presets/stims-living-geometry.milk',
  ),
  'utf8',
);

function manifest(id: string, growth = 0.04): ExperienceManifest {
  const result = createExperienceManifest({
    id,
    experience: living as NonNullable<typeof living>,
    source: livingSource,
    driver: 'autonomous',
    seed: 99,
    parameters: { growth },
    modulators: [
      {
        target: 'perturbation',
        source: { kind: 'lfo', shape: 'sine', hz: 0.1, phase: 0 },
        depth: 0.3,
      },
    ],
    constraints: {},
  });
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.manifest;
}

describe('saved configurations', () => {
  beforeEach(() => localStorage.removeItem(EXPERIENCE_CONFIGS_STORAGE_KEY));
  afterEach(() => localStorage.removeItem(EXPERIENCE_CONFIGS_STORAGE_KEY));

  test('save and reload restores the same declared starting state', () => {
    const original = manifest('slow-coral');
    saveConfiguration('Slow coral', original, 1000);
    expect(findSavedConfiguration('slow-coral')).toEqual({
      name: 'Slow coral',
      manifest: original,
      savedAt: 1000,
    });
  });

  test('saving under the same id replaces it; newest comes first', () => {
    saveConfiguration('A', manifest('a'), 1);
    saveConfiguration('B', manifest('b'), 2);
    saveConfiguration('A again', manifest('a', 0.05), 3);
    const saved = readSavedConfigurations();
    expect(saved.map((entry) => entry.manifest.id)).toEqual(['a', 'b']);
    expect(saved[0]?.manifest.parameters.growth).toBe(0.05);
  });

  test('duplicate saves a copy under a new id and leaves the original alone', () => {
    saveConfiguration('Coral', manifest('coral'), 1);
    const copy = duplicateConfiguration('coral', 2);
    expect(copy?.manifest.id).toBe('coral-copy');
    expect(copy?.name).toBe('Coral (copy)');
    expect(duplicateConfiguration('coral', 3)?.manifest.id).toBe(
      'coral-copy-2',
    );
    expect(findSavedConfiguration('coral')?.manifest).toEqual(
      manifest('coral'),
    );
    expect(duplicateConfiguration('missing')).toBeNull();
  });

  test('delete removes only that configuration', () => {
    saveConfiguration('A', manifest('a'), 1);
    saveConfiguration('B', manifest('b'), 2);
    deleteSavedConfiguration('a');
    expect(readSavedConfigurations().map((entry) => entry.manifest.id)).toEqual(
      ['b'],
    );
  });

  test('a tampered store loads only the entries that still validate', () => {
    saveConfiguration('Good', manifest('good'), 1);
    const stored = JSON.parse(
      localStorage.getItem(EXPERIENCE_CONFIGS_STORAGE_KEY) ?? '{}',
    );
    stored.configurations.push({
      name: 'Bad',
      manifest: {
        ...stored.configurations[0].manifest,
        parameters: { growth: 9 },
      },
      savedAt: 2,
    });
    stored.configurations.push('not an entry');
    localStorage.setItem(
      EXPERIENCE_CONFIGS_STORAGE_KEY,
      JSON.stringify(stored),
    );
    expect(readSavedConfigurations().map((entry) => entry.name)).toEqual([
      'Good',
    ]);
    localStorage.setItem(EXPERIENCE_CONFIGS_STORAGE_KEY, '{not json');
    expect(readSavedConfigurations()).toEqual([]);
  });

  test('the store is bounded', () => {
    for (let i = 0; i < MAX_SAVED_CONFIGURATIONS + 5; i += 1) {
      saveConfiguration(`C${i}`, manifest(`c${i}`), i);
    }
    expect(readSavedConfigurations()).toHaveLength(MAX_SAVED_CONFIGURATIONS);
  });

  test('only the manifest is stored: no comfort settings or viewing history', () => {
    saveConfiguration('Coral', manifest('coral'), 1);
    const text = localStorage.getItem(EXPERIENCE_CONFIGS_STORAGE_KEY) ?? '';
    for (const word of [
      'stageBrightness',
      'motionScale',
      'watched',
      'duration',
    ]) {
      expect(text).not.toContain(word);
    }
  });
});

describe('modulation driven by the simulation clock', () => {
  test('pause stops modulation and resume continues without a jump', () => {
    const config = manifest('clocked');
    const clock = createSimulationClock({ seed: config.seed });
    const valueAt = (time: number) =>
      evaluateExperience(living as NonNullable<typeof living>, config, time)
        .values.perturbation ?? Number.NaN;

    let wall = 0;
    let previous = valueAt(clock.tick(wall).time);
    for (let i = 0; i < 60; i += 1) {
      wall += 16;
      previous = valueAt(clock.tick(wall).time);
    }
    clock.pause();
    const pausedAt = previous;
    // A long time passes while paused: nothing moves.
    for (let i = 0; i < 30; i += 1) {
      wall += 1000;
      expect(valueAt(clock.tick(wall).time)).toBe(pausedAt);
    }
    clock.resume();
    wall += 16;
    // The first frame after resume does not catch up the time spent paused.
    expect(valueAt(clock.tick(wall).time)).toBe(pausedAt);
    wall += 16;
    const next = valueAt(clock.tick(wall).time);
    expect(Math.abs(next - pausedAt)).toBeLessThan(0.01);
  });
});
