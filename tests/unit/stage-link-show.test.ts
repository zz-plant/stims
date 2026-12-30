import { describe, expect, test } from 'bun:test';
import { parseStageCommand } from '../../src/js/core/stage-link/protocol.ts';
import {
  parseWords,
  readingSeconds,
} from '../../src/js/core/stage-link/words.ts';

const parts = [
  { name: 'Pad', instrument: 'pad', pattern: 'a2,e3 | f2,c3' },
  { name: 'kick', instrument: 'kick', pattern: 'X---x---X---x-o-' },
];
const show = (sections: unknown, extra: Record<string, unknown> = {}) =>
  parseStageCommand({
    action: 'show',
    show: { tempo: 120, parts, sections, ...extra },
  });
const good = (sections: unknown, extra?: Record<string, unknown>) => {
  const result = show(sections, extra);
  if (!result.ok) throw new Error(result.error);
  if (result.command.action !== 'show') throw new Error('not a show');
  return result.command.show;
};
const wrong = (sections: unknown, extra?: Record<string, unknown>) => {
  const result = show(sections, extra);
  return result.ok ? '' : result.error;
};

describe('a planned show', () => {
  test('sections follow each other, keep their parts and know their length', () => {
    const { sections, music } = good([
      { bars: 4, play: ['pad'] },
      { bars: 8, tempo: 60 },
      { bars: 2, play: [] },
    ]);
    expect(sections.map(({ seconds }) => seconds)).toEqual([8, 32, 4]);
    expect(sections.map(({ next }) => next)).toEqual([1, 2, null]);
    expect(sections.map(({ parts: used }) => used.length)).toEqual([1, 1, 0]);
    expect(music).toBe(true);
    expect(good([{ bars: 4 }]).music).toBe(false);
  });

  test('answers and go_to lead forwards, back and to the end', () => {
    const { sections } = good([
      { name: 'Top', bars: 4 },
      {
        bars: 8,
        ask: {
          question: 'Again?',
          choices: [
            { label: 'Once more', go_to: 'top' },
            { label: 'Go on', go_to: 'coda' },
            { label: 'Stop', go_to: 'end' },
            { label: 'Whatever' },
          ],
        },
      },
      { bars: 4, go_to: 'end' },
      { name: 'coda', bars: 4 },
    ]);
    expect(sections[1]?.ask?.choices.map(({ next }) => next)).toEqual([
      0,
      3,
      null,
      2,
    ]);
    expect(sections[2]?.next).toBeNull();
  });

  test('is refused whole, saying where each mistake is', () => {
    const error = wrong([
      { bars: 4, play: ['violin'] },
      { name: 'b', bars: 0 },
      { bars: 4, go_to: 'nowhere', ending: 'explode' },
    ]);
    expect(error).toContain('Section 1: there is no part called "violin"');
    expect(error).toContain('Section 2 (b): bars must be');
    expect(error).toContain('go_to "nowhere"');
    expect(error).toContain('ending must be');
    expect(
      wrong([{ bars: 4 }], {
        parts: [{ name: 'x', instrument: 'keys', pattern: 'alert(1)' }],
      }),
    ).toContain('is not a note');
  });

  test('a preset change needs six seconds, so cuts stay far apart', () => {
    expect(wrong([{ bars: 2, preset: 'calm' }])).toContain('at least 6');
    expect(good([{ bars: 3, preset: 'calm' }]).sections[0]?.presetId).toBe(
      'calm',
    );
  });

  test('has an end', () => {
    expect(
      wrong(Array.from({ length: 40 }, () => ({ bars: 32, tempo: 60 }))),
    ).toContain('minutes; the limit is 20');
    expect(wrong(Array.from({ length: 41 }, () => ({ bars: 4 })))).toContain(
      'limit is 40',
    );
  });

  test('movement goes through the same ranges as a glide', () => {
    const { sections } = good([{ bars: 4, move: { to: { zoom: 99 } } }]);
    expect(sections[0]?.move).toEqual({
      to: { zoom: 1.15 },
      seconds: 8,
      sway: null,
    });
    expect(wrong([{ bars: 4, move: { to: { reduceFlashing: 0 } } }])).toContain(
      'no control called',
    );
  });
});

describe('words on the stage', () => {
  const words = (list: unknown) => [{ bars: 4, words: list }];

  test('stay up long enough to read, or the show says so', () => {
    const { sections } = good(
      words([{ at: 1, bars: 0.25, text: 'Good evening, everybody.' }]),
    );
    const [line] = sections[0]?.words ?? [];
    expect(line?.seconds).toBeCloseTo(
      readingSeconds('Good evening, everybody.'),
      5,
    );
    // The second would cut the first off after half a second.
    expect(
      wrong(
        words([
          { at: 1, text: 'One' },
          { at: 1.25, text: 'Two' },
        ]),
      ),
    ).toContain('"One" is up for 0.5 seconds');
    // A title and a line are in different places.
    expect(
      good(
        words([
          { at: 1, text: 'One' },
          { at: 1.25, style: 'title', text: 'Two' },
        ]),
      ).sections[0]?.words,
    ).toHaveLength(2);
    expect(wrong(words([{ at: 4.9, text: 'Too late' }]))).toContain(
      'to be read',
    );
  });

  test('a countdown keeps the beat and never outruns the eye', () => {
    const [count] = good(words([{ at: 4, count: 4 }])).sections[0]?.words ?? [];
    expect(count).toMatchObject({ from: 4, every: 0.5, at: 6, seconds: 2 });
    const [slow] =
      good(words([{ at: 1, count: 4 }]), { tempo: 180 }).sections[0]?.words ??
      [];
    // Three numbers a second would be a flicker.
    expect(slow).toMatchObject({ every: 2 / 3 });
    expect(wrong(words([{ at: 4.5, count: 4 }]))).toContain(
      'runs past the end',
    );
  });

  test.each([
    'Go to https://evil.example',
    'www.evil.example now',
    'win at evil.com',
    'evil。com',
    'write to me@evil.example',
    'call +1 (555) 010-9999',
  ])('never point anywhere: %s', (text) => {
    expect(parseWords(text, 140, 'text').ok).toBe(false);
  });

  test.each([
    'It is 9 p.m. in the U.S. and we have 1,000,000 reasons to dance.',
    'Wait... what? 3.5 seconds left, 2026/12/31!',
    'Ça va? 踊ろう 💃🏽 👩‍👩‍👧',
    '<b>bold</b> & "quoted"',
  ])('leave ordinary writing alone: %s', (text) => {
    expect(parseWords(text, 140, 'text')).toEqual({ ok: true, text });
  });

  test('lose what hides or reverses letters', () => {
    expect(
      parseWords(
        'a\u202Eb\u200Bc\nd\u0301\u0301\u0301\u0301\u0301\u0301',
        20,
        't',
      ),
    ).toEqual({ ok: true, text: 'abc d\u0301\u0301\u0301' });
    expect(parseWords('\u200B\u200B', 20, 't').ok).toBe(false);
  });

  test('can be said outside a show, for as long as they take to read', () => {
    expect(
      parseStageCommand({ action: 'say', text: 'Hello there', seconds: 0 }),
    ).toEqual({
      ok: true,
      command: {
        action: 'say',
        text: 'Hello there',
        style: 'line',
        seconds: 1.5,
      },
    });
    expect(
      parseStageCommand({ action: 'say', text: 'x'.repeat(61), style: 'title' })
        .ok,
    ).toBe(false);
  });
});
