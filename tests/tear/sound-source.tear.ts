/**
 * Starting, changing and stopping the sound in any order, including while
 * another source is still opening: the picture listens to the source asked
 * for last, and a stream nobody listens to is closed. Drives the real engine
 * and audio session with streams that open late.
 *
 * bun run test:tear tests/tear/sound-source.tear.ts
 */
import './env.ts';
import { choice, expect, host, test } from '@anomaly/tear/mbt';

/** The session behind the engine, with `initAudio` answering late. */
let hear: ReturnType<typeof createToyAudioSession>;
Bun.plugin({
  name: 'sound-source-engine',
  setup(build) {
    build.onLoad({ filter: /\/toy-runtime-starter\.ts$/ }, () => ({
      loader: 'object',
      exports: {
        createToyRuntimeStarter: () => () => ({
          toy: {},
          setFrameHold() {},
          setSceneSignal() {},
          attachSimulationClock() {},
          startAudio: (request: unknown) =>
            hear.initAudio({
              ...resolveToyAudioOptions(request as never),
              ...(request === 'sample' ? { stream: stream('demo') } : {}),
              initAudioImpl: openAudio,
            } as never),
          stopAudio: () => hear.dispose(),
          dispose: () => hear.dispose(),
        }),
      },
    }));
    build.onLoad({ filter: /\/milkdrop\/runtime\.ts$/ }, () => ({
      loader: 'object',
      exports: {
        createMilkdropExperience: () => ({
          subscribe: () => () => {},
          getStateSnapshot: () => ({ catalogEntries: [] }),
          attachRuntime() {},
          dispose() {},
        }),
      },
    }));
  },
});

const { resolveToyAudioOptions } = await import(
  '../../src/js/core/toy-audio.ts'
);
const { createToyAudioSession } = await import(
  '../../src/js/core/toy-audio-session.ts'
);
const { createMilkdropEngineAdapter } = await import(
  '../../src/js/frontend/engine/milkdrop-engine-session.ts'
);

type Stream = { name: string; live: boolean };
const stream = (name: string) => {
  const made = {
    name,
    live: true,
    getTracks: () => [{ stop: () => (made.live = false) }],
    getAudioTracks: () => [],
    getVideoTracks: () => [],
  };
  return made;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const openAudio = async (options: {
  stream: ReturnType<typeof stream>;
  stopStreamOnCleanup?: boolean;
}) => {
  await wait(options.stream.name.startsWith('microphone') ? 20 : 5);
  return {
    stream: options.stream,
    cleanup() {
      if (options.stopStreamOnCleanup) options.stream.live = false;
    },
  };
};

type Act =
  | { op: 'play'; source: 'demo' | 'file' | 'microphone' }
  | { op: 'stop' };
type App = {
  engine: ReturnType<typeof createMilkdropEngineAdapter>;
  running: Promise<unknown>[];
  microphones: Stream[];
  asked: string | null;
};
type Seen = {
  asked: string | null;
  hears: string | null;
  says: string | null;
  open: string[];
};

let made = 0;
const page = host<App, Act, null, Seen>({
  clock: 'virtual',
  async open() {
    made = 0;
    hear = createToyAudioSession({ camera: {} as never });
    const engine = createMilkdropEngineAdapter();
    await engine.mount(document.createElement('div'), {
      presetId: null,
      collectionTag: null,
      panel: null,
      audioSource: null,
      agentMode: false,
      previewMode: false,
    } as never);
    return { engine, running: [], microphones: [], asked: null };
  },
  act(app, action) {
    if (action.op === 'stop') {
      app.asked = null;
      app.running.push(app.engine.stopAudio());
      return null;
    }
    made += 1;
    const { source } = action;
    const name = source === 'demo' ? 'demo' : `${source} ${made}`;
    const opened = stream(name);
    if (source === 'microphone') app.microphones.push(opened);
    // Asking for the demo again changes nothing; a file is always a new one.
    app.asked = name;
    app.running.push(
      app.engine.setAudioSource(
        (source === 'demo' ? { source } : { source, stream: opened }) as never,
      ),
    );
    return null;
  },
  async settle(app, { clock }) {
    const done = Promise.all(app.running.splice(0));
    for (let turn = 0; turn < 20; turn += 1) {
      for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
      await clock?.advanceMs(5);
    }
    await done;
  },
  observe: (app) => ({
    asked: app.asked,
    hears:
      (hear.getHandle()?.stream as unknown as Stream | undefined)?.name ?? null,
    says: app.engine.getSnapshot().audioSource,
    open: app.microphones.filter(({ live }) => live).map(({ name }) => name),
  }),
  close: (app) => app.engine.dispose(),
});

export default test<Act, undefined, { page: typeof page }>({
  id: 'sound-source',
  maxSteps: 6,
  concurrency: 2,
  hosts: { page },
  choices: () => [
    choice<Act>({ op: 'play', source: 'demo' }),
    choice<Act>({ op: 'play', source: 'file' }, 2),
    choice<Act>({ op: 'play', source: 'microphone' }, 2),
    choice<Act>({ op: 'stop' }),
  ],
  act(w, action) {
    w.hosts.page.send(action);
  },
  check(w) {
    const { asked, hears, says, open } = w.snapshots.page;
    expect(hears, 'hears-the-last-source').toEqual(asked);
    expect(says, 'names-the-last-source').toEqual(asked?.split(' ')[0] ?? null);
    expect(open, 'closes-other-microphones').toEqual(
      asked?.startsWith('microphone') ? [asked] : [],
    );
  },
});
