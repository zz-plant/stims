/**
 * What a visitor keeps on a preset (heart, stars, saved edits, history) stays
 * through every order of changes, including two at once, from either of the
 * page's two stores, and while IndexedDB is slow to open.
 *
 * bun run test:tear tests/tear/catalog-store.tear.ts
 */
import { choice, expect, host, test } from '@anomaly/tear/mbt';
import { createMilkdropCatalogStore } from '../../src/js/milkdrop/catalog-store.ts';
import { createFakeIndexedDb } from '../helpers/fake-indexed-db.ts';

type Where = 'stage' | 'browse';
type Act =
  | { op: 'open'; id: 'a' | 'b' }
  | { op: 'heart'; on: boolean; from: Where }
  | { op: 'rate'; stars: number; from: Where }
  | { op: 'edit'; text: string }
  | { op: 'revert' }
  | { op: 'reload'; slow: boolean };
type Kept = {
  heart: boolean;
  stars: number;
  edit: string | null;
  history: readonly string[];
};
type Store = ReturnType<typeof createMilkdropCatalogStore>;
type App = {
  stores: Record<Where, Store>;
  openMs: number;
  running: Promise<unknown>[];
  seen: Record<Where, Kept>;
};

/** The runtime's store and Browse's, over one database. */
const loadPage = (): Record<Where, Store> => ({
  stage: createMilkdropCatalogStore(),
  browse: createMilkdropCatalogStore(),
});

const readKept = async (store: Store): Promise<Kept> => {
  const preset = (await store.listPresets()).find(({ id }) => id === 'a');
  return {
    heart: preset?.isFavorite ?? false,
    stars: preset?.rating ?? 0,
    edit: await store.getDraft('a'),
    // Two presets opened at once may be remembered in either order.
    history: (await store.getHistory()).toSorted(),
  };
};

const page = host<App, Act, null, Record<Where, Kept>>({
  clock: 'virtual',
  open() {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        presets: ['a', 'b'].map((id) => ({
          id,
          title: id,
          file: `/${id}.milk`,
        })),
      }),
    })) as unknown as typeof fetch;
    const app = { openMs: 1, running: [] as Promise<unknown>[] } as App;
    (globalThis as { indexedDB?: unknown }).indexedDB = createFakeIndexedDb({
      openMs: () => app.openMs,
    });
    app.stores = loadPage();
    return app;
  },
  act(app, action) {
    const { stage } = app.stores;
    switch (action.op) {
      case 'open':
        app.running.push(
          stage.recordRecent(action.id),
          stage.pushHistory(action.id),
        );
        break;
      case 'heart':
        app.running.push(app.stores[action.from].setFavorite('a', action.on));
        break;
      case 'rate':
        app.running.push(app.stores[action.from].setRating('a', action.stars));
        break;
      case 'edit':
        app.running.push(stage.saveDraft('a', action.text));
        break;
      case 'revert':
        app.running.push(stage.clearDraft('a'));
        break;
      case 'reload':
        app.openMs = action.slow ? 1000 : 1;
        app.stores = loadPage();
        // The page opens the last preset at once, database or not.
        app.running.push(
          app.stores.stage.recordRecent('a'),
          app.stores.stage.pushHistory('a'),
        );
        break;
    }
    return null;
  },
  async settle(app, { clock }) {
    const finish = async <T>(work: Promise<T>): Promise<T> => {
      let settled = false;
      const done = work.finally(() => {
        settled = true;
      });
      for (let turn = 0; !settled || clock?.pendingTimers().length; turn += 1) {
        if (turn > 2000) throw new Error('the store never went quiet');
        for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
        await clock?.advanceToNextTimer();
      }
      return done;
    };
    await finish(Promise.all(app.running.splice(0)));
    app.seen = {
      stage: await finish(readKept(app.stores.stage)),
      browse: await finish(readKept(app.stores.browse)),
    };
  },
  observe: (app) => app.seen,
});

export default test<Act, Kept, { page: typeof page }>({
  id: 'kept-presets',
  maxSteps: 8,
  concurrency: 2,
  hosts: { page },
  state: () => ({ heart: false, stars: 0, edit: null, history: [] }),
  choices: () => [
    choice<Act>({ op: 'open', id: 'a' }, 2),
    choice<Act>({ op: 'open', id: 'b' }),
    choice<Act>({ op: 'heart', on: true, from: 'browse' }),
    choice<Act>({ op: 'heart', on: false, from: 'browse' }),
    choice<Act>({ op: 'rate', stars: 3, from: 'browse' }),
    choice<Act>({ op: 'edit', text: 'one' }),
    choice<Act>({ op: 'edit', text: 'two' }),
    choice<Act>({ op: 'revert' }),
    choice<Act>({ op: 'reload', slow: false }),
    choice<Act>({ op: 'reload', slow: true }, 2),
  ],
  act(w, action) {
    const { state } = w;
    if (action.op === 'heart') state.heart = action.on;
    if (action.op === 'rate') state.stars = action.stars;
    if (action.op === 'edit') state.edit = action.text;
    if (action.op === 'revert') state.edit = null;
    const opened =
      action.op === 'open' ? action.id : action.op === 'reload' ? 'a' : null;
    if (opened && !state.history.includes(opened))
      state.history = [...state.history, opened].sort();
    w.hosts.page.send(action);
  },
  check(w) {
    expect(w.snapshots.page.stage, 'stage-keeps-it').toEqual(w.state);
    expect(w.snapshots.page.browse, 'browse-shows-it').toEqual(w.state);
  },
});
