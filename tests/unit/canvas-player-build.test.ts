import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCanvasPlayer } from '../../scripts/build-canvas-player.ts';

/** Kept under the budget channel.kanav.net gives the file, 1,500,000 bytes. */
const SIZE_LIMIT = 1_350_000;

describe('the built canvas player', () => {
  test('imports outside Vite, with no import.meta, inside its size limit', async () => {
    const code = await buildCanvasPlayer();
    expect(code).not.toMatch(/\bimport\s*\.\s*meta\b/);
    expect(Buffer.byteLength(code)).toBeLessThan(SIZE_LIMIT);

    const file = path.join(
      mkdtempSync(path.join(tmpdir(), 'canvas-player-')),
      'player.mjs',
    );
    writeFileSync(file, code);
    const player = await import(file);
    expect(Object.keys(player).sort()).toEqual([
      'createMilkdropCanvasPlayer',
      'isWebGL2Supported',
    ]);
  }, 30_000);
});
