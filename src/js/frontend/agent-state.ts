/**
 * Machine-readable app state for automation (agents, e2e, MCP sessions).
 *
 * Design, learned by driving the app as an agent:
 * - Feedback is transient (toasts evaporate) → status ring buffer + typed
 *   event log with sequence numbers, so effects are verifiable after the
 *   fact and causality is assertable ("my action produced these events").
 * - State reads in the same tick as an action are stale (React commit lag)
 *   → run() resolves after the next post-commit notification, and
 *   waitFor(predicate) replaces sleep-and-repoll loops entirely.
 * - Labels change; ids don't → run(id, params) executes command-palette
 *   actions plus targeted verbs (select-preset, set-field, edit-source) by
 *   stable id.
 * - "Is anything actually rendering?" needs pixels → captureStats() reuses
 *   the visual-search frame-stats readback (on demand only: reading back a
 *   WebGPU canvas can stall the main thread — never call it per-frame).
 *
 * Installed as `window.__stims_agent` by App in all modes. The
 * `data-engine-state` attribute on <body> ('booting' | 'ready' | 'live')
 * is the selector-waitable companion, also owned by App.
 * Full usage guide: docs/agents/browser-automation.md.
 */

import {
  printMilkdropPresetSegments,
  splitMilkdropPresetSegments,
} from 'milkdrop-toolchain/src/preset-segments.ts';
import { parsePresetSyntax } from 'milkdrop-toolchain/src/preset-syntax.ts';
import type { MilkdropShaderExecutionMode } from 'milkdrop-toolchain/src/shader-execution-mode.ts';
import { isHiddenTabSuspendingFrames } from '../core/hidden-tab-policy.ts';
import {
  getManualTempoSource,
  type ManualTempoSource,
} from '../core/manual-tempo.ts';
import { getPerformanceRevision } from '../core/performance-revision.ts';
import { setSensoryMoodKnobs } from '../core/services/sensory-translation.ts';
import {
  extractFrameStats,
  type FrameStats,
} from '../core/services/visual-embedding.ts';
import type { MilkdropAppliedShaderExecution } from '../milkdrop/runtime-types.ts';
import { subscribeVariables } from '../milkdrop/variable-probe.ts';
import {
  isAgentControlPaused,
  isExternalAgentSource,
  needsAgentConfirmation,
  noteExternalAgentAction,
  requestAgentConfirmation,
  resetAgentActivityForTests,
} from './agent-activity.ts';
import type { AgentEditorState, AgentTelemetry } from './agent-bridge.ts';
import { COMMAND_GROUPS } from './app-commands.ts';
import type {
  Command,
  CommandParams,
  CommandRejection,
  CommandSource,
  CommandSystem,
} from './command-registry.ts';

const STATUS_LOG_LIMIT = 20;
const EVENT_LOG_LIMIT = 100;
// How long run() waits for a post-commit notification before reporting
// settled:false. Most actions (panel toggles, transitions, preset selection)
// commit well under 100ms — 1s is slack for a slow panel chunk download or a
// preset compile, not a number tuned against a measured p99. A false
// settled:false here just means the caller re-checks getState() themselves;
// it does not mean the action failed, so this errs toward "generous enough
// to rarely matter" rather than "tight enough to catch every straggler".
const RUN_SETTLE_TIMEOUT_MS = 1000;
// Default budget for waitFor(predicate). Generous relative to
// RUN_SETTLE_TIMEOUT_MS on purpose: a caller waiting on a specific predicate
// (e.g. "audio is live") may legitimately be waiting through several
// discrete state transitions, not one commit — a boot sequence or a preset
// switch under load can take longer than 1s while still being correct.
const DEFAULT_WAIT_TIMEOUT_MS = 5000;

export interface AgentStatusEntry {
  at: number;
  message: string;
  /** 'shell' for the workspace's own status setter, 'runtime' for the
   * engine's (preset loads, blend refusals, rollout flags). */
  source: AgentStatusSource;
}

export type AgentStatusSource = 'shell' | 'runtime';

export type AgentEventType =
  | 'status'
  | 'error'
  | 'engine-state'
  | 'preset'
  | 'panel'
  | 'audio-source'
  | 'playback'
  | 'transition'
  | 'autoplay'
  | 'backend'
  | 'shader-execution';

export interface AgentEvent {
  seq: number;
  at: number;
  type: AgentEventType;
  data: Record<string, unknown>;
}

