/**
 * The music an AI can send to a Stims tab: a tempo and up to eight parts,
 * each an instrument name and a pattern string.
 *
 * It is data, not code. The coding lab plays Strudel patterns, but Strudel
 * evaluates a pattern as JavaScript in the page, where it can read storage
 * and call the network as the site. That is fine for something you typed
 * yourself and not for something a stranger's AI sent. Here the string is
 * split into steps and checked one by one, and nothing in it is ever run.
 *
 * Pattern grammar:
 *   - bars are separated by `|`; every bar lasts four beats;
 *   - steps in a bar are separated by spaces and share the bar evenly;
 *   - a step is a note (`c3`, `eb4`, `f#2`), a chord (`c3,eb3,g3`), `x` for a
 *     drum or noise hit, `-` for a rest, or `_` to hold what came before;
 *   - louder: `X` for a drum, `c4!` for a note. Softer: `o` for a drum;
 *   - drum hits may be written without spaces: `X---x---X---x-o-`.
 * A part loops on its own, so a one-bar beat can run under a four-bar tune.
 *
 * Shared by the tab (which decides) and the hosted MCP tools (which describe
 * it), so this file has no DOM or Node imports.
 */

export const DRUM_INSTRUMENTS = [
  'kick',
  'snare',
  'clap',
  'hat',
  'openhat',
  'shaker',
  'rim',
  'tom',
  'crash',
  'waves',
] as const;
export const NOTE_INSTRUMENTS = [
  'bass',
  'sub',
  'acid',
  'pad',
  'strings',
  'choir',
  'keys',
  'organ',
  'marimba',
  'pluck',
  'bell',
  'brass',
  'lead',
] as const;
export const INSTRUMENTS = [...NOTE_INSTRUMENTS, ...DRUM_INSTRUMENTS] as const;

export type DrumInstrument = (typeof DRUM_INSTRUMENTS)[number];
export type Instrument = (typeof INSTRUMENTS)[number];

export const BEATS_PER_BAR = 4;
export const SCORE_LIMITS = {
  minTempo: 40,
  maxTempo: 180,
  parts: 8,
  patternLength: 2000,
  bars: 16,
  stepsPerBar: 32,
  notesPerChord: 6,
  /** Notes starting in any one bar, all parts together. Keeps a phone able
   * to play it. */
  notesPerBar: 96,
  lowestNote: 24, // c1
  highestNote: 96, // c7
} as const;

export interface ScoreEvent {
  /** Beats from the start of the part. */
  start: number;
  /** Beats until the note is let go. */
  length: number;
  /** MIDI note numbers; empty for a drum hit. */
  notes: number[];
  /** 1 is plain; see `ACCENT` and `GHOST`. */
  weight: number;
}

export const ACCENT = 1.35;
export const GHOST = 0.45;

export interface ScorePart {
  instrument: Instrument;
  volume: number;
  brightness: number;
  reverb: number;
  bars: number;
  events: ScoreEvent[];
}

export interface Score {
  tempo: number;
  parts: ScorePart[];
}

export type ScoreResult =
  | { ok: true; score: Score }
  | { ok: false; error: string };

