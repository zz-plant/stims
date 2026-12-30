/**
 * Words an AI may put over the picture on somebody's stage.
 *
 * They are shown as text and nothing else: the page never builds markup from
 * them. Anything that would send the people watching somewhere is refused,
 * because a stage is a trusted place to read "go to this address" from and
 * the sender may be anyone's AI.
 *
 * Shared by the tab, which decides, and the hosted tools, which explain.
 */

export const WORDS_STYLES = ['title', 'line'] as const;
export type WordsStyle = (typeof WORDS_STYLES)[number];

export const WORDS_LIMITS = {
  title: 60,
  line: 140,
  question: 80,
  label: 32,
  /** Text changing faster than this is a flicker, and unreadable. */
  minSeconds: 1.5,
  secondsPerCharacter: 0.055,
  maxSeconds: 30,
} as const;

/** Letters that hide, reverse or pile up. The joiner inside emoji stays. */
const HIDDEN =
  /[\p{Cc}\u00ad\u061c\u115f\u1160\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;
const PILED_MARKS = /(\p{M}{3})\p{M}+/gu;

/** `https:`, `www.`, `name@place` and `word.word`, which covers every bare
 * web address. "e.g." and "U.S." have single letters, so they pass. */
const ADDRESS =
  /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\S@\S|[\p{L}\p{N}-]{2,}[.\u3002\uff0e\uff61][\p{L}]{2,}/iu;
/** Seven or more digits written the way a phone number is. */
const PHONE = /(?:\d[\s().+-]*){7,}/;

export type WordsResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

export function parseWords(
  input: unknown,
  limit: number,
  where: string,
): WordsResult {
  if (typeof input !== 'string') {
    return { ok: false, error: `${where} must be text.` };
  }
  // Cut before cleaning, so a huge string costs nothing.
  const text = input
    .slice(0, limit * 8)
    .replace(/\s+/gu, ' ')
    .replace(HIDDEN, '')
    .replace(PILED_MARKS, '$1')
    .trim();
  if (text === '') return { ok: false, error: `${where} is empty.` };
  const length = [...text].length;
  if (length > limit) {
    return {
      ok: false,
      error: `${where} is ${length} characters long; the limit is ${limit}.`,
    };
  }
  if (ADDRESS.test(text) || PHONE.test(text)) {
    return {
      ok: false,
      error: `${where} reads as a web address, an email or a phone number, and those cannot go on the screen. If it is not one, put a space after the full stop.`,
    };
  }
  return { ok: true, text };
}

/** How long words must stay up to be read. */
export function readingSeconds(text: string): number {
  return Math.max(
    WORDS_LIMITS.minSeconds,
    0.6 + [...text].length * WORDS_LIMITS.secondsPerCharacter,
  );
}
