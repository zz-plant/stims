/**
 * Field reports: what a preset view cost on a visitor's own device, sent only
 * after that visitor turned "Share field reports" on in Settings.
 *
 * Every change to memory use, frame pacing and the flash guard has so far
 * been measured in a cloud browser with a software rasterizer, which says
 * nothing about a phone or a cheap laptop. The anonymous dwell beacons
 * (preset-telemetry.ts) already carry an average frame rate. A field report
 * adds what an average hides, and what nothing else sends:
 *
 * - the frame rate at the 5th and 50th percentile of the view's frames, so a
 *   stutter shows even when the average looks fine;
 * - JavaScript heap in use (Chromium only) and the textures the renderer
 *   holds, with which view of the page load this was, so memory that keeps
 *   growing preset after preset shows as a slope;
 * - flashes the flash guard counted and how long it dimmed;
 * - the device's coarse memory bucket, its GPU maker and weak-GPU tier, and
 *   the deploy's commit, so one build can be compared with the next.
 *
 * Nothing in a report names a person or a device: no audio, no account, no
 * identifier that links one report to another, no GPU name, no screen size,
 * and the endpoint stores neither the country nor an address for these rows.
 *
 * Off by default. The preference is kept in localStorage on this device
 * only, and turning it off stops the next report.
 */
import type {
  TELEMETRY_GPU_VENDORS,
  TelemetryEvent,
} from '../edge-contracts.ts';
import { classifyGpuName, getGpuName } from '../gpu-name.ts';

const STORAGE_KEY = 'stims:field-reports';
export const FIELD_REPORT_EVENT = 'field-report';

/** Below this much rendered time a view's percentiles are noise. */
export const MIN_FIELD_REPORT_SPAN_MS = 5000;
/** At most this many reports per page load, however many presets play. */
export const MAX_FIELD_REPORTS_PER_SESSION = 30;
/** Frame gaps are counted in whole milliseconds up to this, then pooled. */
const HISTOGRAM_MAX_MS = 250;

type Listener = (enabled: boolean) => void;
const listeners = new Set<Listener>();
let enabled = false;
let hydrated = false;

function hydrate() {
  if (hydrated) return;
  hydrated = true;
  try {
    enabled = globalThis.localStorage?.getItem(STORAGE_KEY) === 'on';
  } catch {
    enabled = false;
  }
  if (enabled) void loadBuild();
}

/** Whether this visitor turned field reports on. False until they do. */
export function isFieldReportsEnabled(): boolean {
  hydrate();
  return enabled;
}

export function setFieldReportsEnabled(next: boolean): void {
  hydrate();
  enabled = next;
  try {
    if (next) globalThis.localStorage?.setItem(STORAGE_KEY, 'on');
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // The choice still holds for this visit.
  }
  if (next) void loadBuild();
  for (const listener of listeners) listener(next);
}

