/**
 * An embedding page that plays its own music can't hand that audio across
 * origins, but it can send its spectrum (`toil:audio_frame`) plus optional
 * musical intention lookahead (`tension`, `flourish`, `breakdown`, `section`,
 * `opportunity`). This module is the meeting point: the demo audio graph
 * registers a sink while it plays, and the bridge feeds frames to it. It holds
 * no audio code itself, so the bridge can import it without pulling the audio
 * engine into the shell.
 */

/** What became of one host frame. */
export type HostAudioFrameOutcome = 'fed' | 'suspended' | 'stopped' | 'idle';

/** Optional musical intention lookahead streamed by score-first hosts (e.g. video-engine / Groove). */
export interface HostMusicalIntent {
  tension?: number;
  flourish?: number;
  breakdown?: number;
  section?: number;
  opportunity?: number;
}

const HOST_INTENT_TTL_MS = 600;

type HostAudioSink = (bands: readonly number[]) => HostAudioFrameOutcome;

let sink: HostAudioSink | null = null;
let latestIntent: HostMusicalIntent | null = null;
let latestIntentAt = -Infinity;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export function sanitizeHostIntent(
  raw: unknown,
): HostMusicalIntent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: HostMusicalIntent = {};
  let count = 0;
  for (const key of [
    'tension',
    'flourish',
    'breakdown',
    'section',
    'opportunity',
  ] as const) {
    const v = src[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = clamp01(v);
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

/** The demo audio graph calls this when it starts, and with null when it
 * stops. */
export function setHostAudioSink(next: HostAudioSink | null): void {
  sink = next;
  if (!next) {
    latestIntent = null;
    latestIntentAt = -Infinity;
    if (typeof window !== 'undefined') {
      (
        window as Window & { __STIMS_HOST_INTENT__?: HostMusicalIntent | null }
      ).__STIMS_HOST_INTENT__ = null;
    }
  }
}

/**
 * Feeds an embedding page's spectrum (and optional musical intention lookahead)
 * into the demo audio, in place of the demo track. Returns 'idle' when no demo
 * audio is playing to feed.
 */
export function feedHostAudioFrame(
  bands: readonly number[],
  intent?: HostMusicalIntent,
  nowMs = Date.now(),
): HostAudioFrameOutcome {
  const cleanIntent = sanitizeHostIntent(intent);
  if (cleanIntent) {
    latestIntent = cleanIntent;
    latestIntentAt = nowMs;
    if (typeof window !== 'undefined') {
      (
        window as Window & { __STIMS_HOST_INTENT__?: HostMusicalIntent | null }
      ).__STIMS_HOST_INTENT__ = cleanIntent;
    }
  }
  return sink ? sink(bands) : 'idle';
}

/** Returns the latest fresh host musical intention, or null once stale (>600ms). */
export function getHostMusicalIntent(
  nowMs = Date.now(),
): HostMusicalIntent | null {
  if (!latestIntent || nowMs - latestIntentAt > HOST_INTENT_TTL_MS) {
    return null;
  }
  return latestIntent;
}

/** Maps however many bands the host measured onto ours, clamped to 0..1. */
export function resampleHostBands(
  bands: readonly number[],
  count: number,
): number[] {
  const out = new Array<number>(count).fill(0);
  if (bands.length === 0) return out;
  for (let i = 0; i < count; i += 1) {
    const at = count === 1 ? 0 : (i / (count - 1)) * (bands.length - 1);
    const lo = Math.floor(at);
    const hi = Math.min(bands.length - 1, lo + 1);
    const t = at - lo;
    const value = bands[lo] * (1 - t) + bands[hi] * t;
    out[i] = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }
  return out;
}
