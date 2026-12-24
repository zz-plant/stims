/** A green run must name the changed files it says nothing about. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from '../../scripts/run-tests.ts';
import {
  describeUntested,
  findUntestedChanges,
} from '../../scripts/untested-changes.ts';

const root = mkdtempSync(join(tmpdir(), 'stims-untested-'));
const files: Record<string, string> = {
  'src/direct.ts': "import './indirect.ts';\nexport const direct = 1;",
  'src/indirect.ts': 'export const indirect = 1;',
  'src/lazy.ts': 'export const lazy = 1;',
  'src/alone.ts': 'export const alone = 1;',
  'scripts/spawned.ts': 'console.log(1);',
  'docs/page.md': '# Page',
  'tests/unit/a.test.ts': `
    import { direct } from '../../src/direct.ts';
    const lazy = () => import('../../src/lazy.ts?fresh');
    Bun.spawnSync(['bun', 'run', 'scripts/spawned.ts']);
    console.log(direct, lazy);
  `,
};

beforeAll(() => {
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('findUntestedChanges', () => {
  test('reports only the source no test reaches', async () => {
    expect(
      await findUntestedChanges(
        [...Object.keys(files), 'src/deleted.ts'],
        root,
      ),
    ).toEqual(['src/alone.ts']);
  });

  test('says nothing when every change is reached', async () => {
    const untested = await findUntestedChanges(['src/indirect.ts'], root);
    expect(describeUntested(untested)).toBeNull();
  });
});

test('--base compares against a ref and implies --changed', () => {
  expect(parseArgs(['--base', 'origin/main'])).toMatchObject({
    changed: true,
    base: 'origin/main',
    explicitFiles: [],
  });
});
