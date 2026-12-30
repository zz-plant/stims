/**
 * A whole show in one command: music, pictures, movement, words and choices,
 * laid out in sections that last a number of bars.
 *
 * An AI's answers are far slower than a beat, and a chat only runs while
 * somebody is typing in it. So the AI writes the show first, the tab checks
 * all of it, and the tab then performs it without asking the AI anything.
 * What the people watching choose along the way picks the next section here,
 * in the tab.
 *
 * Checked whole before a note sounds: a show with a mistake in section nine
 * is sent back with the reason, not stopped in the middle of the evening.
 *
 * Shared by the tab, which decides, and the hosted tools, which explain.
 */
import {
  BEATS_PER_BAR,
  busiestBar,
  finite,
  level,
  parsePart,
  quote,
  SCORE_LIMITS,
  type ScorePart,
} from './score.ts';
import {
  parseWords,
  readingSeconds,
  WORDS_LIMITS,
  WORDS_STYLES,
  type WordsStyle,
} from './words.ts';

export const SHOW_LIMITS = {
  parts: 32,
  sections: 40,
  barsPerSection: 32,
  minSectionSeconds: 2,
  /** A section that changes the preset lasts at least this long. The change
   * is asked for a moment early so that it lands on the bar, and the presets
   * must still be more than four seconds apart. */
  minPresetSeconds: 6,
  /** Read the question, talk it over, press. */
  minAskSeconds: 8,
  /** Written length, start to end in list order. */
  seconds: 20 * 60,
  /** Played length. Choices may loop back, and a loop has to end. */
  playedSeconds: 28 * 60,
  choices: 4,
  words: 150,
  nameLength: 40,
  countFrom: 10,
} as const;

/** How a section leads into the next one. */
export const SHOW_ENDINGS = ['none', 'fill', 'rise', 'break'] as const;
export type ShowEnding = (typeof SHOW_ENDINGS)[number];

/** Seconds from the start of the section. */
export type ShowWords =
  | { style: WordsStyle; text: string; at: number; seconds: number }
  /** Counts down to 1, one number each `every` seconds. */
  | {
      style: 'count';
      from: number;
      every: number;
      at: number;
      seconds: number;
    };

export interface ShowAsk {
  question: string;
  choices: Array<{ label: string; next: number | null }>;
}

export interface ShowSection<Move> {
  name: string | null;
  bars: number;
  tempo: number;
  seconds: number;
  parts: ScorePart[];
  /** Start and end of the tone sweep: 0 is muffled, 1 is open. */
  filter: [number, number];
  volume: [number, number];
  ending: ShowEnding;
  presetId: string | null;
  move: Move | null;
  words: ShowWords[];
  ask: ShowAsk | null;
  /** The section after this one; null when the show ends here. */
  next: number | null;
}

export interface Show<Move> {
  title: string | null;
  /** How far the kick pushes everything else down, 0 to 1. */
  pump: number;
  /** How late every second sixteenth is, 0 to 1. */
  swing: number;
  sections: ShowSection<Move>[];
  /** Whether the show plays anything itself. */
  music: boolean;
}

export type ShowResult<Move> =
  | { ok: true; show: Show<Move> }
  | { ok: false; error: string };

/** Reads one `move`; the glide grammar lives with the controls it moves. */
export type MoveParser<Move> = (
  raw: Record<string, unknown>,
  defaultSeconds: number,
) => { move: Move } | { error: string };

const MAX_PROBLEMS = 6;
const END = 'end';

export const barSeconds = (tempo: number) => (60 / tempo) * BEATS_PER_BAR;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const key = (name: string) => name.trim().toLowerCase();

const shortName = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name !== '' && name.length <= SHOW_LIMITS.nameLength ? name : null;
};

/** `[0.2, 1]`, or one number that holds. */
function sweep(value: unknown): [number, number] | null {
  if (value === undefined || value === null) return [1, 1];
  const [from, to] = Array.isArray(value) ? value : [value, value];
  const start = level(from, 1);
  const end = level(to ?? from, 1);
  return start === null || end === null ? null : [start, end];
}

