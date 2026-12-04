import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { isHiddenTabSuspendingFrames } from '../../src/js/core/hidden-tab-policy.ts';
import {
  type AgentCoreSnapshot,
  type AgentStateProviders,
  describeAgentState,
  emitAgentCommit,
  installAgentStateGlobal,
  recordStatusMessage,
  resetAgentStateForTests,
  suggestIds,
} from '../../src/js/frontend/agent-state.ts';
import { paletteCommandSystem } from '../test-helpers.ts';

const CORE: AgentCoreSnapshot = {
  engineState: 'live',
  engineReady: true,
  liveMode: true,
  backend: 'webgl',
  panel: null,
  presetId: 'preset-a',
  presetTitle: 'Preset A',
  presetAuthor: 'Author A',
  catalogSize: 3,
  audioSource: null,
  playbackPaused: false,
  audioEnergy: null,
  autoplay: null,
  transition: { mode: null, blendDuration: null },
  shaderExecution: 'direct',
  appliedShaderExecution: 'direct',
};

const CATALOG = [
  'martin-skywards',
  'geiss-cauldron',
  'rovastar-parallel-universe',
];

function makeProviders(
  overrides: Partial<AgentCoreSnapshot> = {},
  editorSource = 'zoom=1\nrot=0',
) {
  const calls = {
    selectPreset: [] as string[],
    setField: [] as Array<[string, number]>,
    applyEditorSource: [] as string[],
  };
  const providers: AgentStateProviders = {
    getSnapshot: () => ({ ...CORE, ...overrides }),
    commands: paletteCommandSystem([
      { id: 'next-preset', label: 'Next preset (random)', run: () => {} },
      { id: 'previous-preset', label: 'Previous preset', run: () => {} },
      { id: 'audio-demo', label: 'Demo audio', run: () => {} },
    ]),
    getTelemetry: () => ({ fps: 60, quality: null }) as never,
    selectPreset: (id) => calls.selectPreset.push(id),
    resolvePresetId: (candidate) =>
      candidate === 'legacy-alias'
        ? 'martin-skywards'
        : CATALOG.includes(candidate)
          ? candidate
          : null,
    getPresetIds: () => CATALOG,
    setField: (key, value) => calls.setField.push([key, value]),
    getEditorSource: () => editorSource,
    applyEditorSource: async (source) => {
      calls.applyEditorSource.push(source);
      if (source.includes('superseded')) throw new Error('superseded');
      const errorCount = source.includes('((') ? 1 : 0;
      return {
        presetId: 'preset-a',
        title: 'Preset A',
        dirty: true,
        errorCount,
        warningCount: 0,
        diagnostics: [],
        renderingFallback: errorCount > 0,
        renderedTitle: 'Preset A',
        sourceLength: source.length,
      };
    },
    setCrossfade: () => {},
    pinParameter: () => true,
    unpinParameter: () => true,
    getStageCanvas: () => null,
  };
  return { providers, calls };
}

let cleanup: (() => void) | null = null;
beforeEach(() => resetAgentStateForTests());
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function install(
  overrides: Partial<AgentCoreSnapshot> = {},
  editorSource?: string,
) {
  const { providers, calls } = makeProviders(overrides, editorSource);
  cleanup = installAgentStateGlobal(providers);
  const agent = window.__stims_agent;
  if (!agent)
    throw new Error('installAgentStateGlobal did not install the global');
  return { agent, calls, log: providers.commands.log };
}

