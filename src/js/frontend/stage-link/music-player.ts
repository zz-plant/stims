/**
 * Plays a `Score` in a loop until told otherwise.
 *
 * The AI sends a tune once and the tab keeps time from then on, because a
 * message takes far longer than a beat. A new score comes in on the next bar
 * line of the one that is playing.
 *
 * Sound goes to the speakers and, as a MediaStream, to the visualizer's
 * analyser: the same seam a file or a shared tab uses.
 *
 * `createMusicPlayer` must be called from a click or a tap. That is what lets
 * the browser play sound later, when the AI's first notes arrive with nobody
 * touching the page.
 */
import {
  BEATS_PER_BAR,
  INSTRUMENTS,
  type Instrument,
  type Score,
  type ScorePart,
} from '../../core/stage-link/score.ts';
import {
  createNoise,
  createRoom,
  playVoice,
  type VoiceBench,
} from './synth-voices.ts';

/** How far ahead notes are handed to the audio clock. More than a second,
 * because a background tab's timers fire about once a second. */
const HORIZON_SECONDS = 1.6;
const TICK_MS = 200;
const FADE_SECONDS = 0.35;
/** Everything the AI plays stays under this, whatever volumes it asks for. */
const MASTER_LEVEL = 0.75;

interface Performance {
  score: Score;
  startsAt: number;
  /** Null while it plays on. */
  endsAt: number | null;
  out: GainNode;
  parts: Array<{ part: ScorePart; into: GainNode; next: number }>;
}

export interface MusicReport {
  playing: boolean;
  tempo: number | null;
  instruments: Instrument[];
  level: number;
  blocked: boolean;
}

export interface MusicPlayer {
  /** A copy of the sound, for the visualizer. */
  stream: MediaStream;
  /** Starts a score, or swaps it in at the next bar. Returns the wait. */
  play(score: Score): number;
  stop(): void;
  report(): MusicReport;
  /** What is playing or about to; null when nothing is. */
  score(): Score | null;
  /** For a tap: browsers may hold sound again after a call or a lock. */
  wake(): void;
  dispose(): void;
}

export const secondsPerBar = (tempo: number) => (60 / tempo) * BEATS_PER_BAR;

/** The first bar line at or after `now`, counted from `startsAt`. */
export function nextBar(startsAt: number, tempo: number, now: number): number {
  const bar = secondsPerBar(tempo);
  return startsAt + Math.max(0, Math.ceil((now - startsAt) / bar)) * bar;
}

export function createMusicPlayer(
  context: AudioContext = new AudioContext(),
): MusicPlayer {
  void context.resume();

  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.2;
  const master = context.createGain();
  master.gain.value = MASTER_LEVEL;
  const meter = context.createAnalyser();
  meter.fftSize = 2048;
  const tap = context.createMediaStreamDestination();
  limiter.connect(master);
  master.connect(context.destination);
  master.connect(tap);
  master.connect(meter);

  const room = context.createConvolver();
  room.buffer = createRoom(context);
  room.connect(limiter);

  const bench: VoiceBench = { context, noise: createNoise(context) };
  const samples = new Float32Array(meter.fftSize);
  let performances: Performance[] = [];
  /** Loudest recent moment, falling away over a couple of seconds, so a gap
   * between two notes does not read as silence. */
  let level = 0;

  const release = (performance: Performance) => {
    performance.out.disconnect();
    for (const { into } of performance.parts) into.disconnect();
  };

  const begin = (score: Score, startsAt: number): Performance => {
    const out = context.createGain();
    out.connect(limiter);
    return {
      score,
      startsAt,
      endsAt: null,
      out,
      parts: score.parts.map((part) => {
        const into = context.createGain();
        into.gain.value = part.volume;
        const dry = context.createGain();
        dry.gain.value = 1 - part.reverb * 0.5;
        const wet = context.createGain();
        wet.gain.value = part.reverb;
        into.connect(dry).connect(out);
        into.connect(wet).connect(room);
        return { part, into, next: 0 };
      }),
    };
  };

  /** Fades a performance out at `at` and lets go of it afterwards. */
  const finish = (performance: Performance, at: number) => {
    if (performance.endsAt !== null && performance.endsAt <= at) return;
    performance.endsAt = at;
    // The parts, not only `out`: reverb leaves from the parts.
    for (const { part, into } of performance.parts) {
      into.gain.cancelScheduledValues(0);
      into.gain.setValueAtTime(part.volume, at);
      into.gain.linearRampToValueAtTime(0, at + FADE_SECONDS);
    }
  };

  const schedule = (performance: Performance, until: number) => {
    const beat = 60 / performance.score.tempo;
    const end = Math.min(until, performance.endsAt ?? until);
    for (const lane of performance.parts) {
      const { part } = lane;
      if (part.events.length === 0) continue;
      const loop = part.bars * BEATS_PER_BAR;
      for (;;) {
        const event = part.events[lane.next % part.events.length];
        if (!event) break;
        const round = Math.floor(lane.next / part.events.length);
        const at = performance.startsAt + (round * loop + event.start) * beat;
        if (at >= end) break;
        lane.next += 1;
        // Too late to be on time, as after a laptop wakes: skip it.
        if (at < context.currentTime - 0.05) continue;
        playVoice(
          bench,
          {
            instrument: part.instrument,
            notes: event.notes,
            at: Math.max(at, context.currentTime),
            seconds: event.length * beat,
            brightness: part.brightness,
          },
          lane.into,
        );
      }
    }
  };

  const tick = () => {
    const now = context.currentTime;
    performances = performances.filter((performance) => {
      const over =
        performance.endsAt !== null &&
        now > performance.endsAt + FADE_SECONDS + 0.1;
      if (over) release(performance);
      else schedule(performance, now + HORIZON_SECONDS);
      return !over;
    });
    meter.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    level = Math.max(Math.sqrt(sum / samples.length), level * 0.8);
  };
  const timer = setInterval(tick, TICK_MS);

  const current = () =>
    performances.find((performance) => performance.endsAt === null) ?? null;

  return {
    stream: tap.stream,
    play(score) {
      const now = context.currentTime;
      const playing = current();
      const startsAt =
        playing && playing.startsAt <= now
          ? nextBar(playing.startsAt, playing.score.tempo, now + 0.15)
          : (playing?.startsAt ?? now + 0.15);
      if (playing) finish(playing, startsAt);
      performances.push(begin(score, startsAt));
      tick();
      return startsAt - now;
    },
    stop() {
      for (const performance of performances) {
        finish(performance, context.currentTime);
      }
    },
    report() {
      const playing = current();
      return {
        playing: playing !== null,
        tempo: playing?.score.tempo ?? null,
        instruments: INSTRUMENTS.filter((instrument) =>
          playing?.score.parts.some((part) => part.instrument === instrument),
        ),
        level,
        blocked: context.state !== 'running',
      };
    },
    score: () => current()?.score ?? null,
    wake() {
      if (context.state !== 'running') void context.resume();
    },
    dispose() {
      clearInterval(timer);
      for (const performance of performances) release(performance);
      performances = [];
      void context.close();
    },
  };
}
