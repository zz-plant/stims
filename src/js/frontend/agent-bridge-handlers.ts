/**
 * What the iframe bridge's commands do in this app. Kept out of the shell so
 * each command can be driven by a test that posts the real message, without
 * mounting the whole workspace.
 *
 * A command that cannot finish says why. `toil:apply_tweak` once replayed the
 * active preset and reported success, `toil:set_audio` reported success with
 * no handler behind it at all, and `toil:load_preset` reported success for
 * ids that never loaded.
 */
import type { RefObject } from 'react';
import {
  feedHostAudioFrame,
  type HostAudioFrameOutcome,
  type HostMusicalIntent,
} from '../core/host-audio-feed.ts';
import {
  VIRTUAL_CLAUDE_DEVICE_ID,
  webMidiService,
} from '../core/services/webmidi-controller.ts';
import { resolvePresetId } from '../milkdrop/preset-id-resolution.ts';
import {
  type AgentAudioSource,
  type AgentBridgeCallbacks,
  type AgentCommandResult,
  type HostUniformsPayload,
  toAgentEditorState,
} from './agent-bridge.ts';
import {
  getLastCommittedCore,
  getStatusLog,
  suggestIds,
  waitForCommittedCore,
} from './agent-state.ts';
import type { EngineSnapshot } from './engine/engine-snapshot.ts';
import type { EngineContextValue } from './engine-context.tsx';

/**
 * Bounds the wait for React to commit a source the start path already
 * reported playing, so the next command reads the stage the reply describes.
 * A failed start is reported straight from the start path's outcome.
 */
const AUDIO_COMMIT_TIMEOUT_MS = 2000;

/**
 * Live switches measured 110–240 ms. The rest is headroom for an engine that
 * mounts on the request and a first shader compile on a slow device; the
 * shell gives up on a preset after 10 s and says so first.
 */
const PRESET_TIMEOUT_MS = 15000;

const NOTHING_ON_STAGE: AgentCommandResult = {
  success: false,
  reason: 'Nothing is on stage yet. Load a preset or start audio first.',
};

type EditorSession = Awaited<
  ReturnType<EngineContextValue['applyEditorSourceAwaited']>
>;

/** The start paths report failures (permission denied, a preset that would
 * not load) as a shell status message rather than a throw. Runtime statuses
 * are skipped: the fallback's "Loaded …" lands after the failure. */
function latestStatusSince(startedAt: number): string | undefined {
  return getStatusLog()
    .filter((entry) => entry.at >= startedAt && entry.source === 'shell')
    .at(-1)?.message;
}

/** Source handed to the editor either compiled, failed to compile (the last
 * good compile stays on screen), or was never applied because nothing is
 * mounted. */
function describeAppliedSource(
  session: EditorSession,
  subject: string,
): AgentCommandResult {
  if (!session) {
    return {
      success: false,
      reason: 'The visualizer is not running yet, so nothing was applied.',
    };
  }
  const state = toAgentEditorState(session);
  if (state.errorCount > 0) {
    return {
      success: false,
      reason: `${subject} failed to compile, so the previous preset is still on screen.`,
      state,
    };
  }
  return { success: true, state };
}

const clampRange = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Routes continuous host uniforms (warp, decay, zoom, rot, energy, beat)
 * directly into MilkDrop's non-compiling live modulation pipeline.
 */
