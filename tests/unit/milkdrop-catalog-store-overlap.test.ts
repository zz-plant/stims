import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createMilkdropCatalogStore } from '../../src/js/milkdrop/catalog-store.ts';
import { createFakeIndexedDb } from '../helpers/fake-indexed-db.ts';

/**
 * A preset's heart, stars, saved edits and last-opened time share one stored
 * record, and the page has two stores over it (the stage's and Browse's), so
 * a change must touch only its own field. `tests/tear/catalog-store.tear.ts`
 * tries these in every order.
 */
const originalFetch = globalThis.fetch;
const originalIndexedDb = globalThis.indexedDB;
let openMs = 1;
// Its own address, since a loaded catalog is kept for the whole process.
const openStore = () =>
  createMilkdropCatalogStore({ catalogUrl: '/overlap/catalog.json' });

beforeEach(() => {
  openMs = 1;
  globalThis.indexedDB = createFakeIndexedDb({
    openMs: () => openMs,
  }) as unknown as IDBFactory;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      presets: [{ id: 'a', title: 'a', file: '/a.milk' }],
    }),
  })) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.indexedDB = originalIndexedDb;
});

const readBack = async () => {
  const store = openStore();
  const [preset] = await store.listPresets();
  return {
    heart: preset?.isFavorite,
    stars: preset?.rating,
    edit: await store.getDraft('a'),
    history: await store.getHistory(),
  };
};

test('changes made at the same moment all stay', async () => {
  const stage = openStore();
  const browse = openStore();
  await Promise.all([
    stage.recordRecent('a'),
    browse.setFavorite('a', true),
    stage.saveDraft('a', 'zoom=2'),
    browse.setRating('a', 4),
    stage.pushHistory('a'),
  ]);
  expect(await readBack()).toEqual({
    heart: true,
    stars: 4,
    edit: 'zoom=2',
    history: ['a'],
  });
});

test('opening a preset before a slow database answers keeps what is saved', async () => {
  const earlier = openStore();
  await earlier.setFavorite('a', true);
  await earlier.saveDraft('a', 'zoom=2');
  await earlier.pushHistory('b');

  // Past the store's 300 ms wait, so it starts in memory and writes later.
  openMs = 350;
  const reloaded = openStore();
  await reloaded.recordRecent('a');
  await reloaded.pushHistory('a');
  await new Promise((resolve) => setTimeout(resolve, 150));

  openMs = 1;
  const kept = await readBack();
  expect(kept).toMatchObject({ heart: true, edit: 'zoom=2' });
  expect(kept.history.sort()).toEqual(['a', 'b']);
});
