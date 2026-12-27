import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  readArg,
  readJsonl,
  repoRootFromScript,
} from '../../scripts/lib/cli.ts';
import { parseProgram } from '../../scripts/lib/eel-program.ts';
import { mulberry32 } from '../../scripts/lib/random.ts';
import { walkFiles } from '../../scripts/lib/walk.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('script CLI helpers', () => {
  test('readArg accepts space and equals forms and returns fallbacks', () => {
    const argv = ['--preset', 'alpha', '--port=8080', '--flag'];
    expect(readArg(argv, '--preset', 'none')).toBe('alpha');
    expect(readArg(argv, '--port', '1')).toBe('8080');
    expect(readArg(argv, '--missing', 'fallback')).toBe('fallback');
    expect(readArg(argv, '--missing')).toBeUndefined();
    expect(readArg(argv, '--flag', 'fallback')).toBe('fallback');
  });

  test('repoRootFromScript points at the repository root', () => {
    const expected = path.resolve(import.meta.dir, '..', '..');
    expect(repoRootFromScript()).toBe(expected);
  });

  test('readJsonl parses non-empty lines', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stims-jsonl-'));
    roots.push(root);
    const file = path.join(root, 'rows.jsonl');
    writeFileSync(file, '{"a":1}\n\n{"a":2}\n');
    expect(readJsonl<{ a: number }>(file)).toEqual([{ a: 1 }, { a: 2 }]);
  });
});

describe('walkFiles', () => {
  function makeTree() {
    const root = mkdtempSync(path.join(tmpdir(), 'stims-walk-'));
    roots.push(root);
    mkdirSync(path.join(root, 'src/nested'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    mkdirSync(path.join(root, '.hidden'), { recursive: true });
    writeFileSync(path.join(root, 'src/a.ts'), '');
    writeFileSync(path.join(root, 'src/nested/b.css'), '');
    writeFileSync(path.join(root, 'src/nested/c.milk'), '');
    writeFileSync(path.join(root, 'node_modules/skip.ts'), '');
    writeFileSync(path.join(root, '.hidden/skip.ts'), '');
    writeFileSync(path.join(root, 'src/.dot.ts'), '');
    return root;
  }

  test('filters extensions and skips requested directories and hidden entries', () => {
    const root = makeTree();
    const files = walkFiles(root, {
      extensions: ['.ts', '.css'],
      skipDirs: new Set(['node_modules']),
      skipHidden: true,
    })
      .map((file) => path.relative(root, file))
      .sort();
    expect(files).toEqual(['src/a.ts', 'src/nested/b.css']);
  });

  test('skipEntries removes matching names and ignoreErrors tolerates missing dirs', () => {
    const root = makeTree();
    const files = walkFiles(root, {
      skipEntries: (entry) => entry === 'nested',
      extensions: ['.ts'],
    }).map((file) => path.relative(root, file));
    expect(files).toContain('src/a.ts');
    expect(files).not.toContain('src/nested/b.css');
    expect(
      walkFiles(path.join(root, 'does-not-exist'), { ignoreErrors: true }),
    ).toEqual([]);
    expect(() => walkFiles(path.join(root, 'does-not-exist'))).toThrow();
  });
});

describe('shared EEL program parser', () => {
  test('parses valid lines and returns null on errors', () => {
    expect(parseProgram(['q1 = 1', 'q2 = q1 + 1'])?.statements).toHaveLength(2);
    expect(parseProgram(['q1 = '])).toBeNull();
  });
});

describe('shared deterministic RNG', () => {
  test('mulberry32 returns the same sequence for the same seed', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const sequence = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(sequence);
    expect(sequence.every((value) => value >= 0 && value < 1)).toBe(true);
  });
});