export function applyHostUniforms(
  uniforms: HostUniformsPayload,
): AgentCommandResult {
  if (!getLastCommittedCore()?.presetId) return NOTHING_ON_STAGE;
  const candidates: Array<[string, number]> = [];
  if (typeof uniforms.warp === 'number' && Number.isFinite(uniforms.warp)) {
    candidates.push(['warp', clampRange(uniforms.warp, 0, 2)]);
  }
  if (typeof uniforms.decay === 'number' && Number.isFinite(uniforms.decay)) {
    candidates.push(['decay', clampRange(uniforms.decay, 0.85, 1)]);
  }
  if (typeof uniforms.zoom === 'number' && Number.isFinite(uniforms.zoom)) {
    candidates.push(['zoom', clampRange(uniforms.zoom, 0.8, 1.2)]);
  }
  if (typeof uniforms.rot === 'number' && Number.isFinite(uniforms.rot)) {
    candidates.push(['rot', clampRange(uniforms.rot, -0.2, 0.2)]);
  }
  if (typeof uniforms.energy === 'number' && Number.isFinite(uniforms.energy)) {
    candidates.push(['q1', clampRange(uniforms.energy, 0, 1)]);
  }
  if (typeof uniforms.beat === 'number' && Number.isFinite(uniforms.beat)) {
    const beatPhase =
      uniforms.beat > 1
        ? uniforms.beat - Math.floor(uniforms.beat)
        : uniforms.beat;
    candidates.push(['q2', clampRange(beatPhase, 0, 1)]);
  }
  if (candidates.length === 0) {
    return {
      success: false,
      reason:
        'Send at least one finite uniform (warp, decay, zoom, rot, energy, or beat).',
    };
  }
  const applied: string[] = [];
  for (const [target, value] of candidates) {
    if (
      webMidiService.injectTargetValue(VIRTUAL_CLAUDE_DEVICE_ID, target, value)
    ) {
      applied.push(target);
    }
  }
  if (applied.length === 0) {
    return {
      success: false,
      reason:
        'The "Claude (MCP)" MIDI device is turned off in Performance settings.',
    };
  }
  return { success: true, applied };
}

/**
 * Maps lookahead musical intention (tension, flourish, breakdown, section)
 * onto live MilkDrop registers without triggering shader recompiles.
 */
export function applyHostMusicalIntent(intent: HostMusicalIntent): string[] {
  if (!getLastCommittedCore()?.presetId) return [];
  const applied: string[] = [];
  const inject = (target: string, value: number) => {
    if (
      webMidiService.injectTargetValue(VIRTUAL_CLAUDE_DEVICE_ID, target, value)
    ) {
      applied.push(target);
    }
  };
  if (typeof intent.tension === 'number' && Number.isFinite(intent.tension)) {
    inject('q3', clampRange(intent.tension, 0, 1));
  }
  if (typeof intent.flourish === 'number' && Number.isFinite(intent.flourish)) {
    inject('q4', clampRange(intent.flourish, 0, 1));
  }
  if (
    typeof intent.breakdown === 'number' &&
    Number.isFinite(intent.breakdown)
  ) {
    const b = clampRange(intent.breakdown, 0, 1);
    inject('decay', 0.94 + b * 0.055);
  }
  if (typeof intent.section === 'number' && Number.isFinite(intent.section)) {
    const s = clampRange(intent.section, 0, 1);
    inject('rot', (s - 0.5) * 0.08);
  }
  return applied;
}

function describeHostAudioFrame(
  outcome: HostAudioFrameOutcome,
): AgentCommandResult {
  switch (outcome) {
    case 'fed':
      return { success: true };
    case 'suspended':
      return {
        success: false,
        reason:
          'Audio is paused until the page may play sound. Give the iframe allow="autoplay" and send frames after the viewer taps the host page.',
      };
    default:
      return {
        success: false,
        reason:
          'No demo audio is playing to replace. Send toil:set_audio with source "demo" first; frames then stand in for its music.',
      };
  }
}

async function startAudioForAgent(
  engine: EngineContextValue,
  source: AgentAudioSource,
  timeoutMs: number,
): Promise<AgentCommandResult> {
  // The same start path the audio source panel's buttons take.
  const outcome = await engine.handleAudioStart(source);
  if (!outcome.ok) {
    return {
      success: false,
      reason: outcome.message,
      // An in-app browser falls back to demo audio rather than none.
      ...(outcome.source ? { playing: outcome.source } : {}),
    };
  }
  await waitForCommittedCore(
    (core) => core.liveMode && core.audioSource === source,
    timeoutMs,
  );
  return { success: true };
}