export function parseShow<Move>(
  input: unknown,
  parseMove: MoveParser<Move>,
): ShowResult<Move> {
  const problems: string[] = [];
  const problem = (text: string) => {
    if (problems.length < MAX_PROBLEMS && !problems.includes(text)) {
      problems.push(text);
    }
    return null;
  };
  const fail = (): ShowResult<Move> => ({
    ok: false,
    error: problems.join(' '),
  });

  if (!isRecord(input)) return { ok: false, error: 'Send a show.' };
  const tempoOf = (value: unknown, where: string): number | null =>
    finite(value) &&
    value >= SCORE_LIMITS.minTempo &&
    value <= SCORE_LIMITS.maxTempo
      ? value
      : problem(
          `${where} must be ${SCORE_LIMITS.minTempo} to ${SCORE_LIMITS.maxTempo} beats a minute.`,
        );

  const tempo = tempoOf(input.tempo, 'tempo') ?? 120;
  const pump = level(input.pump, 0) ?? 0;
  const swing = level(input.swing, 0) ?? 0;
  let title: string | null = null;
  if (input.title !== undefined && input.title !== null) {
    const words = parseWords(input.title, WORDS_LIMITS.title, 'title');
    if (words.ok) title = words.text;
    else problem(words.error);
  }

  // The parts, by the names the sections use.
  const parts = new Map<string, ScorePart>();
  const rawParts = input.parts ?? [];
  if (!Array.isArray(rawParts)) problem('parts must be a list.');
  else if (rawParts.length > SHOW_LIMITS.parts) {
    problem(`${rawParts.length} parts; the limit is ${SHOW_LIMITS.parts}.`);
  } else {
    for (const [index, raw] of rawParts.entries()) {
      const name = shortName(isRecord(raw) ? raw.name : null);
      if (!name) {
        problem(
          `Part ${index + 1} needs a name of 1 to ${SHOW_LIMITS.nameLength} characters.`,
        );
        continue;
      }
      if (parts.has(key(name))) {
        problem(`Two parts are called ${quote(name)}.`);
        continue;
      }
      const part = parsePart(raw, `Part ${quote(name)}`);
      if ('error' in part) problem(part.error);
      else parts.set(key(name), part);
    }
  }

  const rawSections = input.sections;
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    problem('sections must list at least one section.');
    return fail();
  }
  if (rawSections.length > SHOW_LIMITS.sections) {
    problem(
      `${rawSections.length} sections; the limit is ${SHOW_LIMITS.sections}.`,
    );
    return fail();
  }
  if (!rawSections.every(isRecord)) {
    problem('Every section must be an object.');
    return fail();
  }

  // Names first, because a choice may point forwards.
  const names = new Map<string, number>();
  for (const [index, raw] of rawSections.entries()) {
    if (raw.name === undefined || raw.name === null) continue;
    const name = shortName(raw.name);
    if (!name) {
      problem(
        `Section ${index + 1}: a name has 1 to ${SHOW_LIMITS.nameLength} characters.`,
      );
    } else if (key(name) === END) {
      problem(
        `Section ${index + 1}: "end" means the end of the show, so a section cannot have that name.`,
      );
    } else if (names.has(key(name))) {
      problem(`Two sections are called ${quote(name)}.`);
    } else names.set(key(name), index);
  }
  const after = (index: number) =>
    index + 1 < rawSections.length ? index + 1 : null;
  /** Where a go_to leads; the section in line when there is none. */
  const target = (value: unknown, index: number, where: string) => {
    if (value === undefined || value === null) return after(index);
    if (typeof value === 'string') {
      if (key(value) === END) return null;
      const found = names.get(key(value));
      if (found !== undefined) return found;
    }
    problem(
      `${where}: go_to ${quote(String(value))} is not the name of a section. Use a section's name, or "end".`,
    );
    return null;
  };

  const sections: ShowSection<Move>[] = [];
  let playing: ScorePart[] = [];
  let wordCount = 0;

  for (const [index, raw] of rawSections.entries()) {
    const own = shortName(raw.name);
    const where = `Section ${index + 1}${own ? ` (${own})` : ''}`;
    const speed =
      raw.tempo === undefined || raw.tempo === null
        ? tempo
        : (tempoOf(raw.tempo, `${where}: tempo`) ?? tempo);
    let bars = 4;
    if (
      finite(raw.bars) &&
      Number.isInteger(raw.bars) &&
      raw.bars >= 1 &&
      raw.bars <= SHOW_LIMITS.barsPerSection
    ) {
      bars = raw.bars;
    } else {
      problem(
        `${where}: bars must be a whole number from 1 to ${SHOW_LIMITS.barsPerSection}.`,
      );
    }
    const bar = barSeconds(speed);
    const seconds = bars * bar;
    const lasts = `${where} lasts ${seconds.toFixed(1)} seconds`;
    if (seconds < SHOW_LIMITS.minSectionSeconds) {
      problem(
        `${lasts}; a section needs at least ${SHOW_LIMITS.minSectionSeconds}.`,
      );
    }

    if (raw.play !== undefined && raw.play !== null) {
      playing = [];
      if (!Array.isArray(raw.play)) problem(`${where}: play must be a list.`);
      else {
        for (const name of new Set(raw.play.map((item) => key(String(item))))) {
          const part = parts.get(name);
          if (part) playing.push(part);
          else problem(`${where}: there is no part called ${quote(name)}.`);
        }
      }
      if (playing.length > SCORE_LIMITS.parts) {
        problem(
          `${where}: ${playing.length} parts play at once; the limit is ${SCORE_LIMITS.parts}.`,
        );
      }
      const busiest = playing.length > 0 ? busiestBar(playing) : 0;
      if (busiest > SCORE_LIMITS.notesPerBar) {
        problem(
          `${where}: ${busiest} notes start in the busiest bar; the limit is ${SCORE_LIMITS.notesPerBar}.`,
        );
      }
    }

    const filter = sweep(raw.filter);
    const volume = sweep(raw.volume);
    if (!filter || !volume) {
      problem(
        `${where}: filter and volume are a number from 0 to 1, or two of them for the start and the end.`,
      );
    }
    const ending = raw.ending ?? 'none';
    if (!(SHOW_ENDINGS as readonly unknown[]).includes(ending)) {
      problem(`${where}: ending must be ${SHOW_ENDINGS.join(', ')}.`);
    }

    let presetId: string | null = null;
    if (raw.preset !== undefined && raw.preset !== null) {
      if (
        typeof raw.preset !== 'string' ||
        raw.preset === '' ||
        raw.preset.length > 256
      ) {
        problem(`${where}: preset must be an id from search_presets.`);
      } else {
        presetId = raw.preset;
        if (seconds < SHOW_LIMITS.minPresetSeconds) {
          problem(
            `${lasts}; a section that changes the preset needs at least ${SHOW_LIMITS.minPresetSeconds}.`,
          );
        }
      }
    }

    let move: Move | null = null;
    if (raw.move !== undefined && raw.move !== null) {
      const parsed = isRecord(raw.move)
        ? parseMove(raw.move, seconds)
        : { error: 'move must be an object.' };
      if ('error' in parsed) problem(`${where}: ${parsed.error}`);
      else move = parsed.move;
    }

    const words = parseSectionWords(raw.words, { where, bar, bars }, problem);
    wordCount += words.length;

    let ask: ShowAsk | null = null;
    if (raw.ask !== undefined && raw.ask !== null) {
      const rawAsk = isRecord(raw.ask) ? raw.ask : {};
      const question = parseWords(
        rawAsk.question,
        WORDS_LIMITS.question,
        `${where}: the question`,
      );
      if (!question.ok) problem(question.error);
      if (
        !Array.isArray(rawAsk.choices) ||
        rawAsk.choices.length < 2 ||
        rawAsk.choices.length > SHOW_LIMITS.choices
      ) {
        problem(
          `${where}: a question needs 2 to ${SHOW_LIMITS.choices} choices.`,
        );
      } else {
        const choices = rawAsk.choices.map((item, at) => {
          const choice: Record<string, unknown> = isRecord(item)
            ? item
            : { label: item };
          const label = parseWords(
            choice.label,
            WORDS_LIMITS.label,
            `${where}: choice ${at + 1}`,
          );
          if (!label.ok) problem(label.error);
          return {
            label: label.ok ? label.text : '',
            next: target(choice.go_to, index, `${where}, choice ${at + 1}`),
          };
        });
        if (question.ok) ask = { question: question.text, choices };
      }
      if (seconds < SHOW_LIMITS.minAskSeconds) {
        problem(
          `${lasts}; a question needs at least ${SHOW_LIMITS.minAskSeconds}, to be read and answered.`,
        );
      }
    }

    sections.push({
      name: own,
      bars,
      tempo: speed,
      seconds,
      parts: playing,
      filter: filter ?? [1, 1],
      volume: volume ?? [1, 1],
      ending: ending as ShowEnding,
      presetId,
      move,
      words,
      ask,
      next: target(raw.go_to, index, where),
    });
  }

  const total = sections.reduce((sum, { seconds }) => sum + seconds, 0);
  if (total > SHOW_LIMITS.seconds) {
    problem(
      `The show lasts ${Math.round(total / 60)} minutes; the limit is ${SHOW_LIMITS.seconds / 60}.`,
    );
  }
  if (wordCount > SHOW_LIMITS.words) {
    problem(`${wordCount} lines of words; the limit is ${SHOW_LIMITS.words}.`);
  }
  if (problems.length > 0) return fail();
  return {
    ok: true,
    show: {
      title,
      pump,
      swing,
      sections,
      music: sections.some(({ parts: used }) => used.length > 0),
    },
  };
}