export function subscribeFieldReports(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// --- What one view measured ----------------------------------------------

const frameGaps = new Uint32Array(HISTOGRAM_MAX_MS + 1);
let frames = 0;
let spanMs = 0;
let flashes = 0;
let dimmedMs = 0;
let lastDecisionAt: number | null = null;
let lastEngaged = false;
let viewIndex = 0;

/** Starts a new view. Called when a preset becomes the visible one. */
export function resetFieldReportView(): void {
  // The first preset of a visit is where a saved opt-in is first read.
  hydrate();
  frameGaps.fill(0);
  frames = 0;
  spanMs = 0;
  flashes = 0;
  dimmedMs = 0;
  lastDecisionAt = null;
  lastEngaged = false;
  viewIndex += 1;
}

/** One rendered frame, `deltaMs` after the one before. */
export function noteFieldReportFrame(deltaMs: number): void {
  if (!enabled || !(deltaMs > 0) || !Number.isFinite(deltaMs)) return;
  frameGaps[Math.min(HISTOGRAM_MAX_MS, Math.max(1, Math.round(deltaMs)))] += 1;
  frames += 1;
  spanMs += deltaMs;
}

/**
 * One flash guard decision. Dimmed time is the time between decisions while
 * the guard was engaged, so a guard that samples less often still sums to the
 * same wall-clock time.
 */
export function noteFieldReportFlashDecision(
  decision: { flashed: boolean; engaged: boolean },
  nowMs: number,
): void {
  if (!enabled) return;
  if (decision.flashed) flashes += 1;
  if (lastDecisionAt !== null && lastEngaged && nowMs > lastDecisionAt) {
    // A gap this long is a paused or hidden tab, not dimmed viewing.
    dimmedMs += Math.min(nowMs - lastDecisionAt, 1000);
  }
  lastDecisionAt = nowMs;
  lastEngaged = decision.engaged;
}

/**
 * The frame rate at the 5th and 50th percentile of a view's frames, read
 * from a histogram of frame gaps in milliseconds: the slowest 5% of frames
 * ran at or below `fpsP5`.
 */
export function frameRatePercentiles(
  gaps: ArrayLike<number>,
  count: number,
): { fpsP5?: number; fpsP50?: number } {
  if (count <= 0) return {};
  const gapAt = (fraction: number) => {
    const rank = Math.ceil(count * fraction);
    let seen = 0;
    for (let ms = 0; ms < gaps.length; ms += 1) {
      seen += gaps[ms] ?? 0;
      if (seen >= rank) return Math.max(1, ms);
    }
    return gaps.length - 1;
  };
  const toFps = (ms: number) => Math.round(10000 / ms) / 10;
  return { fpsP5: toFps(gapAt(0.95)), fpsP50: toFps(gapAt(0.5)) };
}

// --- The device and the build --------------------------------------------

type TexturesProbe = () => number | null | undefined;
let texturesProbe: TexturesProbe | null = null;

/** Lets the runtime say how many textures its renderer holds. */
export function setFieldReportTexturesProbe(probe: TexturesProbe | null) {
  texturesProbe = probe;
}

/** Three's renderers, WebGL and WebGPU alike, count textures in `info`. */
export function readRendererTextures(renderer: unknown): number | undefined {
  const textures = (
    renderer as { info?: { memory?: { textures?: unknown } } } | null
  )?.info?.memory?.textures;
  return typeof textures === 'number' ? textures : undefined;
}

const VENDOR_PATTERNS: [RegExp, (typeof TELEMETRY_GPU_VENDORS)[number]][] = [
  [/swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/i, 'software'],
  [/\bapple\b/i, 'apple'],
  [/\badreno\b/i, 'adreno'],
  [/\bmali\b/i, 'mali'],
  [/\bpowervr\b/i, 'powervr'],
  [/\bintel\b/i, 'intel'],
  [/\b(?:amd|radeon|ati)\b/i, 'amd'],
  [/\b(?:nvidia|geforce|quadro|rtx|gtx)\b/i, 'nvidia'],
];

/**
 * The GPU's maker and weak-GPU tier, from its WebGL name. Only the class
 * leaves the device: `intel-mid`, `apple`, `unknown` and the like.
 */
export function classifyFieldReportGpu(
  name: string | null | undefined,
): NonNullable<TelemetryEvent['gpuClass']> {
  if (!name) return 'unknown';
  const vendor =
    VENDOR_PATTERNS.find(([pattern]) => pattern.test(name))?.[1] ?? 'other';
  const tier = classifyGpuName(name);
  return tier ? `${vendor}-${tier}` : vendor;
}

/**
 * The deploy's commit as a number: its first seven hex digits, which is what
 * `git log --oneline` prints. The report script turns it back into hex.
 */
export function parseBuildCommit(commit: unknown): number | undefined {
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(commit)) {
    return undefined;
  }
  return Number.parseInt(commit.slice(0, 7), 16);
}

