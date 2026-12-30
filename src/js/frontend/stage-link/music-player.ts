/**
 * Plays an AI's music: a `Score` in a loop until told otherwise, or the
 * sections of a planned show, one after another without a gap.
 *
 * The AI sends notes once and the tab keeps time from then on, because a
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
  GHOST,
  INSTRUMENTS,
  type Instrument,
  type Score,
  type ScoreEvent,
  type ScorePart,
} from '../../core/stage-link/score.ts';
import type { ShowEnding } from '../../core/stage-link/show.ts';
import { createPhoneSpeakers } from './phone-speakers.ts';
import {
  createNoise,
  createRoom,
  playVoice,
  type VoiceBench,
  type VoiceName,
} from './synth-voices.ts';

/** How far ahead notes are handed to the audio clock. More than a second,
 * because a background tab's timers fire about once a second. */
const HORIZON_SECONDS = 1.6;
const TICK_MS = 200;
const FADE_SECONDS = 0.35;
/** For the last notes of a section to die away under the next one. */
const TAIL_SECONDS = 4;
/** Everything the AI plays stays under this, whatever volumes it asks for. */
const MASTER_LEVEL = 0.66;

/** One section of a show, as the player needs it. */
export interface MusicSection {
  tempo: number;
  bars: number;
  parts: ScorePart[];
  filter: [number, number];
  volume: [number, number];
  ending: ShowEnding;
  /** The section before it built up to this one. */
  arrival: ShowEnding;
  pump: number;
  swing: number;
}

type LanePart = Omit<ScorePart, 'instrument'> & { instrument: VoiceName };

interface Performance {
  score: Score;
  startsAt: number;
  /** Null while it plays on. */
  endsAt: number | null;
  /** When nothing of it is left to hear. */
  overAt: number | null;
  section: MusicSection | null;
  /** Where its volume stands at a moment on the audio clock. */
  volumeAt: (at: number) => number;
  out: GainNode;
  send: GainNode;
  nodes: AudioNode[];
  lanes: Array<{ part: LanePart; into: GainNode; next: number }>;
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
  /** The audio clock, which stands still while the browser holds the sound. */
  now(): number;
  /** The next bar line of what is playing, or a moment from now. */
  nextStart(): number;
  /** Plays one section of a show at `startsAt` on that clock. Whatever else
   * is playing by then makes way. */
  playSection(section: MusicSection, startsAt: number): void;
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

/** The voices that make way for a fill. */
const FILL_CLEARS: readonly VoiceName[] = [
  'snare',
  'clap',
  'hat',
  'openhat',
  'shaker',
  'rim',
  'tom',
];
const UNDUCKED: readonly VoiceName[] = ['kick', 'riser', 'boom', 'crash'];

/** Beats before the end where a section falls silent, so what follows hits. */
export function silentBeats(ending: ShowEnding): number {
  return ending === 'break' ? 1 : ending === 'rise' ? 0.5 : 0;
}

/** Whether a part still plays at `beat`, given how its section ends. */
export function stillPlays(
  instrument: VoiceName,
  beat: number,
  beats: number,
  ending: ShowEnding,
): boolean {
  const left = beats - beat;
  if (left <= silentBeats(ending) + 1e-6) return false;
  if (ending === 'fill' && left <= 2 + 1e-6) {
    return !FILL_CLEARS.includes(instrument);
  }
  if (ending === 'rise' && left <= BEATS_PER_BAR + 1e-6) {
    return instrument !== 'kick';
  }
  return true;
}

const hit = (start: number, weight: number, length = 0.25): ScoreEvent => ({
  start,
  length,
  notes: [],
  weight,
});

/** The fills, risers and hits a section's ending and arrival call for. They
 * are written as parts, so they stop with the rest. */
export function transitionParts(section: MusicSection): LanePart[] {
  const beats = section.bars * BEATS_PER_BAR;
  const plain = { volume: 0.7, reverb: 0.15, bars: section.bars };
  const lanes: LanePart[] = [];
  if (section.parts.length > 0 && section.arrival !== 'none') {
    lanes.push({
      ...plain,
      instrument: 'crash',
      brightness: 0.5,
      reverb: 0.3,
      events: [hit(0, section.arrival === 'fill' ? 0.7 : 1, 4)],
    });
    if (section.arrival === 'rise') {
      lanes.push({
        ...plain,
        instrument: 'boom',
        brightness: 0.5,
        events: [hit(0, 1, 4)],
      });
    }
  }
  if (section.ending === 'fill') {
    const steps = [0, 0.5, 0.75, 1, 1.25, 1.5, 1.75];
    // Down the drums, ending on the biggest.
    for (const [index, brightness] of [0.95, 0.6, 0.25].entries()) {
      lanes.push({
        ...plain,
        instrument: 'tom',
        brightness,
        events: steps
          .filter((_, at) => Math.min(2, Math.floor(at / 2.4)) === index)
          .map((step) => hit(beats - 2 + step, 0.8 + step * 0.2)),
      });
    }
    lanes.push({
      ...plain,
      instrument: 'snare',
      brightness: 0.6,
      events: steps.map((step) => hit(beats - 2 + step, GHOST + step * 0.25)),
    });
  }
  if (section.ending === 'rise') {
    const length = Math.min(4, section.bars) * BEATS_PER_BAR;
    const from = beats - length;
    const until = beats - silentBeats('rise');
    lanes.push({
      ...plain,
      instrument: 'riser',
      brightness: 0.5,
      volume: 0.6,
      events: [hit(from, 1, until - from)],
    });
    // A roll that doubles as it nears: beats, then halves, then quarters.
    const roll: ScoreEvent[] = [];
    for (let beat = from; beat < until - 1e-6; ) {
      const share = (beat - from) / length;
      roll.push(hit(beat, 0.25 + share * 0.75));
      beat += share < 0.5 ? 1 : share < 0.75 ? 0.5 : 0.25;
    }
    lanes.push({
      ...plain,
      instrument: 'snare',
      brightness: 0.45,
      events: roll,
    });
  }
  return lanes;
}

/** Every second sixteenth comes late, up to a triplet's worth. */
export function swung(start: number, swing: number): number {
  const sixteenth = start * 4;
  const whole = Math.round(sixteenth);
  return Math.abs(sixteenth - whole) < 1e-6 && whole % 2 === 1
    ? start + (swing * 0.25) / 3
    : start;
}

/** 0 muffled to 1 open, by octaves. */
const openTo = (value: number) => 170 * (19_000 / 170) ** value;

export function createMusicPlayer(
  context: AudioContext = new AudioContext(),
): MusicPlayer {
  void context.resume();
  const speakers = createPhoneSpeakers(context);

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
    for (const node of performance.nodes) node.disconnect();
  };