async function loadPresetForAgent(
  engineRef: RefObject<EngineContextValue>,
  engineSnapshotRef: RefObject<EngineSnapshot | null>,
  payload: { presetId?: string; milkSource?: string },
  timeoutMs: number,
): Promise<AgentCommandResult> {
  const startedAt = Date.now();
  if (payload.milkSource) {
    // The editor needs a mounted stage. Before audio, an embedded page mounts
    // nothing until something asks for a catalog preset or audio.
    if (!getLastCommittedCore()?.presetId) {
      return {
        success: false,
        reason:
          'Nothing is on stage yet, so the source was not applied. Load a catalog preset or start audio first.',
      };
    }
    return describeAppliedSource(
      await engineRef.current.applyEditorSourceAwaited(payload.milkSource),
      'The preset source',
    );
  }

  const requested = payload.presetId ?? '';
  // The runtime's catalog is the full one; before the engine mounts only the
  // shell's smaller fallback list exists, which cannot rule an id out.
  const lookup = () => {
    const runtime = engineSnapshotRef.current?.catalogEntries ?? [];
    const full = runtime.length > 0;
    const entries: readonly { id: string; title?: string | null }[] = full
      ? runtime
      : engineRef.current.catalog;
    // The same resolver the route uses, so aliases and slugs load.
    return { full, entries, presetId: resolvePresetId(entries, requested) };
  };
  const refuseUnknown = (entries: readonly { id: string }[]) => {
    const suggestions = suggestIds(
      requested,
      entries.map((entry) => entry.id),
      { maxDistance: 4 },
    );
    return {
      success: false,
      reason: `No preset matches "${requested}" in the ${entries.length}-preset catalog.${
        suggestions.length > 0
          ? ` Did you mean ${suggestions.map((id) => `"${id}"`).join(', ')}?`
          : ''
      }`,
      ...(suggestions.length > 0 ? { suggestions } : {}),
    };
  };

  const initial = lookup();
  if (initial.full && !initial.presetId) return refuseUnknown(initial.entries);

  // Selecting is what mounts an embedded page's engine, so it comes first.
  const before = getLastCommittedCore()?.presetId ?? null;
  engineRef.current.handlePresetSelection(initial.presetId ?? requested);
  const settled = await waitForCommittedCore((core) => {
    const now = lookup();
    if (now.full && !now.presetId) return true;
    if (now.presetId && core.presetId === now.presetId) return true;
    // A booting stage's first preset is its own, not a verdict on this
    // request; only a move away from what was showing is.
    return (
      before !== null && core.presetId !== null && core.presetId !== before
    );
  }, timeoutMs);
  const now = lookup();
  if (now.full && !now.presetId) return refuseUnknown(now.entries);
  if (settled && settled.presetId === now.presetId) {
    return { success: true, presetId: now.presetId };
  }
  // The shell says why when a preset times out or will not load, then shows
  // a fallback.
  return {
    success: false,
    reason:
      latestStatusSince(startedAt) ??
      (settled
        ? `The stage settled on "${settled.presetId}" instead of "${requested}".`
        : `"${now.presetId ?? requested}" did not finish loading within ${timeoutMs / 1000}s.`),
  };
}

async function applyTweakForAgent(
  engine: EngineContextValue,
  engineSnapshotRef: RefObject<EngineSnapshot | null>,
  tweak: string,
): Promise<AgentCommandResult> {
  const target = engineSnapshotRef.current;
  const currentSource = target?.currentSource ?? '';
  if (!currentSource) {
    return {
      success: false,
      reason: 'No preset is loaded yet, so there is nothing to tweak.',
    };
  }
  // Loaded on demand: the restyle tables are only needed once someone tweaks.
  const { refinePresetSource, REFINE_FALLBACK_KEYWORDS } = await import(
    './preset-refine.ts'
  );
  const refinement = await refinePresetSource(currentSource, tweak);
  if (refinement.method === 'none') {
    return {
      success: false,
      reason: `AI refine is unavailable (${refinement.aiError}), and without it a tweak must name one of: ${REFINE_FALLBACK_KEYWORDS.join(', ')}.`,
    };
  }
  // The refinement rewrites the source that was playing when the command
  // arrived, and the refine endpoint can take seconds. A preset loaded or
  // edited meanwhile is newer: installing this over it discarded that change
  // and reported success for a preset the tweak was never made from.
  const now = engineSnapshotRef.current;
  if (
    now?.activePresetId !== target?.activePresetId ||
    now?.currentSource !== currentSource
  ) {
    return {
      success: false,
      reason:
        'The preset changed while the tweak was being generated, so nothing was applied.',
    };
  }
  const how =
    refinement.method === 'ai'
      ? { method: 'ai' }
      : {
          method: 'restyle',
          restyle: refinement.style,
          note: `AI refine is unavailable (${refinement.aiError}), so the ${refinement.label} restyle was applied instead.`,
        };
  return {
    ...how,
    ...describeAppliedSource(
      await engine.applyEditorSourceAwaited(refinement.milkSource),
      'The tweaked preset',
    ),
  };
}

