/** Argument coverage for the canonical design screenshot script. */
import { expect, test } from 'bun:test';
import { parseShotsArgs, SHOT_STATES } from '../../scripts/ui-shots.ts';

test('defaults to screenshots/ui-shots and a local server', () => {
  expect(parseShotsArgs([])).toEqual({
    outDir: './screenshots/ui-shots',
    baseUrl: null,
    only: null,
    theme: 'both',
  });
});

test('parses --out and --base-url forms and trims trailing slashes', () => {
  expect(
    parseShotsArgs([
      '--',
      '--out=./scratch/shots',
      '--base-url',
      'http://127.0.0.1:5173///',
    ]),
  ).toEqual({
    outDir: './scratch/shots',
    baseUrl: 'http://127.0.0.1:5173',
    only: null,
    theme: 'both',
  });
});

test('parses --only and --theme filters', () => {
  expect(
    parseShotsArgs(['--only=home,editor', '--theme', 'dark']),
  ).toMatchObject({
    only: ['home', 'editor'],
    theme: 'dark',
  });
  expect(() => parseShotsArgs(['--only=home,wat'])).toThrow('--only accepts');
  expect(() => parseShotsArgs(['--theme=sepia'])).toThrow('--theme must be');
});

test('rejects missing values and unknown flags', () => {
  expect(() => parseShotsArgs(['--out'])).toThrow('needs a value');
  expect(() => parseShotsArgs(['--wat'])).toThrow('Unknown argument');
});

test('names the canonical desktop states', () => {
  expect([...SHOT_STATES]).toEqual([
    'home',
    'live',
    'browse',
    'editor',
    'settings',
  ]);
});