/** Words in the order they come up, each up long enough to be read. */
function parseSectionWords(
  raw: unknown,
  { where, bar, bars }: { where: string; bar: number; bars: number },
  problem: (text: string) => null,
): ShowWords[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    problem(`${where}: words must be a list.`);
    return [];
  }
  const end = bars * bar;
  const found: Array<{ words: ShowWords; needs: number }> = [];
  for (const [index, item] of raw.slice(0, SHOW_LIMITS.words + 1).entries()) {
    const entry = isRecord(item) ? item : {};
    const here = `${where}, words ${index + 1}`;
    const atBar = entry.at ?? 1;
    if (!finite(atBar) || atBar < 1 || atBar >= bars + 1) {
      problem(
        `${here}: at is the bar they come up on, from 1 to ${bars}. Fractions are fine: 1.5 is halfway through the first bar.`,
      );
      continue;
    }
    const at = (atBar - 1) * bar;

    if (entry.count !== undefined && entry.count !== null) {
      const from = entry.count;
      if (
        !finite(from) ||
        !Number.isInteger(from) ||
        from < 2 ||
        from > SHOW_LIMITS.countFrom
      ) {
        problem(`${here}: count is 2 to ${SHOW_LIMITS.countFrom}.`);
        continue;
      }
      // One number a beat, or every second beat when beats go by faster than
      // numbers can be read.
      const beat = bar / BEATS_PER_BAR;
      const every = beat < 0.4 ? beat * 2 : beat;
      const seconds = from * every;
      if (at + seconds > end + 0.01) {
        problem(
          `${here}: counting from ${from} takes ${(seconds / bar).toFixed(2)} bars, which runs past the end of the section.`,
        );
        continue;
      }
      found.push({
        words: { style: 'count', from, every, at, seconds },
        needs: seconds,
      });
      continue;
    }

    const style = entry.style ?? 'line';
    if (!(WORDS_STYLES as readonly unknown[]).includes(style)) {
      problem(`${here}: style must be ${WORDS_STYLES.join(' or ')}.`);
      continue;
    }
    const parsed = parseWords(
      entry.text,
      WORDS_LIMITS[style as WordsStyle],
      here,
    );
    if (!parsed.ok) {
      problem(parsed.error);
      continue;
    }
    const needs = readingSeconds(parsed.text);
    const asked =
      finite(entry.bars) && entry.bars > 0 ? entry.bars * bar : 2 * bar;
    found.push({
      words: {
        style: style as WordsStyle,
        text: parsed.text,
        at,
        seconds: Math.min(WORDS_LIMITS.maxSeconds, Math.max(asked, needs)),
      },
      needs,
    });
  }

  found.sort((a, b) => a.words.at - b.words.at);
  for (const [index, { words, needs }] of found.entries()) {
    // Titles and countdowns share the middle of the picture.
    const middle = words.style !== 'line';
    const next = found
      .slice(index + 1)
      .find((other) => (other.words.style !== 'line') === middle);
    const until = Math.min(next?.words.at ?? end, end);
    const room = until - words.at;
    if (room < needs - 0.05) {
      const what =
        words.style === 'count' ? 'the countdown' : quote(words.text);
      problem(
        `${where}: ${what} is up for ${room.toFixed(1)} seconds and needs ${needs.toFixed(1)} to be read. Bring it in earlier, or shorten it.`,
      );
    }
    words.seconds = Math.min(words.seconds, room);
  }
  return found.map(({ words }) => words);
}
