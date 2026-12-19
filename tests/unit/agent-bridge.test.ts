import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  VIRTUAL_CLAUDE_DEVICE_ID,
  webMidiService,
} from '../../src/js/core/services/webmidi-controller.ts';
import {
  getAgentTelemetry,
  initAgentBridge,
  toAgentEditorState,
  updateAgentTelemetry,
} from '../../src/js/frontend/agent-bridge.ts';
import { buildAgentBridgeCallbacks } from '../../src/js/frontend/agent-bridge-handlers.ts';
import {
  type AgentCoreSnapshot,
  emitAgentCommit,
  installAgentStateGlobal,
  recordStatusMessage,
  resetAgentStateForTests,
} from '../../src/js/frontend/agent-state.ts';
import {
  createEmptyEngineSnapshot,
  type EngineSnapshot,
} from '../../src/js/frontend/engine/engine-snapshot.ts';
import type { EngineContextValue } from '../../src/js/frontend/engine-context.tsx';
import { mutatePresetStyle } from '../../src/js/milkdrop/preset-mutations.ts';
import type { MilkdropEditorSessionState } from '../../src/js/milkdrop/runtime-types.ts';
import { makeEngineValue, makePresetEntry } from '../frontend-harness.tsx';
import { paletteCommandSystem } from '../test-helpers.ts';

function withPageOrigin() {
  const originalLocation = window.location.href;
  beforeEach(() => {
    window.location.href = 'https://toil.fyi/';
  });
  afterEach(() => {
    window.location.href = originalLocation;
  });
}

describe('agent bridge & telemetry', () => {
  withPageOrigin();
  test('updates and reads agent telemetry snapshot', () => {
    updateAgentTelemetry({
      fps: 60,
      backend: 'webgpu',
      audioEnergy: 0.85,
      currentPresetId: 'shifter-snakeskin',
      agentMode: true,
    });

    const telemetry = getAgentTelemetry();
    expect(telemetry.fps).toBe(60);
    expect(telemetry.backend).toBe('webgpu');
    expect(telemetry.audioEnergy).toBe(0.85);
    expect(telemetry.currentPresetId).toBe('shifter-snakeskin');
    expect(telemetry.agentMode).toBe(true);
  });

  test('initializes bridge and responds to postMessage commands', () => {
    let loadedPreset: string | undefined;

    const cleanup = initAgentBridge({
      onLoadPreset: async (payload) => {
        loadedPreset = payload.presetId;
        return { success: true };
      },
    });

    // Create MessageEvent using global/window constructor
    const EventClass =
      (window as unknown as { MessageEvent: typeof MessageEvent })
        .MessageEvent || MessageEvent;
    const event = new EventClass('message', {
      origin: window.location.origin,
      source: window,
      data: {
        type: 'toil:load_preset',
        presetId: 'shifter-snakeskin',
      },
    });

    window.dispatchEvent(event);

    expect(loadedPreset).toBe('shifter-snakeskin');

    cleanup();
  });

  // The live-editing surface exists so an out-of-process agent can tell a
  // landed edit from a rejected one. On screen they look identical: the
  // session keeps rendering the last good compile either way.
  const compiled = (id: string, title: string) => ({
    title,
    source: { id },
  });

  test('projects a clean compile as rendering the edited source', () => {
    const state = toAgentEditorState({
      source: 'title=Clean\nzoom=1.01\n',
      dirty: false,
      diagnostics: [],
      latestCompiled: compiled('clean', 'Clean'),
      activeCompiled: compiled('clean', 'Clean'),
    });

    expect(state.errorCount).toBe(0);
    expect(state.warningCount).toBe(0);
    expect(state.renderingFallback).toBe(false);
    expect(state.presetId).toBe('clean');
    expect(state.sourceLength).toBeGreaterThan(0);
  });

  test('flags that a failed compile left the previous preset on screen', () => {
    const latest = compiled('broken', 'Broken');
    const state = toAgentEditorState({
      source: 'title=Broken\nper_frame_1=wave_r = sin(\n',
      dirty: true,
      diagnostics: [
        {
          severity: 'error',
          code: 'unclosed_paren',
          message: 'Unclosed parenthesis.',
          line: 2,
        },
        {
          severity: 'warning',
          code: 'deprecated',
          message: 'Deprecated field.',
        },
      ],
      latestCompiled: latest,
      // The session substitutes the last good compile when the newest source
      // has errors — this divergence is the whole signal.
      activeCompiled: compiled('previous', 'Previous Preset'),
    });

    expect(state.errorCount).toBe(1);
    expect(state.warningCount).toBe(1);
    expect(state.renderingFallback).toBe(true);
    expect(state.renderedTitle).toBe('Previous Preset');
    expect(state.title).toBe('Broken');
    expect(state.diagnostics[0]?.line).toBe(2);
  });

  test('does not claim a fallback when a compile merely warns', () => {
    const only = compiled('warned', 'Warned');
    const state = toAgentEditorState({
      source: 'title=Warned\n',
      dirty: false,
      diagnostics: [
        { severity: 'warning', code: 'compat', message: 'Partial parity.' },
      ],
      latestCompiled: only,
      activeCompiled: only,
    });

    expect(state.errorCount).toBe(0);
    expect(state.renderingFallback).toBe(false);
  });

  test('exposes the editor surface on the installed bridge', async () => {
    const cleanup = initAgentBridge({
      getEditorState: () =>
        toAgentEditorState({
          source: 'title=Bridged\n',
          dirty: false,
          diagnostics: [],
          latestCompiled: compiled('bridged', 'Bridged'),
          activeCompiled: compiled('bridged', 'Bridged'),
        }),
      getEditorFields: () => ({ zoom: 1.5, warp: 0.25 }),
      applyEditorFields: async (updates) =>
        toAgentEditorState({
          source: `title=Bridged\nzoom=${updates.zoom}\n`,
          dirty: true,
          diagnostics: [],
          latestCompiled: compiled('bridged', 'Bridged'),
          activeCompiled: compiled('bridged', 'Bridged'),
        }),
    });

    const bridge = window.__STIMS_AGENT_BRIDGE__;
    expect(bridge?.getEditorState()?.presetId).toBe('bridged');
    expect(bridge?.getEditorFields()?.zoom).toBe(1.5);
    expect((await bridge?.applyEditorFields({ zoom: 2 }))?.dirty).toBe(true);
    // Unwired callbacks must answer null rather than throw, so a tool calling
    // into a half-mounted page gets a clear "not ready" instead of a crash.
    expect(await bridge?.applyEditorSource('title=x\n')).toBeNull();

    cleanup();
  });
});

