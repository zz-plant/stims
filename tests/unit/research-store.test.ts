/**
 * The research store (#1793): local, bounded, deletable, and never a reason
 * for a session to stop.
 */
import { describe, expect, test } from 'bun:test';
import {
  createResearchStore,
  RESEARCH_KEY_PREFIX,
  RESEARCH_STUDY_BYTE_LIMIT,
  RESEARCH_STUDY_LIMIT,
  type ResearchBackend,
} from '../../src/js/milkdrop/research-store.ts';

function mapBackend(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  const backend: ResearchBackend = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
  return { map, backend };
}

describe('research store', () => {
  test('saves, loads and deletes one study under its own key', () => {
    const { map, backend } = mapBackend();
    const store = createResearchStore(backend);
    expect(store.save('h1-pilot', { answers: [1, 2] })).toEqual({
      persisted: true,
    });
    expect([...map.keys()]).toEqual([`${RESEARCH_KEY_PREFIX}h1-pilot`]);
    expect(store.load('h1-pilot')).toEqual({ answers: [1, 2] });
    store.deleteStudy('h1-pilot');
    expect(store.load('h1-pilot')).toBeNull();
    expect(map.size).toBe(0);
  });

  test('delete all removes research entries and nothing else', () => {
    const { map, backend } = mapBackend({ 'stims:settings': '{}' });
    const store = createResearchStore(backend);
    store.save('a', 1);
    store.save('b', 2);
    store.deleteAll();
    expect(store.studies()).toEqual([]);
    expect([...map.keys()]).toEqual(['stims:settings']);
  });

  test('a full backend keeps the data in memory and says it was not saved', () => {
    const { map, backend } = mapBackend();
    backend.setItem = () => {
      const error = new Error('full');
      error.name = 'QuotaExceededError';
      throw error;
    };
    const store = createResearchStore(backend);
    expect(store.save('a', { x: 1 })).toEqual({
      persisted: false,
      reason: 'quota',
    });
    expect(store.load('a')).toEqual({ x: 1 });
    expect(map.size).toBe(0);
    store.deleteStudy('a');
    expect(store.load('a')).toBeNull();
  });

  test('with no backend at all, sessions still keep their data for the page', () => {
    const store = createResearchStore(null);
    expect(store.save('a', 1)).toEqual({
      persisted: false,
      reason: 'unavailable',
    });
    expect(store.load('a')).toBe(1);
    expect(store.studies()).toEqual(['a']);
  });

  test('an entry over the size limit is refused whole', () => {
    const store = createResearchStore(mapBackend().backend);
    const big = 'x'.repeat(RESEARCH_STUDY_BYTE_LIMIT);
    expect(store.save('a', big)).toEqual({
      persisted: false,
      reason: 'too-large',
    });
    expect(store.load('a')).toBeNull();
  });

  test('the number of studies on a device is capped', () => {
    const { map, backend } = mapBackend();
    const store = createResearchStore(backend);
    for (let i = 0; i < RESEARCH_STUDY_LIMIT; i += 1) {
      expect(store.save(`s${i}`, i).persisted).toBe(true);
    }
    expect(store.save('one-more', 1)).toEqual({
      persisted: false,
      reason: 'too-many-studies',
    });
    expect(map.size).toBe(RESEARCH_STUDY_LIMIT);
    expect(store.save('s0', 'updated').persisted).toBe(true);
  });

  test('study ids are checked, so a key can never leave the research prefix', () => {
    const store = createResearchStore(null);
    expect(() => store.save('../settings', 1)).toThrow();
  });
});