export function buildAgentBridgeCallbacks({
  engineRef,
  engineSnapshotRef,
  audioCommitTimeoutMs = AUDIO_COMMIT_TIMEOUT_MS,
  presetTimeoutMs = PRESET_TIMEOUT_MS,
}: {
  engineRef: RefObject<EngineContextValue>;
  engineSnapshotRef: RefObject<EngineSnapshot | null>;
  audioCommitTimeoutMs?: number;
  presetTimeoutMs?: number;
}): AgentBridgeCallbacks {
  return {
    // milkSource is how an embedder hands over preset *code* rather than a
    // catalog id.
    onLoadPreset: (payload) =>
      loadPresetForAgent(
        engineRef,
        engineSnapshotRef,
        payload,
        presetTimeoutMs,
      ),
    onApplyTweak: (tweak) =>
      applyTweakForAgent(engineRef.current, engineSnapshotRef, tweak),
    onSetAudio: (source) =>
      startAudioForAgent(engineRef.current, source, audioCommitTimeoutMs),
    onAudioFrame: (bands, intent) => {
      const outcome = feedHostAudioFrame(bands, intent);
      if (outcome === 'fed' && intent) {
        applyHostMusicalIntent(intent);
      }
      return describeHostAudioFrame(outcome);
    },
    onUniforms: (uniforms) => applyHostUniforms(uniforms),
    // Lets an MCP session_midi_set/session_midi_cc call "perform" on the
    // live stage through the exact same virtual-device pipeline a
    // physical controller uses — see webmidi-controller.ts. A live control
    // reports delivery, not a compile; set_fields is the awaited path.
    onMidiSet: (target, value) => {
      if (!getLastCommittedCore()?.presetId) return NOTHING_ON_STAGE;
      return webMidiService.injectTargetValue(
        VIRTUAL_CLAUDE_DEVICE_ID,
        target,
        value,
      )
        ? { success: true }
        : {
            success: false,
            reason:
              'The "Claude (MCP)" MIDI device is turned off in Performance settings.',
          };
    },
    onMidiCc: (cc, value) => {
      if (!getLastCommittedCore()?.presetId) return NOTHING_ON_STAGE;
      const { target, normalized } = webMidiService.injectControlChange(
        VIRTUAL_CLAUDE_DEVICE_ID,
        cc,
        value,
      );
      return target
        ? { success: true, target, normalized }
        : {
            success: false,
            reason: `CC ${cc} drove nothing: it is not mapped on the "Claude (MCP)" device, or that device is turned off. Map it with MIDI learn, or send toil:midi_set with a field name.`,
          };
    },
    // The agent API's own runner. The message bridge restricts external
    // embed callers to reviewed visual actions before reaching this callback.
    // `success` means the action ran; `settled` and `events` say what changed.
    runAction: async (id, params, options) => {
      const agent =
        typeof window === 'undefined' ? undefined : window.__stims_agent;
      if (!agent) {
        return {
          success: false,
          reason: 'The agent API is not installed yet.',
        };
      }
      const result = await agent.run(id, params, options);
      if (!result.ok) {
        return {
          success: false,
          reason: result.error ?? `${id} did not run.`,
          ...(result.suggestions ? { suggestions: result.suggestions } : {}),
        };
      }
      return { success: true, settled: result.settled, events: result.events };
    },
    getMidiBindings: () => webMidiService.getAllBindings(),
    getMidiDevices: () => webMidiService.getDevices(),
    // Read/await surface for live code editing. Without these an agent
    // could send preset source but never learn whether it compiled.
    getEditorState: () => {
      const state = engineRef.current.getEditorSessionState();
      return state ? toAgentEditorState(state) : null;
    },
    getEditorFields: () => {
      // The editor session's own latest compile, not the renderer's active
      // one. They diverge whenever rendering is paused (a hidden or headless
      // tab) or the newest source failed — and an agent reading values to
      // compute a delta needs the buffer it is actually editing.
      const compiled =
        engineRef.current.getEditorSessionState()?.latestCompiled ??
        engineRef.current.getActiveCompiledPreset();
      return compiled ? { ...compiled.ir.numericFields } : null;
    },
    applyEditorSource: async (source) => {
      const state = await engineRef.current.applyEditorSourceAwaited(source);
      return state ? toAgentEditorState(state) : null;
    },
    applyEditorFields: async (updates) => {
      const state = await engineRef.current.applyEditorFieldsAwaited(updates);
      return state ? toAgentEditorState(state) : null;
    },
  };
}
