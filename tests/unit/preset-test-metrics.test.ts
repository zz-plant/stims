import { describe, expect, test } from 'bun:test';
import {
  changedArea,
  GRID_COLS,
  GRID_ROWS,
  type GridFrame,
  judgePreset,
  lookOf,
} from '../../scripts/preset-test-metrics.ts';
import { renderSong, songFrames } from '../../scripts/preset-test-song.ts';

/** A frame of `paint(x, y)` greys. */
function frame(paint: (x: number, y: number) => number): GridFrame {
  const out = new Uint8Array(GRID_COLS * GRID_ROWS * 3);
  for (let y = 0; y < GRID_ROWS; y += 1) {
    for (let x = 0; x < GRID_COLS; x += 1) {
      out.fill(
        paint(x, y),
        (y * GRID_COLS + x) * 3,
        (y * GRID_COLS + x) * 3 + 3,
      );
    }
  }
  return out;
}

const stripes = (shift: number, level = 200) =>
  frame((x) => ((x + shift) % 16 < 8 ? level : 20));
const COUNT = 45;
const passes = (
  music: (i: number) => GridFrame,
  silence: (i: number) => GridFrame,
) =>
  judgePreset({
    music: Array.from({ length: COUNT }, (_, i) => music(i)),
    silence: Array.from({ length: COUNT }, (_, i) => silence(i)),
  });

describe('lookOf', () => {
  test('tells a picture from black and from one flat color', () => {
    expect(lookOf(stripes(0))).toBe('picture');
    expect(lookOf(frame(() => 0))).toBe('black');
    expect(lookOf(frame(() => 255))).toBe('flat');
  });

  test('a few bright cells on black are a picture', () => {
    expect(lookOf(frame((x, y) => (x < 4 && y < 10 ? 255 : 0)))).toBe(
      'picture',
    );
  });
});

describe('changedArea', () => {
  test('counts only visible steps', () => {
    const base = frame(() => 100);
    expect(
      changedArea(
        base,
        frame(() => 105),
      ),
    ).toBe(0);
    expect(
      changedArea(
        base,
        frame((x) => (x < GRID_COLS / 2 ? 140 : 100)),
      ),
    ).toBe(0.5);
  });
});

describe('judgePreset', () => {
  test('grades how much of the picture the music changes', () => {
    // Brighten the first `rows` rows when there is sound.
    const lit = (rows: number) => (i: number) =>
      frame((x, y) => ((x + i) % 16 < 8 ? (y < rows ? 255 : 150) : 20));
    const silent = lit(0);
    expect(passes(lit(GRID_ROWS), silent).music).toBe('clear');
    expect(passes(lit(5), silent).music).toBe('slight');
    expect(passes(lit(1), silent).music).toBe('none');
  });

  test('a picture that moves the same without sound does not', () => {
    const result = passes(stripes, stripes);
    expect(result.draws).toBe(true);
    expect(result.motion).toBeGreaterThan(0);
    expect(result.soundArea).toBe(0);
    expect(result.music).toBe('none');
  });

  test('no verdict on the music when there is no picture', () => {
    const black = () => frame(() => 0);
    const result = passes(black, black);
    expect(result).toMatchObject({
      draws: false,
      blank: 'black',
      music: null,
    });
  });
});

describe('the test song', () => {
  test('is the same every time and drops its drums one bar in four', () => {
    const song = renderSong(10);
    expect(renderSong(10)).toEqual(song);
    const peak = (from: number, to: number) =>
      song.slice(from * 44100, to * 44100).reduce((m, v) => Math.max(m, v), 0);
    expect(peak(0, 2.4)).toBeGreaterThan(2 * peak(7.3, 9.5));
  });

  test('reaches the player as hits over a quieter floor', async () => {
    const frames = await songFrames(90, 30);
    expect(frames).toHaveLength(90);
    const levels = frames
      .slice(15)
      .map((f) => f.frequencyData.reduce((sum, v) => sum + v, 0));
    expect(Math.max(...levels)).toBeGreaterThan(5 * Math.min(...levels));
  });
});
