/** Agents can queue presets for the Mac check, but only real ones, and few. */
import { expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addToQueue,
  MAX_QUEUED,
  queueFile,
  readQueue,
  writeQueue,
} from '../../scripts/daily-check-queue.ts';

const names = Array.from({ length: MAX_QUEUED + 1 }, (_, i) => `p${i}`);
const catalog = new Set(names);

test('adds presets, and replaces the reason when one is queued again', () => {
  const first = addToQueue([], ['p1', 'p2', 'p1'], ' dark ', catalog);
  expect(first).toEqual([
    { id: 'p1', why: 'dark' },
    { id: 'p2', why: 'dark' },
  ]);
  expect(addToQueue(first, ['p1'], 'blank', catalog)).toEqual([
    { id: 'p2', why: 'dark' },
    { id: 'p1', why: 'blank' },
  ]);
});

test('refuses unknown presets, a missing reason and a long queue', () => {
  expect(() => addToQueue([], ['nope'], 'dark', catalog)).toThrow('nope');
  expect(() => addToQueue([], ['p1'], ' ', catalog)).toThrow('--why');
  expect(() => addToQueue([], names, 'dark', catalog)).toThrow('holds 10');
});

test('a broken file is an empty queue, so it cannot stop the daily job', () => {
  const root = mkdtempSync(join(tmpdir(), 'stims-queue-'));
  try {
    expect(readQueue(root)).toEqual([]);
    mkdirSync(join(root, 'scripts'));
    for (const text of ['{', '{}', '[null, 3, {"id": 1}]']) {
      writeFileSync(queueFile(root), text);
      expect(readQueue(root)).toEqual([]);
    }
    writeQueue(root, [{ id: 'p1', why: 'dark' }]);
    expect(readQueue(root)).toEqual([{ id: 'p1', why: 'dark' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('everything queued in this repository is a preset in the catalog', () => {
  const { presets } = JSON.parse(
    readFileSync('public/milkdrop-presets/catalog.json', 'utf8'),
  ) as { presets: { id: string }[] };
  const ids = new Set(presets.map((preset) => preset.id));
  const queue = readQueue(process.cwd());
  expect(queue.filter((entry) => !ids.has(entry.id))).toEqual([]);
});