describe('run(): honest results for the targeted verbs', () => {
  test('select-preset with an id nowhere in the catalog fails and changes nothing', async () => {
    const { agent, calls } = install();
    const result = await agent.run('select-preset', { id: 'martin-skywardz' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('no preset matches "martin-skywardz"');
    expect(result.suggestions).toEqual(['martin-skywards']);
    expect(calls.selectPreset).toEqual([]);
  });

  test('select-preset before the catalog loads says how to wait, and does nothing', async () => {
    const { agent, calls } = install({ catalogSize: 0 });
    const result = await agent.run('select-preset', { id: 'martin-skywards' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('catalogSize');
    expect(result.error).toContain('waitFor');
    expect(calls.selectPreset).toEqual([]);
  });

  test('select-preset passes the RESOLVED id, so aliases behave as they do in the route', async () => {
    const { agent, calls } = install();
    const result = await agent.run('select-preset', { id: 'legacy-alias' });
    expect(result.ok).toBe(true);
    expect(calls.selectPreset).toEqual(['martin-skywards']);
  });

  test('set-field rejects a non-finite value instead of writing NaN into the VM', async () => {
    const { agent, calls } = install();
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await agent.run('set-field', { key: 'zoom', value });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('finite');
    }
    expect(calls.setField).toEqual([]);
  });

  test('set-field before the engine mounts fails instead of being silently dropped', async () => {
    const { agent, calls } = install({ engineReady: false });
    const result = await agent.run('set-field', { key: 'zoom', value: 1.02 });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('engineReady');
    expect(calls.setField).toEqual([]);
  });

  test('set-field writes a valid value, and does not judge the key', async () => {
    const { agent, calls } = install();
    const result = await agent.run('set-field', { key: 'q7', value: 0.5 });
    expect(result.ok).toBe(true);
    expect(calls.setField).toEqual([['q7', 0.5]]);
  });
});

describe('run(): the command log', () => {
  test('each run is logged with the surface that asked', async () => {
    const { agent, log } = install();
    await agent.run('next-preset');
    await agent.run(
      'select-preset',
      { id: 'martin-skywards' },
      {
        source: 'webmcp',
      },
    );
    await agent.run('select-preset', { id: 'nope' }, { source: 'mcp' });
    expect(
      log.entries().map(({ id, source, ok }) => ({ id, source, ok })),
    ).toEqual([
      { id: 'next-preset', source: 'agent', ok: true },
      { id: 'select-preset', source: 'webmcp', ok: true },
      { id: 'select-preset', source: 'mcp', ok: false },
    ]);
  });

  test('an edit is logged once it has compiled, with its params', async () => {
    const { agent, log } = install();
    await agent.run('edit-source', { append: 'zoom=1.2' });
    expect(log.entries()).toMatchObject([
      {
        id: 'edit-source',
        source: 'agent',
        ok: true,
        params: { append: 'zoom=1.2' },
      },
    ]);
  });

  test('an edit with bad params is logged as refused', async () => {
    const { agent, log } = install();
    await agent.run('edit-source', {});
    expect(log.entries()[0]).toMatchObject({ id: 'edit-source', ok: false });
  });
});

describe('run(): edit-source', () => {
  test('append adds a line to the current buffer and returns the editor state', async () => {
    const { agent, calls } = install();
    const result = await agent.run('edit-source', { append: 'zoom=1.2' });
    expect(result.ok).toBe(true);
    expect(calls.applyEditorSource).toEqual(['zoom=1\nrot=0\nzoom=1.2']);
    expect(result.editor).toMatchObject({ dirty: true, errorCount: 0 });
  });

  // The formatter writes shader sections last, and the parser reads every
  // line after a [warp_shader]/[comp_shader] header as shader text: appended
  // at the very end, this line compiled with no errors and did nothing.
  test('append on a preset ending in shader sections joins its per-frame program', async () => {
    const preset = readFileSync(
      path.join(
        process.cwd(),
        'public/milkdrop-presets/butterchurn/royal-mashup-160.milk',
      ),
      'utf8',
    );
    const compile = (source: string) =>
      compileMilkdropPresetSource(source, { id: 'royal-mashup-160' });
    const before = compile(preset).ir;
    expect(before.shaderText.comp).not.toBe('');

    const { agent, calls } = install({}, preset);
    const result = await agent.run('edit-source', {
      append: 'per_frame_99=zoom = 1.2345;',
    });
    expect(result.ok).toBe(true);
    const after = compile(calls.applyEditorSource[0] ?? '');
    expect(
      after.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
    ).toEqual([]);
    expect(after.ir.programs.perFrame.statements.at(-1)?.source).toBe(
      'zoom = 1.2345',
    );
    expect(after.ir.shaderText).toEqual(before.shaderText);
  });

  test('append that opens a section of its own still goes at the end', async () => {
    const { agent, calls } = install(
      {},
      '[preset00]\nzoom=1\n[warp_shader]\nret = 0;\n',
    );
    await agent.run('edit-source', { append: '[comp_shader]\nret = 1;' });
    expect(calls.applyEditorSource).toEqual([
      '[preset00]\nzoom=1\n[warp_shader]\nret = 0;\n[comp_shader]\nret = 1;',
    ]);
  });

  test('source replaces the buffer, and a compile error is reported, not hidden', async () => {
    const { agent, calls } = install();
    const result = await agent.run('edit-source', { source: 'zoom=((' });
    expect(result.ok).toBe(true);
    expect(calls.applyEditorSource).toEqual(['zoom=((']);
    expect(result.editor?.errorCount).toBe(1);
  });

  test('needs exactly one of source and append', async () => {
    const { agent, calls } = install();
    for (const params of [
      {},
      { source: 'a', append: 'b' },
      { append: '' },
      { source: 3 },
    ]) {
      const result = await agent.run('edit-source', params);
      expect(result.ok).toBe(false);
      expect(result.error).toContain('exactly one');
    }
    expect(calls.applyEditorSource).toEqual([]);
  });

  test('before the engine mounts it fails instead of editing nothing', async () => {
    const { agent, calls } = install({ engineReady: false });
    const result = await agent.run('edit-source', { append: 'zoom=1.2' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('engineReady');
    expect(calls.applyEditorSource).toEqual([]);
  });

  test('a superseded edit is a failure, not a clean compile', async () => {
    const { agent } = install();
    const result = await agent.run('edit-source', { source: 'superseded' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('superseded');
  });
});

describe('run(): the events it caused', () => {
  const installWithAction = (run: () => void) => {
    const { providers } = makeProviders();
    providers.commands = paletteCommandSystem([
      { id: 'next-preset', label: 'Next preset', run },
    ]);
    cleanup = installAgentStateGlobal(providers);
    const agent = window.__stims_agent;
    if (!agent) throw new Error('global not installed');
    // The first commit only records the baseline; diffs need a previous one.
    emitAgentCommit(CORE);
    return agent;
  };

  test('returns the preset event the action produced', async () => {
    const agent = installWithAction(() =>
      emitAgentCommit({
        ...CORE,
        presetId: 'preset-b',
        presetTitle: 'Preset B',
      }),
    );
    const result = await agent.run('next-preset');
    expect(result.ok).toBe(true);
    expect(result.settled).toBe(true);
    expect(result.events).toHaveLength(1);
    expect(result.events?.[0]).toMatchObject({
      type: 'preset',
      data: { from: 'preset-a', to: 'preset-b' },
    });
  });

  test('does not include events recorded before the call', async () => {
    const agent = installWithAction(() =>
      emitAgentCommit({
        ...CORE,
        presetId: 'preset-b',
        presetTitle: 'Preset B',
      }),
    );
    // An earlier, unrelated change: it is in the log but not this run's effect.
    emitAgentCommit({ ...CORE, presetId: 'preset-z', presetTitle: 'Preset Z' });
    const result = await agent.run('next-preset');
    expect(agent.getEvents()).toHaveLength(2);
    expect(result.events).toHaveLength(1);
    expect(result.events?.[0]?.data).toMatchObject({
      from: 'preset-z',
      to: 'preset-b',
    });
  });

  test('a failed run has no events to report', async () => {
    const agent = installWithAction(() => {});
    const result = await agent.run('does-not-exist');
    expect(result.ok).toBe(false);
    expect(result.events).toBeUndefined();
  });
});

describe('statusLog: both status channels', () => {
  test('runtime statuses are logged and evented next to the shell ones, tagged by source', () => {
    const { agent } = install();
    recordStatusMessage(
      'WebGPU rollout flags active: directFeedbackShaders off.',
      'runtime',
    );
    recordStatusMessage('Paused.');
    recordStatusMessage('Loaded Royal Mashup.', 'runtime');

    expect(
      agent.getState().statusLog.map(({ message, source }) => ({
        message,
        source,
      })),
    ).toEqual([
      {
        message: 'WebGPU rollout flags active: directFeedbackShaders off.',
        source: 'runtime',
      },
      { message: 'Paused.', source: 'shell' },
      { message: 'Loaded Royal Mashup.', source: 'runtime' },
    ]);
    expect(agent.getEvents().map((event) => event.data)).toEqual([
      {
        message: 'WebGPU rollout flags active: directFeedbackShaders off.',
        source: 'runtime',
      },
      { message: 'Paused.', source: 'shell' },
      { message: 'Loaded Royal Mashup.', source: 'runtime' },
    ]);
  });
});

describe('unknown actions', () => {
  test('a typo points at the real id', async () => {
    const { agent } = install();
    const result = await agent.run('nxt-preset');
    expect(result.ok).toBe(false);
    expect(result.suggestions).toContain('next-preset');
    expect(result.error).toContain('Did you mean "next-preset"');
  });

  test('a targeted-verb typo suggests the verb', async () => {
    const { agent } = install();
    const result = await agent.run('select-presets');
    expect(result.suggestions).toContain('select-preset');
  });

  test('nothing close means no suggestions, not a wrong guess', async () => {
    const { agent } = install();
    const result = await agent.run('zzzzzzzz');
    expect(result.ok).toBe(false);
    expect(result.suggestions).toBeUndefined();
    expect(result.error).not.toContain('Did you mean');
  });
});

describe('listActions()', () => {
  test('palette actions keep id and label only; the verbs carry their params', () => {
    const { agent } = install();
    const list = agent.listActions();
    const palette = list.find((a) => a.id === 'next-preset');
    expect(palette).toEqual({
      id: 'next-preset',
      label: 'Next preset (random)',
    });

    const ids = list.map((a) => a.id);
    for (const verb of [
      'select-preset',
      'set-field',
      'edit-source',
      'crossfade',
      'pin-parameter',
      'unpin-parameter',
    ]) {
      expect(ids).toContain(verb);
    }
    expect(list.find((a) => a.id === 'select-preset')?.params).toHaveProperty(
      'id',
    );
    expect(list.find((a) => a.id === 'set-field')?.params).toHaveProperty(
      'key',
    );
    expect(list.find((a) => a.id === 'set-field')?.params).toHaveProperty(
      'value',
    );
    expect(list.find((a) => a.id === 'edit-source')?.params).toHaveProperty(
      'append',
    );
  });
});

describe('waitFor() timeout', () => {
  test('carries the last state and the predicate, so no second getState() is needed', async () => {
    const { agent } = install();
    let message = '';
    try {
      await agent.waitFor((s) => s.presetId === 'never-this-one', 30);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toStartWith('waitFor timed out after 30ms');
    expect(message).toContain('presetId="preset-a"');
    expect(message).toContain('catalogSize=3');
    expect(message).toContain('renderingSuspended=false');
    expect(message).toContain('never-this-one');
  });
});

describe('getState(): hidden-tab visibility', () => {
  const hidden = (value: boolean) =>
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => value,
    });
  // Chrome reports null when no picture-in-picture window is open; the test DOM
  // leaves the property undefined, and the frame loop's rule compares to null.
  const pictureInPicture = (value: unknown) =>
    Object.defineProperty(document, 'pictureInPictureElement', {
      configurable: true,
      get: () => value,
    });
  beforeEach(() => pictureInPicture(null));
  afterEach(() => {
    Reflect.deleteProperty(document, 'hidden');
    Reflect.deleteProperty(document, 'pictureInPictureElement');
    delete document.documentElement.dataset.agentMode;
  });

  test('a hidden tab without agent mode reports rendering suspended', () => {
    const { agent } = install();
    hidden(true);
    const state = agent.getState();
    expect(state.documentHidden).toBe(true);
    expect(state.agentMode).toBe(false);
    expect(state.renderingSuspended).toBe(true);
  });

  test('agent mode keeps a hidden tab rendering, and says so', () => {
    const { agent } = install();
    hidden(true);
    document.documentElement.dataset.agentMode = 'true';
    const state = agent.getState();
    expect(state.agentMode).toBe(true);
    expect(state.renderingSuspended).toBe(false);
  });

  test('a browser without the picture-in-picture API is treated as having no window open', () => {
    const { agent } = install();
    hidden(true);
    // undefined, not null: the property does not exist there. Comparing to null
    // read that as an open window and never suspended the hidden tab.
    pictureInPicture(undefined);
    expect(agent.getState().renderingSuspended).toBe(true);
  });

  test('an open picture-in-picture window keeps a hidden tab rendering', () => {
    const { agent } = install();
    hidden(true);
    pictureInPicture({});
    expect(agent.getState().renderingSuspended).toBe(false);
  });

  test('a visible tab is never suspended', () => {
    const { agent } = install();
    hidden(false);
    expect(agent.getState().renderingSuspended).toBe(false);
  });

  test('getState() and the frame loop share one rule', () => {
    const { agent } = install();
    for (const [isHidden, agentMode] of [
      [true, false],
      [true, true],
      [false, false],
    ] as const) {
      hidden(isHidden);
      if (agentMode) document.documentElement.dataset.agentMode = 'true';
      else delete document.documentElement.dataset.agentMode;
      expect(agent.getState().renderingSuspended).toBe(
        isHiddenTabSuspendingFrames(),
      );
    }
  });
});

describe('suggestIds', () => {
  const ids = [
    'next-preset',
    'previous-preset',
    'toggle-autoplay',
    'audio-demo',
  ];

  test('finds a one-letter typo and a partial', () => {
    expect(suggestIds('nxt-preset', ids)[0]).toBe('next-preset');
    expect(suggestIds('autoplay', ids)).toContain('toggle-autoplay');
  });

  test('is case-insensitive and ignores blanks', () => {
    expect(suggestIds('NEXT-PRESET', ids)[0]).toBe('next-preset');
    expect(suggestIds('   ', ids)).toEqual([]);
  });

  test('respects the limit and an explicit maxDistance', () => {
    expect(suggestIds('preset', ids, { limit: 1 })).toHaveLength(1);
    expect(suggestIds('qqqq', ids, { maxDistance: 1 })).toEqual([]);
  });
});

describe('describeAgentState', () => {
  test('is one line with the fields an agent needs to see why a wait failed', () => {
    const line = describeAgentState({
      ...CORE,
      fps: null,
      quality: null as never,
      lastError: 'boom',
      statusLog: [],
      documentHidden: true,
      agentMode: false,
      renderingSuspended: true,
      tempo: { bpm: null, source: 'audio' },
    });
    expect(line).not.toContain('\n');
    expect(line).toContain('lastError="boom"');
    expect(line).toContain('renderingSuspended=true');
    expect(line).toContain('fps=null');
  });
});
