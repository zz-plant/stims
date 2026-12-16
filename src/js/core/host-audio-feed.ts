/**
 * An embedding page that plays its own music can't hand that audio across
 * origins, but it can send its spectrum (`toil:audio_frame`). This module is
 * the meeting point: the demo audio graph registers a sink while it plays,
 * and the bridge feeds frames to it. It holds no audio code itself, so the
 * bridge can import it without pulling the audio engine into the shell.
 */

/** What became of one host frame. */
export type HostAudioFrameOutcome = 'fed' | 'suspended' | 'stopped' | 'idle';

type HostAudioSink = (bands: readonly number[]) => HostAudioFrameOutcome;

let sink: HostAudioSink | null = null;

/** The demo audio graph calls this when it starts, and with null when it
 * stops. */
export function setHostAudioSink(next: HostAudioSink | null): void {
  sink = next;
}

/**
 * Feeds an embedding page's spectrum into the demo audio, in place of the
 * demo track. Returns 'idle' when no demo audio is playing to feed.
 */
export function feedHostAudioFrame(
  bands: readonly number[],
): HostAudioFrameOutcome {
  return sink ? sink(bands) : 'idle';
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