export interface AgentCoreSnapshot {
  engineState: 'booting' | 'ready' | 'live';
  engineReady: boolean;
  liveMode: boolean;
  backend: string | null;
  panel: string | null;
  presetId: string | null;
  /** Title and author from the catalog entry for `presetId`, so the three
   * always name the same preset. Null when that entry is not in the catalog
   * (yet), or for an author the entry does not record. */
  presetTitle: string | null;
  presetAuthor: string | null;
  /** Catalog entries the shell can pick from. 0 until the deferred catalog
   * load lands, which is later than `engineState === 'ready'`; actions that
   * choose a preset (`next-preset`, collection shuffles) are no-ops before
   * then, so wait for this rather than for readiness alone. */
  catalogSize: number;
  audioSource: string | null;
  /** Stage held at the user's request (Space / dock pause). */
  playbackPaused: boolean;
  audioEnergy: number | null;
  autoplay: boolean | null;
  transition: { mode: string | null; blendDuration: number | null };
  /**
   * Whether the live preset's shader text is executing as authored on the
   * active backend, or being approximated:
   *   'direct'      — running as authored.
   *   'none'        — the preset has no shader text; nothing to approximate.
   *   'translated'  — the shader text does not run on this backend; the
   *                   renderer is substituting its uniform-only controls
   *                   approximation. The picture is plausible but wrong.
   *   'unsupported' — the shader text is outside the supported subset; also
   *                   approximated.
   *   null          — no preset compiled yet. Never read null as "fine".
   * This is the compiler's verdict for the backend. It does not see routing
   * that overrides it, such as `?milkdrop-webgpu-feedback=0` or the safe
   * WebGPU path; `appliedShaderExecution` does.
   */
  shaderExecution: MilkdropShaderExecutionMode | null;
  /**
   * What the renderer ran on the last presented frame:
   *   'direct'   — the authored warp/comp shader text.
   *   'controls' — the uniform-only controls approximation. For a preset
   *                with no shader text (`shaderExecution === 'none'`) that is
   *                the preset as authored.
   *   'off'      — no feedback pass ran at all (the safe WebGPU path).
   *   null       — no frame presented since the last preset load, or the
   *                preset's programs are still compiling. Wait for non-null.
   * Assert `appliedShaderExecution === 'direct'` to require that the preset's
   * shader text is what is on screen.
   */
  appliedShaderExecution: MilkdropAppliedShaderExecution | null;
}

export interface AgentStateSnapshot extends AgentCoreSnapshot {
  fps: number | null;
  quality: AgentTelemetry['quality'];
  lastError: string | null;
  statusLog: AgentStatusEntry[];
  /** `document.hidden` right now. */
  documentHidden: boolean;
  /** The page was loaded with `?agent=true`. */
  agentMode: boolean;
  /**
   * The frame loop is skipping frames because this tab is hidden. A hidden tab
   * loaded without `?agent=true` renders nothing and shows a black canvas with
   * no error, which reads as a shader failure: check this before diagnosing
   * one. Computed by the same rule the frame loop acts on
   * (core/hidden-tab-policy.ts), so the two cannot disagree.
   */
  renderingSuspended: boolean;
  /**
   * The tempo auto-advance quantizes to, and who set it: 'audio' (estimated
   * from onsets; `bpm` is null until the estimate is confident), 'tap', or
   * 'midi-clock'.
   */
  tempo: { bpm: number | null; source: 'audio' | ManualTempoSource };
}

const statusLog: AgentStatusEntry[] = [];
const events: AgentEvent[] = [];
let eventSeq = 0;
let lastErrorMessage: string | null = null;
const commitListeners = new Set<() => void>();
let lastCore: AgentCoreSnapshot | null = null;

/**
 * Table-driven commit diff, coupled to AgentCoreSnapshot's own field list by
 * a paired test (tests/unit/agent-state-core-diff.test.ts) the same way
 * workspace-context.tsx's coarseEngineSnapshotEqual is coupled to
 * EngineSnapshot's fields — that test enumerates every AgentCoreSnapshot key
 * and requires it to be either covered by a descriptor's `fields` list here
 * or listed in CORE_SNAPSHOT_INTENTIONALLY_SKIPPED with a reason, so a field
 * added to AgentCoreSnapshot but forgotten here fails a test instead of
 * silently going unobserved in getEvents().
 */
type CoreDiffDescriptor = {
  fields: ReadonlyArray<keyof AgentCoreSnapshot>;
  changed: (prev: AgentCoreSnapshot, next: AgentCoreSnapshot) => boolean;
  event: (
    prev: AgentCoreSnapshot,
    next: AgentCoreSnapshot,
  ) => { type: AgentEventType; data: Record<string, unknown> };
};