/**
 * Every command an embedding page posts gets a `toil:status` reply, and
 * `success: true` only once the effect has landed. `toil:apply_tweak` used to
 * replay the active preset and `toil:set_audio` had no handler at all, and
 * both still answered success.
 */
describe('agent bridge replies report what actually happened', () => {
  withPageOrigin();
  type Reply = Record<string, unknown>;
  const parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  const originalFetch = globalThis.fetch;
  let replies: Reply[] = [];
  let onReply: Array<(reply: Reply) => void> = [];
  let cleanup: (() => void) | null = null;

  const PLAYING_SOURCE = [
    '[preset00]',
    'fDecay=0.98',
    'zoom=1.01',
    'warp=0.2',
    'per_frame_1=wave_r = 0.5 + 0.5*sin(time);',
    '',
  ].join('\n');

  const idleCore: AgentCoreSnapshot = {
    engineState: 'ready',
    engineReady: true,
    liveMode: false,
    backend: null,
    panel: null,
    presetId: null,
    presetTitle: null,
    presetAuthor: null,
    catalogSize: 0,
    audioSource: null,
    playbackPaused: false,
    audioEnergy: null,
    autoplay: null,
    transition: { mode: null, blendDuration: null },
    shaderExecution: null,
    appliedShaderExecution: null,
  };

  beforeEach(() => {
    replies = [];
    onReply = [];
    resetAgentStateForTests();
    emitAgentCommit(idleCore);
    // The bridge answers its embedding page, so stand one in for it.
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {
        postMessage: (reply: Reply) => {
          replies.push(reply);
          for (const listener of onReply) listener(reply);
        },
      },
    });
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    if (parentDescriptor) {
      Object.defineProperty(window, 'parent', parentDescriptor);
    }
    globalThis.fetch = originalFetch;
    resetAgentStateForTests();
  });

  const post = (data: Record<string, unknown>) => {
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data,
        origin: window.location.origin,
        source: window.parent,
      }),
    );
  };

  const replyTo = (action: string): Promise<Reply> => {
    const existing = replies.find((reply) => reply.action === action);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      onReply.push((reply) => {
        if (reply.action === action) resolve(reply);
      });
    });
  };

  /** The bridge exactly as the app wires it, over a fake engine. Returns
   * the snapshot ref so a test can land the catalog the way the app does. */
  const installAppBridge = (
    engine: Partial<EngineContextValue>,
    options: {
      currentSource?: string;
      catalog?: string[];
      audioCommitTimeoutMs?: number;
      presetTimeoutMs?: number;
    } = {},
  ) => {
    const engineSnapshotRef: { current: EngineSnapshot | null } = {
      current: {
        ...createEmptyEngineSnapshot(),
        currentSource: options.currentSource ?? '',
        catalogEntries: catalogOf(options.catalog ?? []),
      },
    };
    cleanup = initAgentBridge(
      buildAgentBridgeCallbacks({
        engineRef: { current: makeEngineValue(engine) },
        engineSnapshotRef,
        audioCommitTimeoutMs: options.audioCommitTimeoutMs,
        presetTimeoutMs: options.presetTimeoutMs,
      }),
    );
    return engineSnapshotRef;
  };

  const catalogOf = (ids: string[]): EngineSnapshot['catalogEntries'] =>
    ids.map(
      (id) => ({ id, title: id }) as EngineSnapshot['catalogEntries'][number],
    );

  const CATALOG = ['geiss-casino', 'shifter-snakeskin', 'eos-heater-core-c'];

  /** The stage after boot: catalog loaded, preview preset on screen. */
  const stageCore: AgentCoreSnapshot = {
    ...idleCore,
    presetId: 'shifter-snakeskin',
    catalogSize: CATALOG.length,
  };

  const compiledSession = (
    source: string,
    options: { failed?: boolean } = {},
  ): MilkdropEditorSessionState => {
    const latest = { title: 'Tweaked', source: { id: 'tweaked' } };
    return {
      source,
      dirty: false,
      diagnostics: options.failed
        ? [{ severity: 'error', code: 'parse', message: 'Unexpected token.' }]
        : [],
      latestCompiled: latest,
      activeCompiled: options.failed
        ? { title: 'Previous', source: { id: 'previous' } }
        : latest,
    } as unknown as MilkdropEditorSessionState;
  };

  const respondWith = (response: Response) => {
    globalThis.fetch = (async () => response) as unknown as typeof fetch;
  };

  test('set_audio starts the source through the app start path and confirms once the stage plays it', async () => {
    const started: string[] = [];
    installAppBridge({
      handleAudioStart: async (source) => {
        started.push(source);
        // React commits the new source after the start path returns.
        setTimeout(() => {
          emitAgentCommit({
            ...idleCore,
            engineState: 'live',
            liveMode: true,
            audioSource: source,
          });
        }, 0);
        return { ok: true, source };
      },
    });

    post({ type: 'toil:set_audio', source: 'demo' });
    const reply = await replyTo('set_audio');

    expect(started).toEqual(['demo']);
    expect(reply).toMatchObject({
      type: 'toil:status',
      success: true,
      source: 'demo',
    });
  });

  test('audio_frame reports only a change of outcome, not every frame', () => {
    const fed: number[][] = [];
    let accept = false;
    cleanup = initAgentBridge({
      onAudioFrame: (bands) => {
        fed.push(bands);
        return accept
          ? { success: true }
          : { success: false, reason: 'No demo audio is playing.' };
      },
    });

    for (let i = 0; i < 5; i += 1) {
      post({ type: 'toil:audio_frame', bands: [0.5, 0.2] });
    }
    accept = true;
    for (let i = 0; i < 5; i += 1) {
      post({ type: 'toil:audio_frame', bands: [0.5, 0.2] });
    }

    expect(fed).toHaveLength(10);
    expect(replies).toEqual([
      {
        type: 'toil:status',
        action: 'audio_frame',
        success: false,
        reason: 'No demo audio is playing.',
      },
      { type: 'toil:status', action: 'audio_frame', success: true },
    ]);
  });

  test('audio_frame refuses bands that are not a short list of numbers', () => {
    const fed: number[][] = [];
    cleanup = initAgentBridge({
      onAudioFrame: (bands) => {
        fed.push(bands);
        return { success: true };
      },
    });

    post({ type: 'toil:audio_frame', bands: [0.1, Number.NaN] });

    expect(fed).toEqual([]);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ action: 'audio_frame', success: false });
    expect(String(replies[0].reason)).toContain('finite numbers');
  });

  test('audio_frame tells the host to start demo audio first when none is playing', () => {
    installAppBridge({});

    post({ type: 'toil:audio_frame', bands: [0.4, 0.3, 0.2] });

    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ action: 'audio_frame', success: false });
    expect(String(replies[0].reason)).toContain('toil:set_audio');
  });

  test('set_audio reports why a start failed, straight from the start path', async () => {
    installAppBridge({
      handleAudioStart: async () => ({
        ok: false,
        source: null,
        message: 'Microphone access was denied.',
      }),
    });

    post({ type: 'toil:set_audio', source: 'microphone' });
    const reply = await replyTo('set_audio');

    expect(reply.success).toBe(false);
    expect(reply.reason).toBe('Microphone access was denied.');
  });

  test('set_audio names the fallback an in-app browser started instead', async () => {
    installAppBridge({
      handleAudioStart: async () => ({
        ok: false,
        source: 'demo',
        message:
          'In-app browsers limit live mic access. Started with demo audio.',
      }),
    });

    post({ type: 'toil:set_audio', source: 'microphone' });
    const reply = await replyTo('set_audio');

    expect(reply).toMatchObject({ success: false, playing: 'demo' });
  });

  test('set_audio refuses a source an embedding page cannot start, before touching the engine', async () => {
    const started: string[] = [];
    installAppBridge({
      handleAudioStart: async (source) => {
        started.push(source);
        return { ok: true, source };
      },
    });

    post({ type: 'toil:set_audio', source: 'file' });
    const reply = await replyTo('set_audio');

    expect(reply.success).toBe(false);
    expect(String(reply.reason)).toContain('"file"');
    expect(started).toEqual([]);
  });

  test('apply_tweak applies the AI refinement of the playing preset', async () => {
    respondWith(
      new Response(JSON.stringify({ milkSource: '[preset00]\nzoom=1.2\n' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const applied: string[] = [];
    installAppBridge(
      {
        applyEditorSourceAwaited: async (source) => {
          applied.push(source);
          return compiledSession(source);
        },
      },
      { currentSource: PLAYING_SOURCE },
    );

    post({ type: 'toil:apply_tweak', tweak: 'more zoom' });
    const reply = await replyTo('apply_tweak');

    expect(applied).toEqual(['[preset00]\nzoom=1.2\n']);
    expect(reply).toMatchObject({
      success: true,
      method: 'ai',
      tweak: 'more zoom',
    });
  });

  test('apply_tweak falls back to the matching restyle and says so', async () => {
    respondWith(new Response('unavailable', { status: 503 }));
    const applied: string[] = [];
    installAppBridge(
      {
        applyEditorSourceAwaited: async (source) => {
          applied.push(source);
          return compiledSession(source);
        },
      },
      { currentSource: PLAYING_SOURCE },
    );

    post({ type: 'toil:apply_tweak', tweak: 'faster motion' });
    const reply = await replyTo('apply_tweak');

    // The same edit the Refine panel makes for these words offline.
    const restyled = mutatePresetStyle(PLAYING_SOURCE, 'hyperspace');
    expect(restyled).not.toBe(PLAYING_SOURCE);
    expect(applied).toEqual([restyled]);
    expect(reply).toMatchObject({
      success: true,
      method: 'restyle',
      restyle: 'hyperspace',
    });
    expect(String(reply.note)).toContain('503');
  });

  test('apply_tweak refuses a tweak it cannot carry out, leaving the preset alone', async () => {
    respondWith(new Response('unavailable', { status: 503 }));
    const applied: string[] = [];
    installAppBridge(
      {
        applyEditorSourceAwaited: async (source) => {
          applied.push(source);
          return compiledSession(source);
        },
      },
      { currentSource: PLAYING_SOURCE },
    );

    post({ type: 'toil:apply_tweak', tweak: 'more triangles' });
    const reply = await replyTo('apply_tweak');

    expect(reply.success).toBe(false);
    expect(String(reply.reason)).toContain('503');
    expect(applied).toEqual([]);
  });

  describe('apply_tweak when the stage moves while the refine runs', () => {
    // Holds the refine endpoint's answer until the test has moved the stage.
    const holdRefine = () => {
      const { promise: released, resolve: release } =
        Promise.withResolvers<void>();
      const { promise: requested, resolve: markRequested } =
        Promise.withResolvers<void>();
      globalThis.fetch = (async () => {
        markRequested();
        await released;
        return new Response(
          JSON.stringify({ milkSource: '[preset00]\nzoom=1.2\n' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;
      return { requested, release };
    };

    const install = () => {
      const applied: string[] = [];
      const snapshotRef = installAppBridge(
        {
          applyEditorSourceAwaited: async (source) => {
            applied.push(source);
            return compiledSession(source);
          },
        },
        { currentSource: PLAYING_SOURCE },
      );
      if (snapshotRef.current) {
        snapshotRef.current = {
          ...snapshotRef.current,
          activePresetId: 'geiss-casino',
        };
      }
      return { applied, snapshotRef };
    };

    test('refuses the refinement when another preset loaded meanwhile', async () => {
      const refine = holdRefine();
      const { applied, snapshotRef } = install();

      post({ type: 'toil:apply_tweak', tweak: 'more zoom' });
      await refine.requested;
      snapshotRef.current = {
        ...(snapshotRef.current as EngineSnapshot),
        activePresetId: 'shifter-snakeskin',
        currentSource: '[preset00]\nwarp=0.9\n',
      };
      refine.release();
      const reply = await replyTo('apply_tweak');

      expect(reply.success).toBe(false);
      expect(String(reply.reason)).toContain('preset changed');
      expect(applied).toEqual([]);
    });

    test('refuses the refinement when the source was edited meanwhile', async () => {
      const refine = holdRefine();
      const { applied, snapshotRef } = install();

      post({ type: 'toil:apply_tweak', tweak: 'more zoom' });
      await refine.requested;
      snapshotRef.current = {
        ...(snapshotRef.current as EngineSnapshot),
        currentSource: `${PLAYING_SOURCE}warp=0.4\n`,
      };
      refine.release();
      const reply = await replyTo('apply_tweak');

      expect(reply.success).toBe(false);
      expect(applied).toEqual([]);
    });

    test('applies the refinement when the stage held still', async () => {
      const refine = holdRefine();
      const { applied } = install();

      post({ type: 'toil:apply_tweak', tweak: 'more zoom' });
      await refine.requested;
      refine.release();
      const reply = await replyTo('apply_tweak');

      expect(reply.success).toBe(true);
      expect(applied).toEqual(['[preset00]\nzoom=1.2\n']);
    });
  });

  test('apply_tweak reports a tweak that failed to compile', async () => {
    respondWith(
      new Response(JSON.stringify({ milkSource: '[preset00]\nzoom=(\n' }), {
        status: 200,
      }),
    );
    installAppBridge(
      {
        applyEditorSourceAwaited: async (source) =>
          compiledSession(source, { failed: true }),
      },
      { currentSource: PLAYING_SOURCE },
    );

    post({ type: 'toil:apply_tweak', tweak: 'more zoom' });
    const reply = await replyTo('apply_tweak');

    expect(reply.success).toBe(false);
    expect(reply.state).toMatchObject({
      errorCount: 1,
      renderingFallback: true,
    });
  });

  test('a command with no handler on the page is refused, not acknowledged', async () => {
    cleanup = initAgentBridge({});

    post({ type: 'toil:set_audio', source: 'demo' });
    post({ type: 'toil:apply_tweak', tweak: 'faster motion' });
    post({ type: 'toil:load_preset', presetId: 'shifter-snakeskin' });
    post({ type: 'toil:apply_source', source: 'zoom=1.5' });

    const outcomes = await Promise.all(
      ['set_audio', 'apply_tweak', 'load_preset', 'apply_source'].map(replyTo),
    );
    for (const outcome of outcomes) {
      expect(outcome.success).toBe(false);
      expect(String(outcome.reason)).toContain('not available');
    }
  });

  test('load_preset resolves the id, switches the stage, and confirms once it shows', async () => {
    emitAgentCommit(stageCore);
    const selected: string[] = [];
    installAppBridge(
      {
        handlePresetSelection: (presetId) => {
          selected.push(presetId);
          setTimeout(() => emitAgentCommit({ ...stageCore, presetId }), 0);
        },
      },
      { catalog: CATALOG },
    );

    // Ids resolve the way the route resolves them, so case does not matter.
    post({ type: 'toil:load_preset', presetId: 'GEISS-CASINO' });
    const reply = await replyTo('load_preset');

    expect(selected).toEqual(['geiss-casino']);
    expect(reply).toMatchObject({ success: true, presetId: 'geiss-casino' });
  });

  test('load_preset before the engine mounts mounts it with that preset', async () => {
    // An embedded page mounts nothing before audio. Only the shell's fallback
    // catalog exists, and selecting the preset is what boots the stage.
    const selected: string[] = [];
    installAppBridge({
      catalog: [makePresetEntry({ id: 'geiss-casino', title: 'Casino' })],
      handlePresetSelection: (presetId) => {
        selected.push(presetId);
        setTimeout(() => emitAgentCommit({ ...stageCore, presetId }), 0);
      },
    });

    post({ type: 'toil:load_preset', presetId: 'geiss-casino' });
    const reply = await replyTo('load_preset');

    expect(selected).toEqual(['geiss-casino']);
    expect(reply).toMatchObject({ success: true, presetId: 'geiss-casino' });
  });

  test('load_preset while the stage boots waits past the boot preset', async () => {
    // Nothing on stage yet: the booting stage shows its own first preset
    // before the requested one lands.
    installAppBridge(
      {
        handlePresetSelection: (presetId) => {
          setTimeout(() => {
            emitAgentCommit({ ...stageCore, presetId: 'first-run' });
            setTimeout(() => emitAgentCommit({ ...stageCore, presetId }), 0);
          }, 0);
        },
      },
      { catalog: CATALOG },
    );

    post({ type: 'toil:load_preset', presetId: 'geiss-casino' });
    const reply = await replyTo('load_preset');

    expect(reply).toMatchObject({ success: true, presetId: 'geiss-casino' });
  });

  test('load_preset reports a stage that settled on a different preset', async () => {
    emitAgentCommit(stageCore);
    installAppBridge(
      {
        // Something else took the stage first, and nothing reported a
        // failure for the requested preset.
        handlePresetSelection: () => {
          setTimeout(
            () => emitAgentCommit({ ...stageCore, presetId: 'autoplay-pick' }),
            0,
          );
        },
      },
      { catalog: CATALOG },
    );

    post({ type: 'toil:load_preset', presetId: 'geiss-casino' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(String(reply.reason)).toContain('"autoplay-pick"');
  });

  test('load_preset refuses an id the catalog does not have, and suggests the close ones', async () => {
    emitAgentCommit(stageCore);
    const selected: string[] = [];
    installAppBridge(
      { handlePresetSelection: (presetId) => selected.push(presetId) },
      { catalog: CATALOG },
    );

    post({ type: 'toil:load_preset', presetId: 'geiss-casin' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(reply.suggestions).toEqual(['geiss-casino']);
    expect(selected).toEqual([]);
  });

  test('load_preset reports the shell giving up on a preset', async () => {
    emitAgentCommit(stageCore);
    installAppBridge(
      {
        // What the shell does when a preset will not load: say so, then
        // show the first-run preset instead, which the runtime announces.
        handlePresetSelection: () => {
          recordStatusMessage(
            '"geiss-casino" could not be loaded. Showing another preset instead.',
          );
          setTimeout(() => {
            recordStatusMessage('Loaded First Run.', 'runtime');
            emitAgentCommit({ ...stageCore, presetId: 'first-run' });
          }, 0);
        },
      },
      { catalog: CATALOG },
    );

    post({ type: 'toil:load_preset', presetId: 'geiss-casino' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(reply.reason).toBe(
      '"geiss-casino" could not be loaded. Showing another preset instead.',
    );
  });

  test('load_preset reports a preset that never reaches the stage', async () => {
    emitAgentCommit(stageCore);
    installAppBridge(
      {
        // The selection is taken, but the engine gives up on the preset.
        handlePresetSelection: () => {
          recordStatusMessage('Could not load "geiss-casino".');
        },
      },
      { catalog: CATALOG, presetTimeoutMs: 20 },
    );

    post({ type: 'toil:load_preset', presetId: 'geiss-casino' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(reply.reason).toBe('Could not load "geiss-casino".');
  });

  test('load_preset with milkSource reports whether the code compiled', async () => {
    emitAgentCommit(stageCore);
    const applied: string[] = [];
    installAppBridge(
      {
        applyEditorSourceAwaited: async (source) => {
          applied.push(source);
          return compiledSession(source, { failed: source.includes('(') });
        },
      },
      { catalog: CATALOG },
    );

    post({ type: 'toil:load_preset', milkSource: '[preset00]\nzoom=1.1\n' });
    const compiled = await replyTo('load_preset');
    replies.length = 0;
    post({ type: 'toil:load_preset', milkSource: '[preset00]\nzoom=(\n' });
    const broken = await replyTo('load_preset');

    expect(applied).toEqual(['[preset00]\nzoom=1.1\n', '[preset00]\nzoom=(\n']);
    expect(compiled.success).toBe(true);
    expect(broken).toMatchObject({
      success: false,
      state: { renderingFallback: true },
    });
  });

  test('load_preset with milkSource is refused while nothing is on stage', async () => {
    const applied: string[] = [];
    installAppBridge({
      applyEditorSourceAwaited: async (source) => {
        applied.push(source);
        return compiledSession(source);
      },
    });

    post({ type: 'toil:load_preset', milkSource: '[preset00]\nzoom=1.1\n' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(applied).toEqual([]);
  });

  test('load_preset with nothing to load is refused', async () => {
    const loaded: unknown[] = [];
    cleanup = initAgentBridge({
      onLoadPreset: async (payload) => {
        loaded.push(payload);
        return { success: true };
      },
    });

    post({ type: 'toil:load_preset' });
    const reply = await replyTo('load_preset');

    expect(reply.success).toBe(false);
    expect(loaded).toEqual([]);
  });

  test('apply_source before the visualizer is running is not a success', async () => {
    installAppBridge({ applyEditorSourceAwaited: async () => null });

    post({ type: 'toil:apply_source', source: 'zoom=1.5' });
    const reply = await replyTo('apply_source');

    expect(reply).toMatchObject({
      type: 'toil:status',
      success: false,
      state: null,
    });
  });

  test('an edit replaced mid-compile is reported, not passed off as compiled', async () => {
    emitAgentCommit(stageCore);
    installAppBridge({
      applyEditorSourceAwaited: async () => {
        throw new Error(
          'A newer edit or preset load replaced this one before it compiled, so it was not applied.',
        );
      },
    });

    post({ type: 'toil:apply_source', source: '[preset00]\nzoom=1.1\n' });
    const reply = await replyTo('apply_source');

    expect(reply.success).toBe(false);
    expect(String(reply.reason)).toContain('replaced');
  });

  test('every reply echoes the requestId it was sent with', async () => {
    emitAgentCommit(stageCore);
    installAppBridge({}, { catalog: CATALOG });

    post({ type: 'toil:request_telemetry', requestId: 'tel-1' });
    post({ type: 'toil:spin_faster', requestId: 7 });
    post({ type: 'toil:load_preset', requestId: { not: 'an id' } });

    expect(replies.map((reply) => [reply.type, reply.requestId])).toEqual([
      ['toil:telemetry', 'tel-1'],
      ['toil:status', 7],
      // Only strings and finite numbers are echoed.
      ['toil:status', undefined],
    ]);
  });

  test('replies go to the window that sent the command', () => {
    cleanup = initAgentBridge({});
    const received: Reply[] = [];
    const sender = { postMessage: (reply: Reply) => received.push(reply) };

    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: { type: 'toil:spin_faster', requestId: 'r1' },
        origin: window.location.origin,
        source: sender as unknown as Window,
      }),
    );

    expect(received).toEqual([
      expect.objectContaining({ action: 'spin_faster', requestId: 'r1' }),
    ]);
    // Not also to the parent frame.
    expect(replies).toEqual([]);
  });

  test('a malformed command is refused with what to send instead', () => {
    cleanup = initAgentBridge({});

    post({ type: 'toil:midi_set', target: 'warp' });
    post({ type: 'toil:midi_cc', cc: 'one', value: 64 });
    post({ type: 'toil:apply_source', source: 42 });
    post({ type: 'toil:set_fields', fields: [1, 2] });
    post({ type: 'toil:run' });
    post({ type: 'toil:run', id: 'next-preset', params: [1] });

    expect(replies.map((reply) => [reply.action, reply.success])).toEqual([
      ['midi_set', false],
      ['midi_cc', false],
      ['apply_source', false],
      ['set_fields', false],
      ['run', false],
      ['run', false],
    ]);
    for (const reply of replies) expect(String(reply.reason)).not.toBe('');
  });

  describe('midi_set and midi_cc', () => {
    afterEach(() => {
      webMidiService.setDeviceEnabled(VIRTUAL_CLAUDE_DEVICE_ID, true);
      webMidiService.unbindCc(VIRTUAL_CLAUDE_DEVICE_ID, 21);
    });

    test('midi_set reaches the stage, and says when nothing is there to reach', async () => {
      installAppBridge({});
      const delivered: Array<[string | undefined, number | undefined]> = [];
      const unsubscribe = webMidiService.onControlChange(
        (_cc, _raw, target, value) => delivered.push([target, value]),
      );

      post({ type: 'toil:midi_set', target: 'warp', value: 1.4 });
      const early = await replyTo('midi_set');
      replies.length = 0;
      emitAgentCommit(stageCore);
      post({ type: 'toil:midi_set', target: 'warp', value: 1.4 });
      const onStage = await replyTo('midi_set');
      unsubscribe();

      expect(early.success).toBe(false);
      expect(onStage).toMatchObject({ success: true, target: 'warp' });
      expect(delivered).toEqual([['warp', 1.4]]);
    });

    test('midi_set reports a turned-off device', async () => {
      emitAgentCommit(stageCore);
      installAppBridge({});
      webMidiService.setDeviceEnabled(VIRTUAL_CLAUDE_DEVICE_ID, false);

      post({ type: 'toil:midi_set', target: 'warp', value: 1.4 });
      const reply = await replyTo('midi_set');

      expect(reply.success).toBe(false);
      expect(String(reply.reason)).toContain('turned off');
    });

    test('midi_cc reports the target a mapped CC drove, and refuses an unmapped one', async () => {
      emitAgentCommit(stageCore);
      installAppBridge({});

      post({ type: 'toil:midi_cc', cc: 21, value: 64 });
      const unmapped = await replyTo('midi_cc');
      replies.length = 0;
      webMidiService.bindCc(VIRTUAL_CLAUDE_DEVICE_ID, 21, 'warp', 0, 2);
      post({ type: 'toil:midi_cc', cc: 21, value: 127 });
      const mapped = await replyTo('midi_cc');

      expect(unmapped.success).toBe(false);
      expect(mapped).toMatchObject({ success: true, target: 'warp' });
      expect(mapped.normalized).toBeCloseTo(2, 5);
    });

    test('toil:uniforms drives live MilkDrop registers and deduplicates steady-state status replies', async () => {
      installAppBridge({});
      const delivered: Array<[string | undefined, number | undefined]> = [];
      const unsubscribe = webMidiService.onControlChange(
        (_cc, _raw, target, value) => delivered.push([target, value]),
      );

      // Before a preset is on stage, report failure once despite repeated ticks.
      post({ type: 'toil:uniforms', warp: 1.2, energy: 0.7 });
      post({ type: 'toil:uniforms', warp: 1.3, energy: 0.8 });
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ action: 'uniforms', success: false });

      // Once a preset is on stage, clamp and inject live registers without spamming status.
      emitAgentCommit(stageCore);
      post({
        type: 'toil:uniforms',
        warp: 1.4,
        decay: 0.96,
        energy: 0.75,
        beat: 2.25,
        movementId: 'nocturne-2',
      });
      post({
        type: 'toil:uniforms',
        warp: 1.5,
        energy: 0.8,
      });
      unsubscribe();

      expect(replies).toHaveLength(2);
      expect(replies[1]).toMatchObject({
        action: 'uniforms',
        success: true,
        applied: ['warp', 'decay', 'q1', 'q2'],
      });
      expect(delivered).toContainEqual(['warp', 1.4]);
      expect(delivered).toContainEqual(['decay', 0.96]);
      expect(delivered).toContainEqual(['q1', 0.75]);
      expect(delivered).toContainEqual(['q2', 0.25]);
    });

    test('applyHostMusicalIntent maps lookahead tension/flourish/breakdown/section to live registers', async () => {
      const { applyHostMusicalIntent } = await import(
        '../../src/js/frontend/agent-bridge-handlers.ts'
      );
      const delivered: Array<[string | undefined, number | undefined]> = [];
      const unsubscribe = webMidiService.onControlChange(
        (_cc, _raw, target, value) => delivered.push([target, value]),
      );

      // Idle stage does nothing.
      expect(applyHostMusicalIntent({ tension: 0.8 })).toEqual([]);

      emitAgentCommit(stageCore);
      const applied = applyHostMusicalIntent({
        tension: 0.82,
        flourish: 0.6,
        breakdown: 1,
        section: 0.75,
      });
      unsubscribe();

      expect(applied).toEqual(['q3', 'q4', 'decay', 'rot']);
      expect(delivered).toContainEqual(['q3', 0.82]);
      expect(delivered).toContainEqual(['q4', 0.6]);
      const decayEntry = delivered.find(([t]) => t === 'decay');
      expect(decayEntry?.[1]).toBeCloseTo(0.995, 5);
      const rotEntry = delivered.find(([t]) => t === 'rot');
      expect(rotEntry?.[1]).toBeCloseTo(0.02, 5);
    });
  });

  describe('run', () => {
    let uninstallAgent: (() => void) | null = null;
    afterEach(() => {
      uninstallAgent?.();
      uninstallAgent = null;
    });

    /** The real agent API, over one palette action. */
    const installAgent = (onRun: () => void) => {
      uninstallAgent = installAgentStateGlobal({
        getSnapshot: () => stageCore,
        commands: paletteCommandSystem([
          {
            id: 'next-preset',
            group: 'Playback',
            label: 'Next preset',
            run: onRun,
          },
        ]),
        getTelemetry: getAgentTelemetry,
        selectPreset: () => {},
        resolvePresetId: () => null,
        getPresetIds: () => [],
        setField: () => {},
        setCrossfade: () => {},
        pinParameter: () => false,
        unpinParameter: () => false,
        getStageCanvas: () => null,
        getEditorSource: () => null,
        applyEditorSource: async () => null,
      });
    };

    test('run executes a palette action and reports the events it caused', async () => {
      installAppBridge({});
      let ran = 0;
      installAgent(() => {
        ran += 1;
        emitAgentCommit({ ...stageCore, presetId: 'geiss-casino' });
      });
      emitAgentCommit(stageCore);

      post({ type: 'toil:run', id: 'next-preset', requestId: 'n1' });
      const reply = await replyTo('run');

      expect(ran).toBe(1);
      expect(reply).toMatchObject({
        success: true,
        id: 'next-preset',
        requestId: 'n1',
        settled: true,
      });
      expect(reply.events).toEqual([
        expect.objectContaining({
          type: 'preset',
          data: expect.objectContaining({ to: 'geiss-casino' }),
        }),
      ]);
    });

    test('run refuses an unknown id with the close ones', async () => {
      installAppBridge({});
      installAgent(() => {});

      post({ type: 'toil:run', id: 'next-presett' });
      const reply = await replyTo('run');

      expect(reply.success).toBe(false);
      expect(reply.suggestions).toContain('next-preset');
    });
  });

  test('an unknown toil message is refused, and the bridge never answers its own replies', () => {
    cleanup = initAgentBridge({});

    post({ type: 'toil:status', action: 'set_audio', success: true });
    post({ type: 'toil:telemetry', fps: 60 });
    post({ type: 'toil:spin_faster' });
    post({ type: 'not-ours' });

    expect(replies).toEqual([
      {
        type: 'toil:status',
        action: 'spin_faster',
        success: false,
        reason: 'Unknown message type "toil:spin_faster".',
      },
    ]);
  });
});

describe('agent bridge sender boundary', () => {
  withPageOrigin();
  const parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  let cleanup: (() => void) | undefined;
  let replies: Array<{ message: Record<string, unknown>; origin: string }>;
  let ran: string[];
  let parent: Window;

  beforeEach(() => {
    replies = [];
    ran = [];
    parent = {
      postMessage: (message: Record<string, unknown>, origin: string) => {
        replies.push({ message, origin });
      },
    } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: parent,
    });
    cleanup = initAgentBridge({
      runAction: async (id) => {
        ran.push(id);
        return { success: true };
      },
      onSetAudio: async (source) => {
        ran.push(source);
        return { success: true };
      },
    });
  });

  afterEach(() => {
    cleanup?.();
    if (parentDescriptor)
      Object.defineProperty(window, 'parent', parentDescriptor);
  });

  const post = (
    data: Record<string, unknown>,
    source: Window | null = parent,
    origin = 'https://embedding.example',
  ) => {
    window.dispatchEvent(
      new window.MessageEvent('message', { data, source, origin }),
    );
  };

  test('an unrelated window or opener cannot control even an embed', async () => {
    window.location.href = 'https://toil.fyi/?embed=true';
    const stranger = { postMessage: () => {} } as unknown as Window;
    post({ type: 'toil:run', id: 'next-preset' }, stranger);
    await Promise.resolve();
    expect(ran).toEqual([]);
    expect(replies).toEqual([]);
  });

  test('an external parent cannot control the full workspace', async () => {
    post({ type: 'toil:run', id: 'next-preset' });
    await Promise.resolve();
    expect(ran).toEqual([]);
    expect(replies).toEqual([]);
  });

  test('the direct embed parent may run visual actions with origin-bound replies', async () => {
    window.location.href = 'https://toil.fyi/?embed=true';
    post({ type: 'toil:run', id: 'next-preset', requestId: 'visual-1' });
    await Promise.resolve();
    expect(ran).toEqual(['next-preset']);
    expect(replies).toEqual([
      {
        message: expect.objectContaining({
          success: true,
          requestId: 'visual-1',
        }),
        origin: 'https://embedding.example',
      },
    ]);
  });

  test('the embed parent cannot invoke device, sharing, or newly added palette actions', async () => {
    window.location.href = 'https://toil.fyi/?embed=true';
    for (const id of [
      'toggle-camera',
      'audio-tab',
      'audio-microphone',
      'watch-party',
      'future-device-action',
    ]) {
      post({ type: 'toil:run', id });
    }
    await Promise.resolve();
    expect(ran).toEqual([]);
    expect(replies).toHaveLength(5);
    expect(replies.every(({ message }) => message.success === false)).toBe(
      true,
    );
  });

  test('the explicit embed audio protocol still supports microphone permission', async () => {
    window.location.href = 'https://toil.fyi/?embed=true';
    post({ type: 'toil:set_audio', source: 'microphone' });
    await Promise.resolve();
    expect(ran).toEqual(['microphone']);
    expect(replies[0]?.message.success).toBe(true);
  });

  test('same-window tools retain the full action API', async () => {
    post(
      { type: 'toil:run', id: 'toggle-camera' },
      window,
      window.location.origin,
    );
    await Promise.resolve();
    expect(ran).toEqual(['toggle-camera']);
  });

  test('sender-less and opaque-origin messages cannot reach callbacks', async () => {
    window.location.href = 'https://toil.fyi/?embed=true';
    post({ type: 'toil:run', id: 'next-preset' }, null);
    post({ type: 'toil:run', id: 'next-preset' }, parent, 'null');
    await Promise.resolve();
    expect(ran).toEqual([]);
    expect(replies).toEqual([]);
  });
});
