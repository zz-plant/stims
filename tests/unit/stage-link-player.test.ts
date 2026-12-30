import { describe, expect, test } from 'bun:test';
import type { ScorePart } from '../../src/js/core/stage-link/score.ts';
import type { ShowEnding } from '../../src/js/core/stage-link/show.ts';
import {
  type MusicSection,
  stillPlays,
  swung,
  transitionParts,
} from '../../src/js/frontend/stage-link/music-player.ts';

const pad: ScorePart = {
  instrument: 'pad',
  volume: 0.7,
  brightness: 0.5,
  reverb: 0.3,
  bars: 1,
  events: [{ start: 0, length: 4, notes: [57], weight: 1 }],
};
const section = (
  ending: ShowEnding,
  arrival: ShowEnding = 'none',
  extra: Partial<MusicSection> = {},
): MusicSection => ({
  tempo: 120,
  bars: 8,
  parts: [pad],
  filter: [1, 1],
  volume: [1, 1],
  ending,
  arrival,
  pump: 0,
  swing: 0,
  ...extra,
});
const instruments = (of: MusicSection) =>
  transitionParts(of).map(({ instrument }) => instrument);

describe('how one section leads into the next', () => {
  test('a rise ends in a breath, and what follows lands', () => {
    const lanes = transitionParts(section('rise'));
    const riser = lanes.find(({ instrument }) => instrument === 'riser');
    expect(riser?.events).toEqual([
      { start: 16, length: 15.5, notes: [], weight: 1 },
    ]);
    const roll = lanes.find(({ instrument }) => instrument === 'snare')?.events;
    const gaps = (roll ?? [])
      .slice(1)
      .map((hit, i) => hit.start - (roll?.[i]?.start ?? 0));
    // Faster as it nears, and gone before the last half beat.
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
    expect(roll?.at(-1)?.start).toBeLessThan(31.5);
    expect(instruments(section('none', 'rise'))).toEqual(['crash', 'boom']);
    expect(instruments(section('none', 'fill'))).toEqual(['crash']);
  });

  test('a rise is never longer than its section, and silence stays silent', () => {
    const [riser] = transitionParts(section('rise', 'none', { bars: 2 }));
    expect(riser?.events[0]).toMatchObject({ start: 0, length: 7.5 });
    expect(transitionParts(section('none', 'rise', { parts: [] }))).toEqual([]);
  });

  test('a fill has the drums to itself, inside its two beats', () => {
    for (const { events } of transitionParts(section('fill'))) {
      for (const { start } of events) {
        expect(start).toBeGreaterThanOrEqual(30);
        expect(start).toBeLessThan(32);
      }
    }
    expect(stillPlays('hat', 30, 32, 'fill')).toBe(false);
    expect(stillPlays('hat', 29.5, 32, 'fill')).toBe(true);
    expect(stillPlays('kick', 30, 32, 'fill')).toBe(true);
    expect(stillPlays('bass', 31.5, 32, 'fill')).toBe(true);
  });

  test('the kick drops out under a build, and a break stops everyone', () => {
    expect(stillPlays('kick', 28, 32, 'rise')).toBe(false);
    expect(stillPlays('bass', 28, 32, 'rise')).toBe(true);
    expect(stillPlays('bass', 31.5, 32, 'rise')).toBe(false);
    expect(stillPlays('bass', 31, 32, 'break')).toBe(false);
    expect(stillPlays('bass', 30.75, 32, 'break')).toBe(true);
    expect(stillPlays('bass', 31.75, 32, 'none')).toBe(true);
  });

  test('swing moves only every second sixteenth', () => {
    expect([0, 0.25, 0.5, 0.75].map((at) => swung(at, 0))).toEqual([
      0, 0.25, 0.5, 0.75,
    ]);
    expect(swung(0.25, 1)).toBeCloseTo(1 / 3, 10);
    expect(swung(0.5, 1)).toBe(0.5);
    expect(swung(1 / 3, 1)).toBeCloseTo(1 / 3, 10);
  });
});