export const CORE_SNAPSHOT_DIFF_DESCRIPTORS: readonly CoreDiffDescriptor[] = [
  {
    fields: ['engineState'],
    changed: (p, n) => p.engineState !== n.engineState,
    event: (p, n) => ({
      type: 'engine-state',
      data: { from: p.engineState, to: n.engineState },
    }),
  },
  {
    // presetTitle and presetAuthor are bundled into the same event as
    // presetId (they name whatever preset just became active), but are also
    // checked alone in case a catalog correction ever lands without an id
    // change.
    fields: ['presetId', 'presetTitle', 'presetAuthor'],
    changed: (p, n) =>
      p.presetId !== n.presetId ||
      p.presetTitle !== n.presetTitle ||
      p.presetAuthor !== n.presetAuthor,
    event: (p, n) => ({
      type: 'preset',
      data: {
        from: p.presetId,
        to: n.presetId,
        title: n.presetTitle,
        author: n.presetAuthor,
      },
    }),
  },
  {
    fields: ['panel'],
    changed: (p, n) => p.panel !== n.panel,
    event: (p, n) => ({ type: 'panel', data: { from: p.panel, to: n.panel } }),
  },
  {
    fields: ['audioSource'],
    changed: (p, n) => p.audioSource !== n.audioSource,
    event: (p, n) => ({
      type: 'audio-source',
      data: { from: p.audioSource, to: n.audioSource },
    }),
  },
  {
    fields: ['playbackPaused'],
    changed: (p, n) => p.playbackPaused !== n.playbackPaused,
    event: (_p, n) => ({
      type: 'playback',
      data: { paused: n.playbackPaused },
    }),
  },
  {
    fields: ['transition'],
    changed: (p, n) =>
      p.transition.mode !== n.transition.mode ||
      p.transition.blendDuration !== n.transition.blendDuration,
    event: (_p, n) => ({ type: 'transition', data: { ...n.transition } }),
  },
  {
    fields: ['autoplay'],
    changed: (p, n) => p.autoplay !== n.autoplay,
    event: (_p, n) => ({ type: 'autoplay', data: { enabled: n.autoplay } }),
  },
  {
    fields: ['backend'],
    changed: (p, n) => p.backend !== n.backend,
    event: (p, n) => ({
      type: 'backend',
      data: { from: p.backend, to: n.backend },
    }),
  },
  {
    // Its own event rather than a field on the 'preset' one: this changes on
    // two independent axes. Loading a preset changes it, but so does a
    // backend fallback with the preset held still — and that second case is
    // precisely the silent degradation this field exists to expose, so it
    // must not be reachable only via a preset event that never fires.
    fields: ['shaderExecution'],
    changed: (p, n) => p.shaderExecution !== n.shaderExecution,
    event: (p, n) => ({
      type: 'shader-execution',
      data: {
        from: p.shaderExecution,
        to: n.shaderExecution,
        backend: n.backend,
        presetId: n.presetId,
        approximated:
          n.shaderExecution === 'translated' ||
          n.shaderExecution === 'unsupported',
      },
    }),
  },
];

// Fields deliberately not diffed into events, each with a reason:
export const CORE_SNAPSHOT_INTENTIONALLY_SKIPPED: ReadonlySet<
  keyof AgentCoreSnapshot
> = new Set([
  // Per-frame churn while audio plays; an event per frame would flood the
  // (bounded) log within seconds. Read live via getState().audioEnergy.
  'audioEnergy',
  // Derived into engineState: booting->ready and ready->live are both
  // engineState transitions, already emitted as 'engine-state' events.
  'engineReady',
  'liveMode',
  // Grows once, when the deferred catalog load lands; that load is a
  // readiness fact, not a transition worth an event. Automation waits on
  // getState().catalogSize instead.
  'catalogSize',
  // Drops to null on every preset load and settles on the first presented
  // frame, so an event would fire per load, and whether the null in between
  // is ever committed depends on frame timing. Read it with waitFor.
  'appliedShaderExecution',
] as const);

function pushEvent(type: AgentEventType, data: Record<string, unknown>): void {
  eventSeq += 1;
  events.push({ seq: eventSeq, at: Date.now(), type, data });
  if (events.length > EVENT_LOG_LIMIT) {
    events.splice(0, events.length - EVENT_LOG_LIMIT);
  }
}

/** Called by the workspace status setter and, with 'runtime', for every
 * status the engine sets; null (clearing) is not logged. */
export function recordStatusMessage(
  message: string | null,
  source: AgentStatusSource = 'shell',
): void {
  if (!message) return;
  statusLog.push({ at: Date.now(), message, source });
  if (statusLog.length > STATUS_LOG_LIMIT) {
    statusLog.splice(0, statusLog.length - STATUS_LOG_LIMIT);
  }
  pushEvent('status', { message, source });
}

export function getStatusLog(): AgentStatusEntry[] {
  return [...statusLog];
}

/**
 * Called by App from a post-commit effect whenever any snapshot-relevant
 * value changes. Diffs against the previous core snapshot into typed
 * events, then wakes run()/waitFor() waiters — so a resolved waiter is
 * guaranteed to observe the committed state.
 */
export function emitAgentCommit(core: AgentCoreSnapshot): void {
  const prev = lastCore;
  lastCore = core;
  if (prev) {
    for (const descriptor of CORE_SNAPSHOT_DIFF_DESCRIPTORS) {
      if (descriptor.changed(prev, core)) {
        const { type, data } = descriptor.event(prev, core);
        pushEvent(type, data);
      }
    }
  }
  for (const listener of [...commitListeners]) {
    listener();
  }
}

/** Test-only: clears the module-level log/commit state between test cases. */
export function resetAgentStateForTests(): void {
  statusLog.length = 0;
  events.length = 0;
  eventSeq = 0;
  lastErrorMessage = null;
  lastCore = null;
  commitListeners.clear();
  resetAgentActivityForTests();
}

export function getAgentEventsForTests(): readonly AgentEvent[] {
  return [...events];
}

function nextCommit(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const listener = () => {
      commitListeners.delete(listener);
      window.clearTimeout(timer);
      resolve(true);
    };
    const timer = window.setTimeout(() => {
      commitListeners.delete(listener);
      resolve(false);
    }, timeoutMs);
    commitListeners.add(listener);
  });
}

/** The core snapshot as React last committed it; null before the first. */
export function getLastCommittedCore(): AgentCoreSnapshot | null {
  return lastCore;
}

/**
 * Resolves with the first committed core snapshot that satisfies `predicate`
 * (the latest commit, if it already does), or null after `timeoutMs`. The
 * in-app counterpart of `waitFor`, for code that must report an outcome only
 * once React has committed it.
 */
