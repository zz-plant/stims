import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  type GlideMove,
  parseStageCommand,
  type StageShow,
} from '../../src/js/core/stage-link/protocol.ts';
import type { MusicSection } from '../../src/js/frontend/stage-link/music-player.ts';
import { ShowRunner } from '../../src/js/frontend/stage-link/show-runner.ts';
import {
  clearStageWords,
  getStageWords,
  pickChoice,
} from '../../src/js/frontend/stage-link/stage-words.ts';

const parts = [{ name: 'pad', instrument: 'pad', pattern: 'a2,e3' }];

/** 120 beats a minute, so a bar is two seconds. */
function plan(
  sections: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): StageShow {
  const result = parseStageCommand({
    action: 'show',
    show: { title: 'Test', tempo: 120, parts, sections, ...extra },
  });
  if (!result.ok) throw new Error(result.error);
  if (result.command.action !== 'show') throw new Error('not a show');
  return result.command.show;
}

let time: number;
/** What the wall clock reads when the audio clock reads `time`. */
let wallAhead: number;
let paused: boolean;
let owns: boolean;
let keeps: boolean;
let queued: Array<{ at: number; section: MusicSection }>;
let stops: number;
let presets: Array<[number, string]>;
let moves: GlideMove[];
let settled: number;
let step: (() => void) | null;
let runner: ShowRunner;

beforeEach(() => {
  time = 100;
  wallAhead = 0;
  paused = false;
  owns = true;
  keeps = false;
  queued = [];
  stops = 0;
  presets = [];
  moves = [];
  settled = 0;
  step = null;
  clearStageWords();
  runner = new ShowRunner({
    player: {
      now: () => time,
      nextStart: () => time,
      playSection: (section, at) => queued.push({ at, section }),
      stop: () => {
        stops += 1;
      },
    },
    ownsSound: () => owns,
    isPaused: () => paused,
    showPreset: async (id) => {
      if (keeps) return 'taken';
      presets.push([time, id]);
      return 'shown';
    },
    move: (move) => moves.push(move),
    settle: () => {
      settled += 1;
    },
    onChange: () => {},
    clock: () => time + wallAhead,
    every: (tick) => {
      step = tick;
      return () => {
        step = null;
      };
    },
  });
});

afterEach(() => clearStageWords());

/** Lets the show run on to `to` seconds after it began. */
async function runTo(to: number) {
  while (time < 100 + to - 1e-9) {
    time = Math.min(100 + to, time + 0.1);
    step?.();
    await Promise.resolve();
    await Promise.resolve();
  }
}
const middle = () => getStageWords().middle?.text ?? null;
const line = () => getStageWords().line?.text ?? null;

describe('a show on the stage', () => {
  test('hands each section to the audio clock early, end to end', async () => {
    runner.start(
      plan([
        { bars: 4, play: ['pad'], ending: 'rise' },
        { bars: 4 },
        { bars: 4 },
      ]),
      'now',
    );
    expect(queued.map(({ at }) => at)).toEqual([100]);
    await runTo(5.2);
    expect(queued.map(({ at }) => at)).toEqual([100, 108]);
    // The second knows it is what the first built up to.
    expect(queued[1]?.section.arrival).toBe('rise');
    await runTo(23);
    expect(queued.map(({ at }) => at)).toEqual([100, 108, 116]);
    expect(runner.report()?.state).toBe('playing');
    await runTo(28);
    expect(runner.report()).toMatchObject({ state: 'finished', section: 3 });
    expect(settled).toBe(1);
    expect(step).toBeNull();
  });

  test('words, pictures and movement keep the bar', async () => {
    runner.start(
      plan([
        {
          bars: 4,
          play: ['pad'],
          words: [
            { at: 2, bars: 1, style: 'title', text: 'Hello' },
            { at: 4, count: 4 },
          ],
        },
        { bars: 4, preset: 'calm', move: { to: { warp: 2 } } },
      ]),
      'now',
    );
    await runTo(1.8);
    expect(middle()).toBeNull();
    await runTo(2.2);
    expect(middle()).toBe('Hello');
    await runTo(4.3);
    expect(middle()).toBeNull();
    await runTo(6.2);
    expect(middle()).toBe('4');
    await runTo(7.8);
    expect(middle()).toBe('1');
    // Asked for a moment before the bar, so that it is there on it.
    await runTo(8.1);
    expect(middle()).toBeNull();
    expect(presets).toHaveLength(1);
    expect(presets[0]?.[0]).toBeGreaterThan(107);
    expect(presets[0]?.[0]).toBeLessThan(108);
    expect(moves).toEqual([{ to: { warp: 2 }, seconds: 8, sway: null }]);
  });

  test('an answer picks the way, and no answer means the first', async () => {
    const asking = plan([
      {
        bars: 5,
        play: ['pad'],
        ask: {
          question: 'Where to?',
          choices: [
            { label: 'Sea', go_to: 'sea' },
            { label: 'Sky', go_to: 'sky' },
          ],
        },
      },
      { name: 'sea', bars: 4, words: [{ at: 1, text: 'Sea' }], go_to: 'end' },
      { name: 'sky', bars: 4, words: [{ at: 1, text: 'Sky' }] },
    ]);
    runner.start(asking, 'now');
    await runTo(1);
    expect(getStageWords().ask?.choices).toEqual(['Sea', 'Sky']);
    pickChoice(0);
    pickChoice(1);
    await runTo(7.2);
    expect(getStageWords().ask).toMatchObject({ picked: 1, closed: true });
    // Too late: the notes are already with the audio clock.
    pickChoice(0);
    await runTo(10.2);
    expect(line()).toBe('Sky');
    expect(getStageWords().ask).toBeNull();
    expect(runner.report()?.picks).toEqual([{ section: 1, choice: 2 }]);

    runner.start(asking, 'now');
    time = 100;
    runner.start(asking, 'now');
    await runTo(10.2);
    expect(line()).toBe('Sea');
    expect(runner.report()?.picks).toEqual([{ section: 1, choice: 0 }]);
  });

  test('a loop does not go on for ever', async () => {
    runner.start(
      plan([{ name: 'a', bars: 32, tempo: 60, play: ['pad'], go_to: 'a' }]),
      'now',
    );
    for (let minute = 0; minute < 40 && step; minute += 1) {
      for (let i = 0; i < 60; i += 1) {
        time += 1;
        step?.();
      }
    }
    expect(runner.report()?.state).toBe('finished');
    expect(time - 100).toBeLessThan(31 * 60);
  });

  test('another show follows without a gap', async () => {
    runner.start(plan([{ bars: 4, play: ['pad'] }]), 'now');
    await runTo(6);
    // Already settled on the end by now.
    expect(
      runner.start(
        plan([{ bars: 4, play: ['pad'] }], { title: 'Two' }),
        'after',
      ),
    ).toBeNull();
    expect(runner.report()?.another).toBe(true);
    await runTo(8.3);
    expect(queued.map(({ at }) => at)).toEqual([100, 108]);
    expect(runner.title()).toBe('Two');
    expect(runner.report()?.another).toBe(false);
  });
});

