/**
 * What the daily Mac check remembers and how it decides: which presets are
 * next, when a suspect becomes a problem, and when switching or drawing has
 * become slower. Plain data and functions, so the rules run in unit tests
 * with no browser and no Mac (scripts/daily-check.ts does the running).
 *
 * A measurement is never a problem by itself. A preset has to fail twice in
 * one run and again on a later day; a slowdown has to last three days.
 */
import type { FlashRiskLevel } from 'flash-guard';

/** Kanav's number: at most this long on the Mac per day. */
export const DAILY_BUDGET_MS = 5 * 60_000;
/** Too little left to start a browser and learn anything. */
export const MIN_START_MS = 45_000;

export type PresetOutcome =
  /** Draws on WebGPU. */
  | 'draws'
  /** Uses something WebGPU does not support, so Stims itself moves to WebGL. */
  | 'webgl-only'
  /** Nothing to see on WebGPU, a picture on WebGL. */
  | 'blank-webgpu'
  /** Nothing to see on either. */
  | 'blank-both'
  /** Never finished loading. */
  | 'no-load';

export interface PresetResult {
  id: string;
  outcome: PresetOutcome;
  /** From this run's WebGPU frames; 'unknown' when there was no picture. */
  flash: FlashRiskLevel;
  /** What the catalog tells visitors about flashing. */
  catalogFlash: FlashRiskLevel;
  ms: number;
  /** What went wrong while loading, for the log on the Mac only. */
  note?: string;
}

export interface SmoothnessRow {
  day: string;
  commit: string;
  gpu: string;
  browser: string;
  /** Longest gap between two frames in each preset switch, in ms. */
  switches: number[];
  /** Median script time per frame for each preset, in ms. */
  work: Record<string, number>;
}

export type ProblemKind =
  | 'blank-webgpu'
  | 'went-blank'
  | 'no-load'
  | 'flash'
  | 'freeze'
  | 'slow'
  | 'cannot-draw';

export interface Problem {
  kind: ProblemKind;
  /** The preset, or the measure for a slowdown. */
  subject: string;
  /** Short facts for the issue; built from numbers and catalog names only. */
  detail: string;
  since: string;
  commit: string;
}

export interface DailyState {
  version: 1;
  day: { date: string; spentMs: number; smoothnessDone: boolean };
  /** How many times the whole catalog has been covered. */
  cycle: number;
  /** Presets tested in this cycle. */
  tested: string[];
  /** Presets that have drawn here at least once, on either renderer. */
  drew: string[];
  /** Failed once; needs the same failure on a later day to count. */
  suspects: Record<string, { problem: Problem; day: string }>;
  problems: Record<string, Problem>;
  /** Problems whose issue was closed: not reported again until they pass. */
  dismissed: string[];
  issue: { number: number; keys: string[]; bodyHash: string } | null;
  smoothness: SmoothnessRow[];
  /** Rows before this day no longer count towards "normal". */
  smoothnessFrom: string;
  /** Days in a row on which even the known-good preset drew nothing. */
  cannotDrawDays: string[];
  /** The Stims version the open problems were last retested on. */
  retestedOn: string;
  /** Queued presets already tested on this version, so each gets one turn. */
  queueTested: { commit: string; ids: string[] };
  /** Why the last scheduled start did nothing, or null after a run. */
  lastSkip: { at: string; reason: string } | null;
  lastRun: { at: string; summary: string } | null;
}

export function emptyState(): DailyState {
  return {
    version: 1,
    day: { date: '', spentMs: 0, smoothnessDone: false },
    cycle: 1,
    tested: [],
    drew: [],
    suspects: {},
    problems: {},
    dismissed: [],
    issue: null,
    smoothness: [],
    smoothnessFrom: '',
    cannotDrawDays: [],
    retestedOn: '',
    queueTested: { commit: '', ids: [] },
    lastSkip: null,
    lastRun: null,
  };
}