export function waitForCommittedCore(
  predicate: (core: AgentCoreSnapshot) => boolean,
  timeoutMs: number,
): Promise<AgentCoreSnapshot | null> {
  return new Promise((resolve) => {
    const listener = () => {
      const core = lastCore;
      if (!core || !predicate(core)) return;
      commitListeners.delete(listener);
      window.clearTimeout(timer);
      resolve(core);
    };
    const timer = window.setTimeout(() => {
      commitListeners.delete(listener);
      resolve(null);
    }, timeoutMs);
    commitListeners.add(listener);
    listener();
  });
}

export interface AgentRunResult {
  ok: boolean;
  /** True when a state commit was observed after the action; false means
   * the action ran but produced no snapshot change within the settle
   * window (normal for e.g. share-link). */
  settled?: boolean;
  error?: string;
  /** Close matches when `error` is an unknown action or preset id. */
  suggestions?: string[];
  /**
   * The typed events recorded between the call and the settle (present on
   * `ok: true`). A commit's events are pushed before the listener that settles
   * `run()` fires, so this is what the action changed: `run('next-preset')`
   * returns the `preset` event with the new id. It can also include an
   * unrelated change that landed in the same window; empty means the action
   * changed nothing observable.
   */
  events?: AgentEvent[];
  /**
   * `edit-source` only: the editor once the edit compiled. `ok: true` means
   * the buffer took the text; `errorCount > 0` means it did not compile and
   * the stage kept the last good version.
   */
  editor?: AgentEditorState;
}

/** Who is calling `run()`, for the command log and the embed rule. */
export interface AgentRunOptions {
  /**
   * Default 'agent'. The message bridge passes 'bridge' or 'embed', the
   * WebMCP tools 'webmcp' and the local MCP server's session tools 'mcp'.
   */
  source?: Extract<
    CommandSource,
    'agent' | 'bridge' | 'embed' | 'webmcp' | 'mcp'
  >;
}

/** One entry of `listActions()`. Targeted verbs carry `params`. */
export interface AgentActionInfo {
  id: string;
  label: string;
  /** Parameter name -> type and meaning; present only on targeted verbs. */
  params?: Record<string, string>;
}

/**
 * Targeted verbs `run()` accepts beyond the command palette. Listed here, next
 * to the code that executes them, so `listActions()` can advertise them with
 * their parameters instead of leaving them discoverable only through an error
 * message.
 */
export const AGENT_VERBS: readonly AgentActionInfo[] = [
  {
    id: 'select-preset',
    label: 'Play a specific catalog preset',
    params: {
      id: 'string: a catalog preset id (legacy aliases resolve). Requires catalogSize > 0.',
    },
  },
  {
    id: 'set-field',
    label: 'Live-set a preset variable without recompiling',
    params: {
      key: 'string: a built-in, q1–q32, or user variable name. Not validated against the preset: ok means it was written, not that the preset reads it.',
      value: 'number (finite). Requires engineReady.',
    },
  },
  {
    id: 'edit-source',
    label: 'Edit the preset code the way typing in the editor does',
    params: {
      source:
        'string: the whole new preset source. Give this or append. Requires engineReady.',
      append:
        "string: text added on a new line after the current source's equations: before its first [warp_shader]/[comp_shader] section when it has one, since the parser reads every line after that header as shader text. Text that opens a section of its own goes at the very end. The edit marks the session dirty and is saved as a draft like a typed one; the result carries editor {dirty, errorCount, …}.",
    },
  },
  {
    id: 'crossfade',
    label: 'Move a hand-driven crossfade',
    params: { position: 'number: 0 (outgoing) to 1 (incoming)' },
  },
  {
    id: 'pin-parameter',
    label: 'Pin a parameter on the performance surface',
    params: { field: 'string: a pinnable parameter name' },
  },
  {
    id: 'unpin-parameter',
    label: 'Unpin a parameter from the performance surface',
    params: { field: 'string: a pinnable parameter name' },
  },
  {
    id: 'set-sensory-knob',
    label:
      'Set a sensory mood dial (overload ceiling, predictability, breathing cadence)',
    params: {
      knob: 'string: "overloadCeiling" | "predictability" | "breathingCadenceSeconds"',
      value:
        'number 0–1 for overloadCeiling/predictability, or seconds 4–12 (or null) for breathingCadenceSeconds',
    },
  },
];

/**
 * `current` with `append` added on a new line after its equations. The
 * formatter writes `[warp_shader]`/`[comp_shader]` sections last and the
 * parser reads every line after such a header as shader text, so a
 * `per_frame_N=` line added at the very end of a preset with a shader
 * compiled with no errors and did nothing. Text that opens a section of its
 * own (an agent adding a shader) still goes at the very end.
 */