describe('the people watching come first', () => {
  const three = () =>
    plan([
      { bars: 4, play: ['pad'], words: [{ at: 1, bars: 4, text: 'One' }] },
      { bars: 4, preset: 'calm', words: [{ at: 1, bars: 4, text: 'Two' }] },
      { bars: 4, preset: 'gentle' },
    ]);

  test('Pause stops everything at once, and going on starts the section over', async () => {
    runner.start(three(), 'now');
    await runTo(9);
    expect(line()).toBe('Two');
    paused = true;
    runner.tick();
    expect(stops).toBe(1);
    expect(line()).toBeNull();
    expect(runner.report()?.state).toBe('held');
    const before = queued.length;
    await runTo(60);
    expect(queued).toHaveLength(before);
    paused = false;
    await runTo(60.4);
    expect(queued.at(-1)?.at).toBeCloseTo(160.1, 5);
    expect(line()).toBe('Two');
    expect(runner.report()).toMatchObject({ state: 'playing', section: 2 });
  });

  test('a stopped show leaves nothing behind', async () => {
    runner.start(three(), 'now');
    await runTo(7);
    runner.stop();
    expect(line()).toBeNull();
    expect(step).toBeNull();
    expect(runner.report()?.state).toBe('stopped');
    runner.forget();
    expect(runner.report()).toBeNull();
    expect(runner.replay()).toBe(false);
  });

  test('a picture they choose stays, and the show goes on around it', async () => {
    runner.start(three(), 'now');
    await runTo(1);
    runner.pictureTaken();
    await runTo(17);
    expect(presets).toEqual([]);
    expect(queued).toHaveLength(3);
    expect(runner.report()?.handsOff).toEqual(['picture']);
  });

  test('so does one they have pressed "Keep" on', async () => {
    keeps = true;
    runner.start(three(), 'now');
    await runTo(17);
    expect(moves).toEqual([]);
    expect(runner.report()?.handsOff).toEqual(['picture']);
  });

  test('their own sound ends the music and not the words', async () => {
    runner.start(three(), 'now');
    await runTo(1);
    owns = false;
    await runTo(9);
    expect(stops).toBe(1);
    expect(queued).toHaveLength(1);
    expect(line()).toBe('Two');
    expect(runner.report()?.handsOff).toEqual(['music']);
  });

  test('a show without music never touches the sound', async () => {
    owns = false;
    runner.start(
      plan([{ bars: 4, words: [{ at: 1, text: 'Over your song' }] }], {
        parts: undefined,
      }),
      'now',
    );
    await runTo(1);
    expect(line()).toBe('Over your song');
    await runTo(12);
    expect(queued).toEqual([]);
    expect(stops).toBe(0);
    expect(runner.report()).toMatchObject({ state: 'finished', handsOff: [] });
  });

  test('a show without music starts at its own beginning after one with music', async () => {
    // The page has been open five minutes longer than the sound has.
    wallAhead = 300;
    runner.start(plan([{ bars: 4, play: ['pad'] }]), 'now');
    await runTo(12);
    expect(runner.report()?.state).toBe('finished');

    runner.start(
      plan(
        [
          { bars: 4, words: [{ at: 1, bars: 2, text: 'One' }] },
          { bars: 4, words: [{ at: 1, bars: 2, text: 'Two' }] },
        ],
        { parts: undefined },
      ),
      'now',
    );
    await runTo(13);
    expect(line()).toBe('One');
    expect(runner.report()).toMatchObject({ state: 'playing', section: 1 });
    await runTo(21.5);
    expect(line()).toBe('Two');
  });
});