/** Local calendar day, YYYY-MM-DD. */
export function dayOf(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function startDay(state: DailyState, day: string): void {
  if (state.day.date !== day) {
    state.day = { date: day, spentMs: 0, smoothnessDone: false };
  }
}

export function remainingMs(state: DailyState): number {
  return Math.max(0, DAILY_BUDGET_MS - state.day.spentMs);
}

const problemKey = (kind: ProblemKind, subject: string) => `${kind}:${subject}`;

/** Kinds decided by testing one preset, as opposed to timing or start-up. */
const PRESET_KINDS: readonly ProblemKind[] = [
  'blank-webgpu',
  'went-blank',
  'no-load',
  'flash',
];
/** At most this many retests a day, so new presets still get their turn. */
const MAX_RETESTS = 6;

/**
 * The presets to test, most useful first: suspects from an earlier day, then
 * known problems when the approved version is new, then the ones queued in
 * that version (daily-check-queue.ts), then the rest of the catalog in order. Starts the next cycle when this one is complete.
 */
export function planBatch(
  state: DailyState,
  catalog: readonly string[],
  day: string,
  commit: string,
  queue: readonly string[] = [],
): string[] {
  const known = new Set(catalog);
  const presetOf = (key: string) => key.slice(key.indexOf(':') + 1);
  const retest = Object.entries(state.suspects)
    .filter(([, suspect]) => suspect.day < day)
    .map(([key]) => presetOf(key));
  if (state.retestedOn !== commit) {
    for (const key of [...Object.keys(state.problems), ...state.dismissed]) {
      if (PRESET_KINDS.some((kind) => key.startsWith(`${kind}:`))) {
        retest.push(presetOf(key));
      }
    }
  }
  const queueTested =
    state.queueTested.commit === commit ? state.queueTested.ids : [];
  const retests = [...new Set(retest)]
    .filter((id) => known.has(id))
    .slice(0, MAX_RETESTS);
  const first = [
    ...new Set([
      ...retests,
      ...queue.filter((id) => known.has(id) && !queueTested.includes(id)),
    ]),
  ];
  let tested = new Set(state.tested);
  if (catalog.every((id) => tested.has(id))) {
    state.cycle += 1;
    state.tested = [];
    tested = new Set();
  }
  return [
    ...first,
    ...catalog.filter((id) => !tested.has(id) && !first.includes(id)),
  ];
}

function findingOf(
  state: DailyState,
  result: PresetResult,
): { kind: ProblemKind; detail: string } | null {
  switch (result.outcome) {
    case 'blank-webgpu':
      return { kind: 'blank-webgpu', detail: 'draws on WebGL' };
    case 'no-load':
      return { kind: 'no-load', detail: 'never finished loading' };
    case 'blank-both':
      // Blank everywhere from the start is a property of the preset, which
      // the catalog-wide preset test covers. Blank after it has drawn here is
      // something that broke.
      return state.drew.includes(result.id)
        ? { kind: 'went-blank', detail: 'drew here before' }
        : null;
    default:
      break;
  }
  // Many presets flash and many are not rated. What is broken is a preset
  // that visitors are told is calm.
  if (
    result.flash === 'high' &&
    (result.catalogFlash === 'none' || result.catalogFlash === 'low')
  ) {
    return {
      kind: 'flash',
      detail: `over 3 flashes a second, catalog says "${result.catalogFlash}"`,
    };
  }
  return null;
}

/** Records one preset's result and moves it between suspect and problem. */
export function recordPreset(
  state: DailyState,
  result: PresetResult,
  day: string,
  commit: string,
): void {
  const finding = findingOf(state, result);
  const key = finding && problemKey(finding.kind, result.id);
  for (const kind of PRESET_KINDS) {
    const other = problemKey(kind, result.id);
    if (other === key) continue;
    delete state.suspects[other];
    delete state.problems[other];
    state.dismissed = state.dismissed.filter((entry) => entry !== other);
  }
  if (finding && key && !state.dismissed.includes(key)) {
    const suspect = state.suspects[key];
    if (!state.problems[key]) {
      const problem: Problem = {
        kind: finding.kind,
        subject: result.id,
        detail: finding.detail,
        since: suspect?.day ?? day,
        commit,
      };
      if (suspect && suspect.day < day) {
        state.problems[key] = problem;
        delete state.suspects[key];
      } else if (!suspect) {
        state.suspects[key] = { problem, day };
      }
    }
  }
  if (result.outcome === 'draws' || result.outcome === 'webgl-only') {
    if (!state.drew.includes(result.id)) state.drew.push(result.id);
  }
  if (!state.tested.includes(result.id)) state.tested.push(result.id);
}

/** Notes that a queued preset has had its turn on this version. */
export function recordQueued(
  state: DailyState,
  id: string,
  commit: string,
): void {
  if (state.queueTested.commit !== commit) {
    state.queueTested = { commit, ids: [] };
  }
  if (!state.queueTested.ids.includes(id)) state.queueTested.ids.push(id);
}

/**
 * True when a run says more about the machine than about the presets: this
 * many failures at once has meant a lost graphics device, not a bad batch.
 */
export function looksLikeMachineTrouble(
  results: readonly PresetResult[],
): boolean {
  const failed = results.filter(
    (r) => r.outcome !== 'draws' && r.outcome !== 'webgl-only',
  ).length;
  return failed >= 5 && failed / results.length > 0.3;
}

const CANNOT_DRAW_DAYS = 3;

/** Whether the preset known to draw did. Three bad days is a problem. */
export function recordCanary(
  state: DailyState,
  drew: boolean,
  day: string,
  commit: string,
): void {
  const key = problemKey('cannot-draw', 'webgpu');
  if (drew) {
    state.cannotDrawDays = [];
    delete state.problems[key];
    state.dismissed = state.dismissed.filter((entry) => entry !== key);
    return;
  }
  if (!state.cannotDrawDays.includes(day)) state.cannotDrawDays.push(day);
  const since = state.cannotDrawDays[0] ?? day;
  if (
    state.cannotDrawDays.length >= CANNOT_DRAW_DAYS &&
    !state.dismissed.includes(key)
  ) {
    state.problems[key] ??= {
      kind: 'cannot-draw',
      subject: 'webgpu',
      detail: 'even the test preset that always draws came out empty',
      since,
      commit,
    };
  }
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

const BASELINE_DAYS = 5;
const SLOW_DAYS = 3;
const KEEP_ROWS = 120;
/** A switch that holds one frame this long is visible whatever is normal. */
export const FREEZE_LIMIT_MS = 200;

/**
 * Adds a day's timing and decides whether switching or drawing got slower:
 * each of the last three days has to be well over the median of the first
 * five on this graphics card. "Well over" is a ratio and a floor together,
 * because a 1 ms frame that becomes 1.6 ms is nothing anyone sees.
 */
export function recordSmoothness(state: DailyState, row: SmoothnessRow): void {
  state.smoothness = [
    ...state.smoothness.filter((old) => old.day !== row.day),
    row,
  ].slice(-KEEP_ROWS);
  const rows = state.smoothness.filter(
    (old) => old.gpu === row.gpu && old.day >= state.smoothnessFrom,
  );
  const settle = (
    key: string,
    /** Whether the newest day on its own is over the line. */
    latestIsBad: boolean,
    problem: Omit<Problem, 'since' | 'commit'> | null,
  ) => {
    if (!problem && latestIsBad) return;
    if (!problem) {
      delete state.problems[key];
      state.dismissed = state.dismissed.filter((entry) => entry !== key);
    } else if (!state.dismissed.includes(key)) {
      const first = rows.at(-SLOW_DAYS) ?? row;
      state.problems[key] ??= {
        ...problem,
        since: first.day,
        commit: first.commit,
      };
    }
  };
  const compare = (
    read: (r: SmoothnessRow) => number | undefined,
    ratio: number,
    floorMs: number,
  ) => {
    const values = rows
      .map(read)
      .filter((value): value is number => value !== undefined);
    const recent = values.slice(-SLOW_DAYS);
    const normal = median(values.slice(0, BASELINE_DAYS));
    const over = (v: number) => v > normal * ratio && v > normal + floorMs;
    const slower =
      values.length >= BASELINE_DAYS + SLOW_DAYS && recent.every(over);
    const latest = values.at(-1) ?? 0;
    return {
      recent,
      normal,
      slower,
      latest,
      latestIsBad: over(latest),
      now: median(recent),
    };
  };

  const freeze = compare((r) => median(r.switches), 1.5, 60);
  const overLimit =
    freeze.recent.length >= SLOW_DAYS &&
    freeze.recent.every((v) => v > FREEZE_LIMIT_MS);
  settle(
    problemKey('freeze', 'switching'),
    freeze.latestIsBad || freeze.latest > FREEZE_LIMIT_MS,
    freeze.slower || overLimit
      ? {
          kind: 'freeze',
          subject: 'switching',
          detail: `one frame held for ${freeze.now.toFixed(0)} ms${
            freeze.slower ? `, normally ${freeze.normal.toFixed(0)} ms` : ''
          }`,
        }
      : null,
  );
  for (const preset of Object.keys(row.work)) {
    const work = compare((r) => r.work[preset], 1.3, 1.5);
    settle(
      problemKey('slow', preset),
      work.latestIsBad,
      work.slower
        ? {
            kind: 'slow',
            subject: preset,
            detail: `${work.now.toFixed(1)} ms of script per frame, normally ${work.normal.toFixed(1)} ms`,
          }
        : null,
    );
  }
}

/**
 * The issue was closed by hand: stop reporting what it listed. A slowdown
 * becomes the new normal.
 */
export function dismissIssue(state: DailyState, day: string): void {
  if (!state.issue) return;
  for (const key of state.issue.keys) {
    delete state.problems[key];
    if (!state.dismissed.includes(key)) state.dismissed.push(key);
    if (key.startsWith('freeze:') || key.startsWith('slow:')) {
      state.smoothnessFrom = day;
    }
  }
  state.issue = null;
}