let build: number | undefined;
let buildRequested = false;

/** Reads /deploy-manifest.json once, the first time reports are on. */
async function loadBuild(): Promise<void> {
  if (buildRequested || typeof fetch !== 'function') return;
  buildRequested = true;
  try {
    const response = await fetch('/deploy-manifest.json', {
      cache: 'no-store',
    });
    if (!response.ok) return;
    const body = (await response.json()) as { commit?: unknown };
    build = parseBuildCommit(body.commit);
  } catch {
    // A report without a build is still a report.
  }
}

function readHeapMb(): number | undefined {
  const memory = (
    globalThis.performance as
      | (Performance & { memory?: { usedJSHeapSize?: number } })
      | undefined
  )?.memory;
  const used = memory?.usedJSHeapSize;
  return typeof used === 'number' && used > 0
    ? Math.round((used / 1048576) * 10) / 10
    : undefined;
}

function readDeviceMemoryGb(): number | undefined {
  const value = (
    globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined
  )?.deviceMemory;
  return typeof value === 'number' && value > 0 ? value : undefined;
}

function readTextures(): number | undefined {
  try {
    const value = texturesProbe?.();
    return typeof value === 'number' && value >= 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

// --- Sending -------------------------------------------------------------

let sent = 0;
let lastReport: TelemetryEvent | null = null;
const reportListeners = new Set<(report: TelemetryEvent | null) => void>();

/**
 * The report for the view now ending, or null when there is nothing worth
 * sending: reports are off, the cap is reached, or too little was rendered.
 * `base` is what the dwell beacon already carries for the same view.
 */
export function buildFieldReport(base: TelemetryEvent): TelemetryEvent | null {
  if (!enabled || sent >= MAX_FIELD_REPORTS_PER_SESSION) return null;
  if (spanMs < MIN_FIELD_REPORT_SPAN_MS) return null;
  const report: TelemetryEvent = {
    ...base,
    event: FIELD_REPORT_EVENT,
    ...frameRatePercentiles(frameGaps, frames),
    flashes,
    dimmedMs: Math.round(dimmedMs),
    viewIndex,
    gpuClass: classifyFieldReportGpu(getGpuName()),
  };
  // Dwell time says how long a tab stayed open, not what it cost: left out.
  delete report.dwellMs;
  const optional = {
    heapMb: readHeapMb(),
    gpuTextures: readTextures(),
    deviceMemoryGb: readDeviceMemoryGb(),
    build,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (report as Record<string, unknown>)[key] = value;
  }
  return report;
}

/** Sends the ending view's report to `endpoint`, if there is one to send. */
export function sendFieldReport(base: TelemetryEvent, endpoint: string): void {
  const report = buildFieldReport(base);
  if (!report) return;
  try {
    if (typeof navigator === 'undefined' || !('sendBeacon' in navigator)) {
      return;
    }
    navigator.sendBeacon(
      endpoint,
      new Blob([JSON.stringify(report)], { type: 'application/json' }),
    );
    sent += 1;
    lastReport = report;
    for (const listener of reportListeners) listener(report);
  } catch {
    // Reporting must never break the app it reports on.
  }
}

/** The last report this page load sent, for Settings to show word for word. */
export function getLastFieldReport(): TelemetryEvent | null {
  return lastReport;
}

export function subscribeLastFieldReport(
  listener: (report: TelemetryEvent | null) => void,
): () => void {
  reportListeners.add(listener);
  return () => reportListeners.delete(listener);
}

/** Test-only reset of the preference, the view and the session's counts. */
export function resetFieldReportsForTests(): void {
  enabled = false;
  hydrated = false;
  sent = 0;
  lastReport = null;
  build = undefined;
  buildRequested = false;
  viewIndex = 0;
  texturesProbe = null;
  listeners.clear();
  reportListeners.clear();
  resetFieldReportView();
  hydrated = false;
  enabled = false;
  viewIndex = 0;
}