const NOTE = /^([a-g])(#|s|b)?([0-8])$/;
const SEMITONES: Record<string, number> = {
  c: 0,
  d: 2,
  e: 4,
  f: 5,
  g: 7,
  a: 9,
  b: 11,
};
const REST = /^[-~.]$/;
const DENSE_HITS = /^[xXo\-~._]{2,}$/;
const HIT_WEIGHTS: Record<string, number> = { x: 1, X: ACCENT, o: GHOST };

/** `eb3` → 51. Null when it is not a note name. */
export function noteToMidi(name: string): number | null {
  const match = NOTE.exec(name.toLowerCase());
  if (!match) return null;
  const [, letter, accidental, octave] = match;
  const shift = accidental === 'b' ? -1 : accidental ? 1 : 0;
  return 12 * (Number(octave) + 1) + (SEMITONES[letter] ?? 0) + shift;
}

export function midiToHz(note: number): number {
  return 440 * 2 ** ((note - 69) / 12);
}

export const isDrum = (instrument: Instrument): instrument is DrumInstrument =>
  (DRUM_INSTRUMENTS as readonly string[]).includes(instrument);

/** Quotes a piece of the request back, short enough to be readable. */
export function quote(text: string): string {
  return `"${text.length > 24 ? `${text.slice(0, 24)}…` : text}"`;
}

export function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parsePattern(
  pattern: string,
  instrument: Instrument,
  where: string,
): { bars: number; events: ScoreEvent[] } | { error: string } {
  const drum = isDrum(instrument);
  if (pattern.length > SCORE_LIMITS.patternLength) {
    return {
      error: `${where}: the pattern is ${pattern.length} characters long; the limit is ${SCORE_LIMITS.patternLength}.`,
    };
  }
  const bars = pattern
    .split('|')
    .map((bar) => bar.trim())
    .filter((bar, index, all) => {
      // A leading or trailing `|` is a bar line, not an empty bar.
      return bar !== '' || (index > 0 && index < all.length - 1);
    });
  if (bars.length === 0) return { error: `${where}: the pattern is empty.` };
  if (bars.length > SCORE_LIMITS.bars) {
    return {
      error: `${where}: ${bars.length} bars; the limit is ${SCORE_LIMITS.bars}.`,
    };
  }

  const events: ScoreEvent[] = [];
  /** The event `_` extends. A rest lets go of it. */
  let sounding: ScoreEvent | null = null;

  for (const [barIndex, bar] of bars.entries()) {
    const steps = bar
      .split(/\s+/)
      .filter(Boolean)
      .flatMap((step) =>
        drum && DENSE_HITS.test(step) ? step.split('') : [step],
      );
    if (steps.length > SCORE_LIMITS.stepsPerBar) {
      return {
        error: `${where}, bar ${barIndex + 1}: ${steps.length} steps; the limit is ${SCORE_LIMITS.stepsPerBar}.`,
      };
    }
    const length = BEATS_PER_BAR / Math.max(1, steps.length);
    if (steps.length === 0) sounding = null;

    for (const [stepIndex, step] of steps.entries()) {
      const at = `${where}, bar ${barIndex + 1}, step ${stepIndex + 1}`;
      if (REST.test(step)) {
        sounding = null;
        continue;
      }
      if (step === '_') {
        if (sounding) sounding.length += length;
        continue;
      }
      const start = barIndex * BEATS_PER_BAR + stepIndex * length;
      if (drum) {
        if (!Object.hasOwn(HIT_WEIGHTS, step)) {
          return {
            error: `${at}: ${quote(step)} is not a step for ${instrument}. Use x for a hit, X for a loud one, o for a soft one, - for a rest or _ to hold.`,
          };
        }
        const weight = HIT_WEIGHTS[step] ?? 1;
        sounding = { start, length, notes: [], weight };
        events.push(sounding);
        continue;
      }
      const loud = step.endsWith('!');
      const names = (loud ? step.slice(0, -1) : step)
        .split(',')
        .filter(Boolean);
      if (names.length > SCORE_LIMITS.notesPerChord) {
        return {
          error: `${at}: ${names.length} notes in one chord; the limit is ${SCORE_LIMITS.notesPerChord}.`,
        };
      }
      const notes: number[] = [];
      for (const name of names) {
        const note = noteToMidi(name);
        if (note === null) {
          return {
            error: `${at}: ${quote(name)} is not a note. Write notes like c3, eb4 or f#2, chords like c3,eb3,g3, - for a rest and _ to hold.`,
          };
        }
        if (note < SCORE_LIMITS.lowestNote || note > SCORE_LIMITS.highestNote) {
          return {
            error: `${at}: ${quote(name)} is out of range. Use c1 to c7.`,
          };
        }
        notes.push(note);
      }
      if (notes.length === 0) {
        return { error: `${at}: ${quote(step)} is not a step.` };
      }
      sounding = { start, length, notes, weight: loud ? ACCENT : 1 };
      events.push(sounding);
    }
  }

  return { bars: bars.length, events };
}

/** 0–1 setting with a default; out-of-range numbers are pulled in. */
export function level(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  if (!finite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

/** Loops that take longer than this to line up are judged by their busiest
 * bars all at once. */
const BARS_CHECKED = 5_040;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b;

/** Notes starting in the busiest bar once every part has looped. */
export function busiestBar(parts: ScorePart[]): number {
  const perBar = parts.map((part) => {
    const counts = new Array<number>(part.bars).fill(0);
    for (const event of part.events) {
      const bar = Math.floor(event.start / BEATS_PER_BAR);
      counts[bar] = (counts[bar] ?? 0) + Math.max(1, event.notes.length);
    }
    return counts;
  });
  // Loops of 3 and 4 bars meet in every combination, but only over 12.
  const together = perBar.reduce((bars, { length }) => lcm(bars, length), 1);
  if (together > BARS_CHECKED) {
    return perBar.reduce((sum, counts) => sum + Math.max(...counts), 0);
  }
  let busiest = 0;
  for (let bar = 0; bar < together; bar += 1) {
    let count = 0;
    for (const counts of perBar) count += counts[bar % counts.length] ?? 0;
    busiest = Math.max(busiest, count);
  }
  return busiest;
}

/** One part, or a sentence saying what is wrong with it. `label` is how the
 * sender would find it: "Part 2", or the name it gave the part. */
export function parsePart(
  raw: unknown,
  label: string,
): ScorePart | { error: string } {
  const part = (raw ?? {}) as Record<string, unknown>;
  const instrument = part.instrument as Instrument;
  if (!(INSTRUMENTS as readonly unknown[]).includes(instrument)) {
    return {
      error: `${label}: no instrument called ${quote(String(part.instrument))}. Use one of: ${INSTRUMENTS.join(', ')}.`,
    };
  }
  const where = `${label} (${instrument})`;
  if (typeof part.pattern !== 'string') {
    return { error: `${where}: pattern must be text.` };
  }
  const volume = level(part.volume, 0.7);
  const brightness = level(part.brightness, 0.5);
  const reverb = level(part.reverb, isDrum(instrument) ? 0.05 : 0.3);
  if (volume === null || brightness === null || reverb === null) {
    return {
      error: `${where}: volume, brightness and reverb are numbers from 0 to 1.`,
    };
  }
  const pattern = parsePattern(part.pattern, instrument, where);
  if ('error' in pattern) return pattern;
  return { instrument, volume, brightness, reverb, ...pattern };
}

/** Checks a request from outside and returns something the player can play,
 * or one sentence saying what is wrong and where. */
export function parseScore(input: unknown): ScoreResult {
  const fail = (error: string): ScoreResult => ({ ok: false, error });
  if (!input || typeof input !== 'object') return fail('Send tempo and parts.');
  const { tempo, parts } = input as { tempo?: unknown; parts?: unknown };
  if (
    !finite(tempo) ||
    tempo < SCORE_LIMITS.minTempo ||
    tempo > SCORE_LIMITS.maxTempo
  ) {
    return fail(
      `tempo must be ${SCORE_LIMITS.minTempo} to ${SCORE_LIMITS.maxTempo} beats a minute.`,
    );
  }
  if (!Array.isArray(parts) || parts.length === 0) {
    return fail('parts must list at least one part.');
  }
  if (parts.length > SCORE_LIMITS.parts) {
    return fail(`${parts.length} parts; the limit is ${SCORE_LIMITS.parts}.`);
  }

  const parsed: ScorePart[] = [];
  for (const [index, raw] of parts.entries()) {
    const part = parsePart(raw, `Part ${index + 1}`);
    if ('error' in part) return fail(part.error);
    parsed.push(part);
  }

  if (parsed.every((part) => part.events.length === 0)) {
    return fail('Every step is a rest, so nothing would sound.');
  }
  const busiest = busiestBar(parsed);
  if (busiest > SCORE_LIMITS.notesPerBar) {
    return fail(
      `${busiest} notes start in the busiest bar; the limit is ${SCORE_LIMITS.notesPerBar} across all parts.`,
    );
  }
  return { ok: true, score: { tempo, parts: parsed } };
}
