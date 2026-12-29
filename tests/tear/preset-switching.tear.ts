/**
 * Switching presets, editing and reloading in any order, including during a
 * load: the stage draws what the editor shows, an edit stays with the preset
 * it was made to, and it is saved. Drives the real runtime with a slow
 * compile worker, a WebGPU warm-up and an IndexedDB that answers late.
 *
 * bun run test:tear tests/tear/preset-switching.tear.ts
 */

import { assert, choice, expect, host, test } from '@anomaly/tear/mbt';
import { Object3D } from 'three';
import { createFakeIndexedDb } from '../helpers/fake-indexed-db.ts';
import { fakeStage } from './env.ts';

const { compileMilkdropPresetSource } = await import(
  'milkdrop-toolchain/src/compiler.ts'
);
const { DEFAULT_QUALITY_PRESETS } = await import(
  '../../src/js/core/settings-panel.ts'
);
const { createRendererQualityManager } = await import(
  '../../src/js/core/toy-quality.ts'
);
const { createMilkdropCatalogStore } = await import(
  '../../src/js/milkdrop/catalog-store.ts'
);
const { createMilkdropExperience } = await import(
  '../../src/js/milkdrop/runtime.ts'
);

const PRESETS = ['alpha', 'beta', 'gamma'];
/** Each preset's code names its owner, so code filed under another shows. */
const fileOf = (id: string) =>
  `[preset00]\nwave_r=0.5\nper_frame_1=q1 = ${PRESETS.indexOf(id)};\n`;
const ownerOf = (source: string) =>
  PRESETS[Number(/q1 *= *(\d)/u.exec(source)?.[1] ?? -1)] ?? null;
const redOf = (source: string) =>
  Number(/^wave_r=([\d.]+)/mu.exec(source)?.[1] ?? Number.NaN);

/** Compiles like the editor's worker, and answers after `COMPILE_MS`. */
const COMPILE_MS = 12;
class CompileWorker {
  private answer: ((event: { data: unknown }) => void) | null = null;
  addEventListener(type: string, listener: (event: unknown) => void) {
    if (type === 'message') this.answer = listener;
  }
  removeEventListener() {}
  terminate() {}
  postMessage(message: {
    id: string;
    path?: string[];
    argumentList: { value: never }[];
  }) {
    if (message.path?.[0] !== 'compile') return;
    const [source, preset] = message.argumentList;
    const value = compileMilkdropPresetSource(source.value, preset.value);
    setTimeout(
      () => this.answer?.({ data: { id: message.id, type: 'RAW', value } }),
      COMPILE_MS,
    );
  }
}

type Act =
  | { op: 'open'; id: string; after: number }
  | { op: 'back' }
  | { op: 'type'; red: number; after: number }
  | { op: 'knob'; red: number; after: number }
  | { op: 'reload' };
