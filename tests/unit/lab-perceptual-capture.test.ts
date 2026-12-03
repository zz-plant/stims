/**
 * The perceptual capture command's arguments (#1791). How a scene is
 * rendered and turned into a record is shared with the self-check page and
 * tested in perceptual-capture.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../../scripts/lab-perceptual-capture.ts';

describe('parseArgs', () => {
  test('defaults to the three reference scenes at 60 fps for 5 s', () => {
    const args = parseArgs([]);
    expect(args.ids).toEqual([
      'stims-liquid-light',
      'stims-harmonic-garden',
      'stims-living-geometry',
    ]);
    expect(args.captureFrames).toBe(300);
    expect(args.warmupFrames).toBe(90);
    expect(args.scale).toBe(4);
    expect(args.beatPulse).toBe(false);
    expect(args.out).toBe('perceptual-capture.json');
  });

  test('reads its flags', () => {
    const args = parseArgs([
      '--ids=a, b',
      '--fps=30',
      '--seconds=10',
      '--warmup=0',
      '--scale=1',
      '--beat-pulse',
      '--out=lab.json',
    ]);
    expect(args.ids).toEqual(['a', 'b']);
    expect(args.captureFrames).toBe(300);
    expect(args.warmupFrames).toBe(0);
    expect(args.scale).toBe(1);
    expect(args.beatPulse).toBe(true);
    expect(args.out).toBe('lab.json');
  });

  test('refuses values it cannot capture with', () => {
    expect(() => parseArgs(['--scale=2.5'])).toThrow();
    expect(() => parseArgs(['--scale=0'])).toThrow();
    expect(() => parseArgs(['--fps=0'])).toThrow();
    expect(() => parseArgs(['--warmup=-1'])).toThrow();
    expect(() => parseArgs(['--seconds=0.01'])).toThrow();
    expect(() => parseArgs(['--ids=,'])).toThrow();
  });
});
