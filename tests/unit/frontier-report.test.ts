import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  callNames,
  carriesPointState,
  classifyBlocker,
  measurePromotedParity,
} from '../../scripts/frontier-report.ts';

describe('frontier report', () => {
  test('classifies GPU lowering blockers in a stable order', () => {
    expect(classifyBlocker(new Set(['randint']), false)).toBe('random draw');
    expect(classifyBlocker(new Set(['gmegabuf']), false)).toBe('buffer read');
    expect(classifyBlocker(new Set(['exec2']), false)).toBe('exec2');
    expect(classifyBlocker(new Set(['randint']), true)).toBe(
      'carried point state',
    );
    expect(classifyBlocker(new Set(['sin']), false)).toBe('other');
  });

  test('a point program that reads a value left by the previous point carries state', () => {
    const block = {
      statements: [
        {
          target: 'flip',
          expression: {
            type: 'binary',
            operator: '+',
            left: { type: 'identifier', name: 'flip' },
            right: { type: 'literal', value: 1 },
          },
        },
        {
          target: 'x',
          expression: { type: 'identifier', name: 'flip' },
        },
      ],
    } as never;
    expect(callNames(block).size).toBe(0);
    expect(carriesPointState(block)).toBe(true);

    const independent = {
      statements: [
        {
          target: 'x',
          expression: { type: 'identifier', name: 'sample' },
        },
      ],
    } as never;
    expect(carriesPointState(independent)).toBe(false);
  });

  test('counts promoted parity statuses from measured-results.json', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stims-frontier-'));
    try {
      mkdirSync(path.join(root, 'src/data/milkdrop-parity'), {
        recursive: true,
      });
      writeFileSync(
        path.join(root, 'src/data/milkdrop-parity/measured-results.json'),
        JSON.stringify({
          presets: [
            { suiteStatus: 'fail' },
            { suiteStatus: 'fail' },
            { suiteStatus: 'pass' },
          ],
        }),
      );
      expect(measurePromotedParity(root)).toEqual({ fail: 2, pass: 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