type Runtime = ReturnType<typeof createMilkdropExperience>;
type App = { runtime: Runtime; running: Promise<unknown>[]; seen: Seen };
type Seen = {
  requested: string | null;
  active: string | null;
  editor: { owner: string | null; red: number; edited: boolean };
  stage: { owner: string | null; red: number };
  reported: string | null;
  drafts: Record<string, { owner: string | null; red: number } | null>;
  unsaved: boolean;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const boot = (preset: string): Runtime => {
  const storageKey = 'tear-quality';
  const runtime = createMilkdropExperience({
    quality: createRendererQualityManager({
      presets: DEFAULT_QUALITY_PRESETS,
      storageKey,
      getRuntime: () => null,
    }),
    qualityControl: { presets: DEFAULT_QUALITY_PRESETS, storageKey },
    initialPresetId: preset,
  });
  runtime.attachRuntime({
    toy: {
      rendererReady: Promise.resolve({
        backend: 'webgpu',
        renderer: {},
        info: { device: null },
      }),
      camera: new Object3D(),
      scene: new Object3D(),
      updateRendererSettings() {},
    },
  });
  return runtime;
};

const page = host<App, Act, null, Seen>({
  clock: 'virtual',
  open() {
    localStorage.clear();
    globalThis.fetch = (async (url: unknown) => {
      const id = PRESETS.find((preset) =>
        String(url).endsWith(`/${preset}.milk`),
      );
      await wait(5);
      return {
        ok:
          Boolean(id) || String(url).endsWith('/milkdrop-presets/catalog.json'),
        text: async () => fileOf(id ?? ''),
        json: async () => ({
          presets: PRESETS.map((preset) => ({
            id: preset,
            title: preset,
            file: `/${preset}.milk`,
          })),
        }),
      };
    }) as unknown as typeof fetch;
    const globals = globalThis as { indexedDB?: unknown; Worker?: unknown };
    globals.indexedDB = createFakeIndexedDb({ openMs: () => 1 });
    globals.Worker = CompileWorker;
    return { runtime: boot('alpha'), running: [] } as unknown as App;
  },
  act(app, action) {
    const { runtime } = app;
    const run = async () => {
      if ('after' in action && action.after > 0) await wait(action.after);
      if (action.op === 'open') await runtime.selectPreset(action.id);
      if (action.op === 'back') await runtime.goBackPreset();
      if (action.op === 'knob')
        runtime.updateInspectorField('wave_r', action.red);
      if (action.op === 'type') {
        // The editor hands over its whole text, which is the preset it shows.
        const shown = runtime.getEditorSessionState().source;
        runtime.updateEditorSource(
          shown.replace(/^wave_r=[\d.]+/mu, `wave_r=${action.red}`),
        );
      }
      if (action.op === 'reload') {
        const preset = runtime.getStateSnapshot().activePresetId;
        await wait(200);
        runtime.dispose();
        app.runtime = boot(preset ?? 'alpha');
      }
    };
    app.running.push(run());
    return null;
  },
  async settle(app, { clock }) {
    let settled = false;
    const done = Promise.all(app.running.splice(0)).finally(() => {
      settled = true;
    });
    for (let turn = 0; !settled || turn < 400; turn += 1) {
      if (turn > 5000) throw new Error('the runtime never went quiet');
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
      await clock?.advanceMs(5);
    }
    await done;
    const store = createMilkdropCatalogStore();
    const reading = Promise.all(PRESETS.map((id) => store.getDraft(id)));
    for (let turn = 0; turn < 60; turn += 1) {
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
      await clock?.advanceMs(1);
    }
    const readCode = (source: string) => ({
      owner: ownerOf(source),
      red: redOf(source),
    });
    const drafts = await reading;
    const snapshot = app.runtime.getStateSnapshot();
    const { source, dirty } = snapshot.sessionState;
    app.seen = {
      requested: null,
      active: snapshot.activePresetId,
      editor: { ...readCode(source), edited: dirty },
      stage: readCode(fakeStage.drawing?.source.raw ?? ''),
      reported: app.runtime.getActiveCompiledPreset()?.source.id ?? null,
      drafts: Object.fromEntries(
        PRESETS.map((id, index) => {
          const draft = drafts[index];
          return [id, draft ? readCode(draft) : null];
        }),
      ),
      unsaved: snapshot.draftUnsaved,
    };
  },
  observe: (app) => app.seen,
  close: (app) => app.runtime.dispose(),
});

export default test<Act, undefined, { page: typeof page }>({
  id: 'preset-switching',
  maxSteps: 6,
  concurrency: 2,
  hosts: { page },
  choices: () => [
    ...PRESETS.map((id) => choice<Act>({ op: 'open', id, after: 0 }, 2)),
    ...[0, 15, 30, 45].flatMap((after) => [
      choice<Act>({ op: 'type', red: 0.7, after }),
      choice<Act>({ op: 'knob', red: 0.2, after }),
    ]),
    choice<Act>({ op: 'back' }),
    choice<Act>({ op: 'reload' }),
  ],
  act(w, action) {
    w.hosts.page.send(action);
  },
  check(w) {
    const { active, editor, stage, reported, drafts, unsaved } =
      w.snapshots.page;
    expect(editor.owner, 'editor-shows-active').toEqual(active);
    expect(stage.owner, 'stage-draws-active').toEqual(active);
    expect(reported, 'reports-active').toEqual(active);
    expect(stage.red, 'stage-draws-editor').toEqual(editor.red);
    for (const [id, draft] of Object.entries(drafts)) {
      if (draft) expect(draft.owner, 'draft-stays-with-preset').toEqual(id);
    }
    if (active && !unsaved) {
      assert(
        (drafts[active]?.red ?? 0.5) === editor.red,
        'edit-is-saved',
        JSON.stringify(w.snapshots.page),
      );
    }
  },
});