  const begin = (
    score: Score,
    startsAt: number,
    section: MusicSection | null = null,
  ): Performance => {
    const nodes: AudioNode[] = [];
    const gain = (value: number) => {
      const node = context.createGain();
      node.gain.value = value;
      nodes.push(node);
      return node;
    };
    const out = gain(1);
    const send = gain(1);
    out.connect(limiter);
    send.connect(room);
    let dryIn: AudioNode = out;
    let wetIn: AudioNode = send;
    let volumeAt = (at: number): number => (at < startsAt ? 0 : 1);
    const endsAt = section
      ? startsAt + section.bars * secondsPerBar(section.tempo)
      : null;

    if (section && endsAt !== null) {
      const [quietFrom, quietTo] = section.volume;
      const silentFrom =
        endsAt - silentBeats(section.ending) * (60 / section.tempo);
      volumeAt = (at) =>
        at < startsAt || (at >= silentFrom && silentFrom < endsAt)
          ? 0
          : quietFrom +
            (quietTo - quietFrom) *
              Math.min(1, (at - startsAt) / (silentFrom - startsAt));
      for (const { gain: level } of [out, send]) {
        level.setValueAtTime(quietFrom, startsAt);
        if (quietFrom !== quietTo) {
          level.linearRampToValueAtTime(quietTo, silentFrom);
        }
        if (silentFrom < endsAt) {
          level.setValueAtTime(quietTo, silentFrom);
          level.linearRampToValueAtTime(0, silentFrom + 0.03);
        }
      }
      const [from, to] = section.filter;
      if (from < 1 || to < 1) {
        const tones = [out, send].map((next) => {
          const tone = context.createBiquadFilter();
          tone.type = 'lowpass';
          tone.Q.value = 1.1;
          tone.frequency.setValueAtTime(openTo(from), startsAt);
          tone.frequency.exponentialRampToValueAtTime(openTo(to), endsAt);
          tone.connect(next);
          nodes.push(tone);
          return tone;
        });
        [dryIn = out, wetIn = send] = tones;
      }
    }

    const parts: LanePart[] = section
      ? [...score.parts, ...transitionParts(section)]
      : score.parts;
    return {
      score,
      startsAt,
      endsAt,
      overAt: endsAt === null ? null : endsAt + TAIL_SECONDS,
      section,
      volumeAt,
      out,
      send,
      nodes,
      lanes: parts.map((part) => {
        const into = gain(part.volume);
        into.connect(gain(1 - part.reverb * 0.5)).connect(dryIn);
        into.connect(gain(part.reverb)).connect(wetIn);
        return { part, into, next: 0 };
      }),
    };
  };

  /** Fades a performance out at `at` and lets go of it afterwards. */
  const finish = (performance: Performance, at: number) => {
    const over = at + FADE_SECONDS + 0.1;
    if (performance.overAt !== null && performance.overAt <= over) return;
    performance.endsAt = Math.min(performance.endsAt ?? at, at);
    performance.overAt = over;
    for (const { gain } of [performance.out, performance.send]) {
      // A volume sweep under way goes on to `at`, and falls from there.
      gain.cancelScheduledValues(at);
      gain.linearRampToValueAtTime(performance.volumeAt(at), at);
      gain.linearRampToValueAtTime(0, at + FADE_SECONDS);
    }
  };