function appendAfterEquations(current: string, append: string): string {
  const segments = splitMilkdropPresetSegments(current);
  const firstShader = segments.findIndex(
    (segment) => segment.kind === 'shader',
  );
  const opensSection = parsePresetSyntax(append).lines.some(
    (line) => line.kind === 'section',
  );
  if (firstShader < 0 || opensSection) {
    return `${current}${current.endsWith('\n') ? '' : '\n'}${append}`;
  }
  // The shader header follows, so the equations already end in a newline.
  const equations = printMilkdropPresetSegments(segments.slice(0, firstShader));
  const shaders = printMilkdropPresetSegments(segments.slice(firstShader));
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  return `${equations}${append.replace(/\r?\n$/u, '')}${eol}${shaders}`;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * Close matches for a mistyped id, best first. A typo (`nxt-preset`) or a
 * partial (`next`) should point at the real id, so an agent fixes it in one
 * step instead of listing 46 actions and scanning them.
 */
export function suggestIds(
  input: string,
  candidates: readonly string[],
  { limit = 3, maxDistance }: { limit?: number; maxDistance?: number } = {},
): string[] {
  const needle = input.trim().toLowerCase();
  if (!needle) return [];
  const scored: Array<{ id: string; score: number }> = [];
  for (const id of candidates) {
    const candidate = id.toLowerCase();
    const distance = editDistance(needle, candidate);
    const allowed =
      maxDistance ?? Math.max(2, Math.floor(candidate.length / 3));
    const contains =
      needle.length >= 3 &&
      (candidate.includes(needle) || needle.includes(candidate));
    if (distance <= allowed || contains) {
      scored.push({ id, score: contains ? Math.min(distance, 1) : distance });
    }
  }
  return scored
    .sort((x, y) => x.score - y.score || x.id.localeCompare(y.id))
    .slice(0, limit)
    .map((entry) => entry.id);
}

/**
 * One line of state for an error message. A `waitFor` that times out is
 * usually followed by a `getState()` to find out why; putting the answer in the
 * error saves that round trip.
 */
export function describeAgentState(state: AgentStateSnapshot): string {
  const fields: Array<[string, unknown]> = [
    ['engineState', state.engineState],
    ['presetId', state.presetId],
    ['catalogSize', state.catalogSize],
    ['backend', state.backend],
    ['panel', state.panel],
    ['audioSource', state.audioSource],
    ['fps', state.fps],
    ['renderingSuspended', state.renderingSuspended],
    ['lastError', state.lastError],
  ];
  return fields
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
}

export interface AgentGlobal {
  /** Changes on preset/source/control mutations, including same-id reloads. */
  getPerformanceRevision: () => string;
  getState: () => AgentStateSnapshot;
  /** Typed events since a sequence number (0 = all retained). */
  getEvents: (sinceSeq?: number) => AgentEvent[];
  /**
   * Run a command-palette action — or a targeted verb — by stable id.
   * Targeted verbs: 'select-preset' {id}, 'set-field' {key, value},
   * 'edit-source' {source} or {append}, 'crossfade' {position},
   * 'pin-parameter' {field},
   * 'unpin-parameter' {field}.
   * Resolves after the next state commit (or a 1s settle window).
   */
  run: (
    actionId: string,
    params?: Record<string, unknown>,
    options?: AgentRunOptions,
  ) => Promise<AgentRunResult>;
  /**
   * Palette actions (id and label) followed by the targeted verbs, which also
   * carry `params`.
   */
  listActions: () => AgentActionInfo[];
  /** Resolve when predicate(getState()) is true; reject on timeout. */
  waitFor: (
    predicate: (state: AgentStateSnapshot) => boolean,
    timeoutMs?: number,
  ) => Promise<AgentStateSnapshot>;
  /**
   * Luminance/coverage/motion stats from the live stage canvas, via the
   * visual-search readback. On demand only — WebGPU readback can stall.
   */
  /**
   * Resolves inside a frame callback: a WebGPU canvas only holds its image
   * until the presenting task ends, so a synchronous read composites
   * transparent and every stat comes back zero on the default backend.
   */
  captureStats: () => Promise<FrameStats | null>;
  /** Explicit on-demand stage JPEG, bounded to 640px. Never uploads it. */
  captureImage: () => Promise<string | null>;
  /**
   * The preset's equation variables (q1–q32, zoom, rot, anything the
   * per-frame code assigns) as of the next rendered frame; null if no frame
   * arrives within `timeoutMs` (engine not live, or the tab is hidden and
   * `?agent=true` is missing). Same feed as the editor's Inspect tab.
   */
  getVariables: (timeoutMs?: number) => Promise<Record<string, number> | null>;
  /**
   * Resolve with the variables of the first frame for which
   * `predicate(vars)` is true; reject on timeout. The replacement for
   * sleep-and-poll on "wait until q1 goes above 0.5 on the beat".
   */
  waitForVariables: (
    predicate: (variables: Readonly<Record<string, number>>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, number>>;
}

declare global {
  interface Window {
    __stims_agent?: AgentGlobal;
  }
}

export interface AgentStateProviders {
  getSnapshot: () => AgentCoreSnapshot;
  /**
   * The command system `run()` dispatches through. The palette's commands
   * are registered in it by their owner; the install adds the verbs.
   */
  commands: CommandSystem;
  getTelemetry: () => AgentTelemetry;
  selectPreset: (presetId: string) => void;
  /**
   * Resolve a requested id the way the route does (aliases, slugs). `null`
   * when nothing in the loaded catalog matches.
   */
  resolvePresetId: (candidate: string) => string | null;
  /** Ids in the loaded catalog, for did-you-mean suggestions. */
  getPresetIds: () => readonly string[];
  setField: (key: string, value: number) => void;
  /** The editor buffer's current text; null before the engine mounts. */
  getEditorSource: () => string | null;
  /**
   * Commit source to the editor session — the path a typed edit takes, so it
   * marks the session dirty and saves a draft — and resolve once it compiled.
   * Rejects when a newer edit or preset load superseded it.
   */
  applyEditorSource: (source: string) => Promise<AgentEditorState | null>;
  /** Moves a hand-driven crossfade, 0 (outgoing) to 1 (incoming). */
  setCrossfade: (position: number) => void;
  /** Pin/unpin a parameter on the performance surface. Returns false for a
   * field the surface has no range for. */
  pinParameter: (field: string) => boolean;
  unpinParameter: (field: string) => boolean;
  getStageCanvas: () => HTMLCanvasElement | null;
  /** Rounded tempo the runtime publishes, or null with no confident one. */
  getTempoBpm?: () => number | null;
}

function verbInfo(id: string): Pick<Command, 'label' | 'params'> {
  const verb = AGENT_VERBS.find((candidate) => candidate.id === id);
  if (!verb) throw new Error(`No AGENT_VERBS entry for "${id}".`);
  return { label: verb.label, params: verb.params };
}

/**
 * The targeted verbs as registry commands. Each refuses bad params or an
 * unready engine with a message an agent can act on, and changes nothing
 * when it refuses. `edit-source` is async (it waits for the compile) and
 * needs the editor plumbing, so `installAgentStateGlobal` builds it.
 */
export function buildAgentVerbCommands(
  providers: Pick<
    AgentStateProviders,
    | 'getSnapshot'
    | 'resolvePresetId'
    | 'getPresetIds'
    | 'selectPreset'
    | 'setField'
    | 'setCrossfade'
    | 'pinParameter'
    | 'unpinParameter'
  >,
): Command[] {
  const pinCommand = (id: 'pin-parameter' | 'unpin-parameter'): Command => ({
    id,
    ...verbInfo(id),
    run: (params?: CommandParams): CommandRejection | null => {
      const field = params?.field;
      if (typeof field !== 'string' || !field) {
        return { error: `${id} requires params.field (string).` };
      }
      const applied =
        id === 'pin-parameter'
          ? providers.pinParameter(field)
          : providers.unpinParameter(field);
      if (!applied) {
        return { error: `"${field}" is not a pinnable parameter.` };
      }
      return null;
    },
  });

  return [
    {
      id: 'select-preset',
      ...verbInfo('select-preset'),
      run: (params?: CommandParams): CommandRejection | null => {
        const id = params?.id;
        if (typeof id !== 'string' || !id) {
          return { error: 'select-preset requires params.id (string).' };
        }
        // The route accepts any string and the shell quietly ignores an id it
        // cannot resolve, so without this check a typo or a call made before
        // the catalog loads came back ok:true with the preset unchanged.
        const { catalogSize } = providers.getSnapshot();
        if (catalogSize === 0) {
          return {
            error:
              'select-preset cannot run yet: the preset catalog has not loaded (catalogSize is 0). Call waitFor((s) => s.catalogSize > 0) first.',
          };
        }
        const resolved = providers.resolvePresetId(id);
        if (!resolved) {
          const suggestions = suggestIds(id, providers.getPresetIds(), {
            maxDistance: 4,
          });
          return {
            error: `select-preset: no preset matches "${id}" in the ${catalogSize}-preset catalog.${
              suggestions.length > 0
                ? ` Did you mean ${suggestions.map((s) => `"${s}"`).join(', ')}?`
                : ''
            }`,
            ...(suggestions.length > 0 ? { suggestions } : {}),
          };
        }
        providers.selectPreset(resolved);
        return null;
      },
    },
    {
      id: 'set-field',
      ...verbInfo('set-field'),
      run: (params?: CommandParams): CommandRejection | null => {
        const key = params?.key;
        const value = params?.value;
        if (typeof key !== 'string' || typeof value !== 'number') {
          return {
            error:
              'set-field requires params.key (string) and params.value (number).',
          };
        }
        if (!Number.isFinite(value)) {
          return { error: `set-field requires a finite number; got ${value}.` };
        }
        // The engine drops a live-field write when nothing is mounted, so an
        // early call used to report ok:true and change nothing.
        if (!providers.getSnapshot().engineReady) {
          return {
            error:
              'set-field cannot run yet: the engine has not mounted (engineReady is false). Call waitFor((s) => s.engineReady) first.',
          };
        }
        providers.setField(key, value);
        return null;
      },
    },
    {
      id: 'set-sensory-knob',
      ...verbInfo('set-sensory-knob'),
      run: (params?: CommandParams): CommandRejection | null => {
        const knob = params?.knob;
        const value = params?.value;
        if (typeof knob !== 'string') {
          return { error: 'set-sensory-knob requires params.knob (string).' };
        }
        if (
          knob !== 'overloadCeiling' &&
          knob !== 'predictability' &&
          knob !== 'breathingCadenceSeconds'
        ) {
          return { error: `set-sensory-knob: unknown knob "${knob}".` };
        }
        if (knob === 'breathingCadenceSeconds') {
          if (
            value !== null &&
            (typeof value !== 'number' || !Number.isFinite(value))
          ) {
            return {
              error:
                'set-sensory-knob: breathingCadenceSeconds must be a number or null.',
            };
          }
        } else if (typeof value !== 'number' || !Number.isFinite(value)) {
          return { error: 'set-sensory-knob: value must be a finite number.' };
        }
        setSensoryMoodKnobs({ [knob]: value } as Parameters<
          typeof setSensoryMoodKnobs
        >[0]);
        return null;
      },
    },
    {
      id: 'crossfade',
      ...verbInfo('crossfade'),
      run: (params?: CommandParams): CommandRejection | null => {
        const position = params?.position;
        if (typeof position !== 'number' || !Number.isFinite(position)) {
          return { error: 'crossfade requires params.position (number, 0–1).' };
        }
        providers.setCrossfade(position);
        return null;
      },
    },
    pinCommand('pin-parameter'),
    pinCommand('unpin-parameter'),
  ];
}

/**
 * Install `window.__stims_agent`. Providers read from refs so the global
 * never goes stale and installs exactly once. Returns a cleanup.
 */
export function installAgentStateGlobal(
  providers: AgentStateProviders,
): () => void {
  const buildState = (): AgentStateSnapshot => {
    const telemetry = providers.getTelemetry();
    return {
      ...providers.getSnapshot(),
      fps: telemetry.fps || null,
      quality: telemetry.quality,
      lastError: lastErrorMessage,
      statusLog: getStatusLog(),
      documentHidden: typeof document !== 'undefined' && document.hidden,
      agentMode:
        typeof document !== 'undefined' &&
        document.documentElement.dataset.agentMode === 'true',
      renderingSuspended: isHiddenTabSuspendingFrames(),
      tempo: {
        bpm: providers.getTempoBpm?.() ?? null,
        source: getManualTempoSource() ?? 'audio',
      },
    };
  };

  const editSource = async (
    params?: Record<string, unknown>,
  ): Promise<{ failure: CommandRejection } | { editor: AgentEditorState }> => {
    const source = params?.source;
    const append = params?.append;
    if (
      (typeof source === 'string') === (typeof append === 'string') ||
      (typeof append === 'string' && !append)
    ) {
      return {
        failure: {
          error:
            'edit-source requires exactly one of params.source (the whole preset, string) or params.append (non-empty string).',
        },
      };
    }
    const current = providers.getSnapshot().engineReady
      ? providers.getEditorSource()
      : null;
    if (current === null) {
      return {
        failure: {
          error:
            'edit-source cannot run yet: the engine has not mounted (engineReady is false). Call waitFor((s) => s.engineReady) first.',
        },
      };
    }
    const next =
      typeof source === 'string'
        ? source
        : appendAfterEquations(current, append as string);
    try {
      const editor = await providers.applyEditorSource(next);
      if (editor) return { editor };
    } catch {
      return {
        failure: {
          error:
            'edit-source was superseded: a newer edit or a preset load replaced the source before it compiled.',
        },
      };
    }
    return {
      failure: {
        error: 'edit-source: the editor session is not available.',
      },
    };
  };

  const { commands } = providers;
  // edit-source waits for the compile, so it is the one async verb and is
  // built here, beside the editor plumbing it needs.
  const editSourceCommand: Command = {
    id: 'edit-source',
    ...verbInfo('edit-source'),
    async: true,
    run: async (params) => {
      const edited = await editSource(params);
      return 'failure' in edited ? edited.failure : { value: edited.editor };
    },
  };
  commands.registry.setGroup(COMMAND_GROUPS.agentVerbs, [
    ...buildAgentVerbCommands(providers),
    editSourceCommand,
  ]);
  const paletteIds = () =>
    commands.registry.list(COMMAND_GROUPS.palette).map((action) => action.id);

  /** Runs a command; null when it ran, else the failure the caller sees. */
  const runAction = async (
    actionId: string,
    params: Record<string, unknown> | undefined,
    source: CommandSource,
  ): Promise<
    | { failure: AgentRunResult; value?: never }
    | { failure: null; value?: unknown }
  > => {
    const outcome = await commands.dispatchAsync(actionId, params, { source });
    if (outcome.ok) return { failure: null, value: outcome.value };
    return { failure: describeFailure(actionId, outcome) };
  };

  function describeFailure(
    actionId: string,
    outcome: Extract<
      Awaited<ReturnType<CommandSystem['dispatchAsync']>>,
      { ok: false }
    >,
  ): AgentRunResult {
    if (outcome.code === 'unknown') {
      const suggestions = suggestIds(actionId, [
        ...paletteIds(),
        ...AGENT_VERBS.map((verb) => verb.id),
      ]);
      return {
        ok: false,
        error: `Unknown action "${actionId}".${
          suggestions.length > 0
            ? ` Did you mean ${suggestions.map((s) => `"${s}"`).join(', ')}?`
            : ''
        } listActions() returns every palette action and the targeted verbs (${AGENT_VERBS.map((verb) => verb.id).join(', ')}).`,
        ...(suggestions.length > 0 ? { suggestions } : {}),
      };
    }
    return {
      ok: false,
      error: outcome.error,
      ...(outcome.suggestions ? { suggestions: outcome.suggestions } : {}),
    };
  }

  const waitForVariables: AgentGlobal['waitForVariables'] = (
    predicate,
    timeoutMs = 5_000,
  ) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`waitForVariables timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const unsubscribe = subscribeVariables((variables) => {
        if (!predicate(variables)) return;
        clearTimeout(timer);
        unsubscribe();
        // The feed reuses one object per frame; detach before handing it out.
        resolve({ ...variables });
      });
    });

  const agentGlobal: AgentGlobal = {
    getPerformanceRevision,
    getState: buildState,
    getEvents: (sinceSeq = 0) => events.filter((e) => e.seq > sinceSeq),
    run: async (actionId, params, options) => {
      const seqBefore = eventSeq;
      const source = options?.source ?? 'agent';
      if (isExternalAgentSource(source)) {
        if (isAgentControlPaused()) {
          return {
            ok: false,
            error:
              'Agent control is paused by the visitor. Press "Allow agent control" in the stage banner to resume.',
          };
        }
        const label =
          commands.registry.get(actionId, COMMAND_GROUPS.palette)?.label ??
          AGENT_VERBS.find((verb) => verb.id === actionId)?.label ??
          actionId;
        if (needsAgentConfirmation(actionId)) {
          const allowed = await requestAgentConfirmation({
            actionId,
            label,
            source,
          });
          if (!allowed) {
            return {
              ok: false,
              error: `The visitor did not allow "${actionId}" to run.`,
            };
          }
        }
        noteExternalAgentAction(actionId, label, source);
      }
      if (actionId === 'edit-source') {
        // The compile can outlast the settle window, so a commit that landed
        // while it ran counts, and the window opens only once it is done.
        let committedDuringEdit = false;
        const noteCommit = () => {
          committedDuringEdit = true;
        };
        commitListeners.add(noteCommit);
        const edited = await runAction(actionId, params, source).finally(() =>
          commitListeners.delete(noteCommit),
        );
        if (edited.failure) return edited.failure;
        const settled =
          committedDuringEdit || (await nextCommit(RUN_SETTLE_TIMEOUT_MS));
        return {
          ok: true,
          settled,
          events: events.filter((event) => event.seq > seqBefore),
          editor: edited.value as AgentEditorState,
        };
      }
      const settlePromise = nextCommit(RUN_SETTLE_TIMEOUT_MS);
      const { failure } = await runAction(actionId, params, source);
      if (failure) return failure;
      const settled = await settlePromise;
      return {
        ok: true,
        settled,
        events: events.filter((event) => event.seq > seqBefore),
      };
    },
    listActions: () => [
      ...commands.registry
        .list(COMMAND_GROUPS.palette)
        .map((action) => ({ id: action.id, label: action.label })),
      ...AGENT_VERBS.map((verb) => ({
        id: verb.id,
        label: verb.label,
        params: { ...verb.params },
      })),
    ],
    waitFor: (predicate, timeoutMs = DEFAULT_WAIT_TIMEOUT_MS) =>
      new Promise((resolve, reject) => {
        const check = () => {
          const state = buildState();
          if (predicate(state)) {
            commitListeners.delete(check);
            window.clearTimeout(timer);
            resolve(state);
          }
        };
        const timer = window.setTimeout(() => {
          commitListeners.delete(check);
          reject(
            new Error(
              `waitFor timed out after ${timeoutMs}ms. Last state: ${describeAgentState(buildState())}. Predicate: ${predicate
                .toString()
                .replace(/\s+/g, ' ')
                .slice(0, 160)}`,
            ),
          );
        }, timeoutMs);
        commitListeners.add(check);
        check();
      }),
    waitForVariables,
    getVariables: (timeoutMs = 2_000) =>
      waitForVariables(() => true, timeoutMs).catch(() => null),
    captureImage: async () => {
      const canvas = providers.getStageCanvas();
      if (!canvas) return null;
      const { captureCanvasDecisionImage } = await import(
        './generated-preset-decision.ts'
      );
      return captureCanvasDecisionImage(canvas);
    },
    captureStats: () => {
      const canvas = providers.getStageCanvas();
      if (!canvas) return Promise.resolve(null);
      if (typeof requestAnimationFrame !== 'function') {
        return Promise.resolve(extractFrameStats(canvas));
      }
      return new Promise<FrameStats | null>((resolve) => {
        requestAnimationFrame(() => {
          resolve(extractFrameStats(canvas));
        });
      });
    },
  };

  const handleError = (event: ErrorEvent) => {
    lastErrorMessage = event.message || 'Unknown error';
    pushEvent('error', { message: lastErrorMessage, source: 'window.error' });
  };
  const handleRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    lastErrorMessage =
      reason instanceof Error ? reason.message : String(reason ?? 'Unknown');
    pushEvent('error', {
      message: lastErrorMessage,
      source: 'unhandledrejection',
    });
  };
  window.addEventListener('error', handleError);
  window.addEventListener('unhandledrejection', handleRejection);

  window.__stims_agent = agentGlobal;
  return () => {
    window.removeEventListener('error', handleError);
    window.removeEventListener('unhandledrejection', handleRejection);
    if (window.__stims_agent === agentGlobal) {
      window.__stims_agent = undefined;
    }
    commands.registry.setGroup(COMMAND_GROUPS.agentVerbs, []);
  };
}