  /** Pushes everything else down for a moment under a kick. */
  const duck = (performance: Performance, at: number, room: number) => {
    const depth = performance.section?.pump ?? 0;
    if (depth <= 0) return;
    for (const { part, into } of performance.lanes) {
      if (UNDUCKED.includes(part.instrument)) continue;
      const low = part.volume * (1 - depth * 0.85);
      into.gain.setValueAtTime(part.volume, at);
      into.gain.linearRampToValueAtTime(low, at + 0.012);
      into.gain.linearRampToValueAtTime(
        part.volume,
        at + Math.min(0.32, Math.max(0.03, room * 0.92)),
      );
    }
  };

  const schedule = (performance: Performance, until: number) => {
    const { section } = performance;
    const beat = 60 / performance.score.tempo;
    const end = Math.min(until, performance.endsAt ?? until);
    const beats = section ? section.bars * BEATS_PER_BAR : 0;
    const silentAt = section
      ? (performance.endsAt ?? 0) - silentBeats(section.ending) * beat
      : Number.POSITIVE_INFINITY;
    const startOf = (part: LanePart, index: number) => {
      const event = part.events[index % part.events.length];
      const round = Math.floor(index / part.events.length);
      return (
        round * part.bars * BEATS_PER_BAR +
        swung(event?.start ?? 0, section?.swing ?? 0)
      );
    };
    for (const lane of performance.lanes) {
      const { part } = lane;
      if (part.events.length === 0) continue;
      for (;;) {
        const event = part.events[lane.next % part.events.length];
        if (!event) break;
        const from = startOf(part, lane.next);
        const at = performance.startsAt + from * beat;
        if (at >= end) break;
        lane.next += 1;
        // Too late to be on time, as after a laptop wakes: skip it.
        if (at < context.currentTime - 0.05) continue;
        const own =
          !section || performance.score.parts.includes(part as ScorePart);
        if (
          section &&
          own &&
          !stillPlays(part.instrument, from, beats, section.ending)
        ) {
          continue;
        }
        if (part.instrument === 'kick') {
          duck(performance, at, (startOf(part, lane.next) - from) * beat);
        }
        playVoice(
          bench,
          {
            instrument: part.instrument,
            notes: event.notes,
            at: Math.max(at, context.currentTime),
            // A held note is let go where its section ends.
            seconds: Math.max(
              0.05,
              Math.min(event.length * beat, silentAt - at),
            ),
            brightness: part.brightness,
            weight: event.weight,
          },
          lane.into,
        );
      }
    }
  };

  const tick = () => {
    const now = context.currentTime;
    performances = performances.filter((performance) => {
      const over = performance.overAt !== null && now > performance.overAt;
      if (over) release(performance);
      else schedule(performance, now + HORIZON_SECONDS);
      return !over;
    });
    meter.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    level = Math.max(Math.sqrt(sum / samples.length), level * 0.8);
  };
  const timer = setInterval(() => {
    tick();
    // Once the last notes have died away.
    if (performances.length === 0) speakers.release();
  }, TICK_MS);

  const add = (performance: Performance) => {
    speakers.hold();
    performances.push(performance);
    tick();
  };

  /** Playing now, or next when nothing is. */
  const current = () =>
    performances.find(
      ({ endsAt }) => endsAt === null || endsAt > context.currentTime,
    ) ?? null;

  const nextStart = () => {
    const now = context.currentTime;
    const playing = current();
    if (!playing) return now + 0.15;
    return playing.startsAt <= now
      ? nextBar(playing.startsAt, playing.score.tempo, now + 0.15)
      : playing.startsAt;
  };

  return {
    stream: tap.stream,
    play(score) {
      const startsAt = nextStart();
      for (const performance of performances) finish(performance, startsAt);
      add(begin(score, startsAt));
      return startsAt - context.currentTime;
    },
    now: () => context.currentTime,
    nextStart,
    playSection(section, startsAt) {
      for (const performance of performances) {
        // The section before this one ends here by itself, and rings on.
        if (
          performance.endsAt === null ||
          performance.endsAt > startsAt + 0.01
        ) {
          finish(performance, startsAt);
        }
      }
      add(
        begin(
          { tempo: section.tempo, parts: section.parts },
          startsAt,
          section,
        ),
      );
    },
    stop() {
      for (const performance of performances) {
        finish(performance, context.currentTime);
      }
    },
    report() {
      const playing = current();
      const sounding = playing !== null && playing.score.parts.length > 0;
      return {
        playing: sounding,
        tempo: sounding ? playing.score.tempo : null,
        instruments: INSTRUMENTS.filter((instrument) =>
          playing?.score.parts.some((part) => part.instrument === instrument),
        ),
        level,
        blocked: context.state !== 'running',
      };
    },
    score: () => {
      const playing = current()?.score;
      return playing && playing.parts.length > 0 ? playing : null;
    },
    wake() {
      if (context.state !== 'running') void context.resume();
    },
    dispose() {
      clearInterval(timer);
      speakers.dispose();
      for (const performance of performances) release(performance);
      performances = [];
      void context.close();
    },
  };
}
