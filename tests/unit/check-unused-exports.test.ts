import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SCRIPT = join(
  import.meta.dir,
  '..',
  '..',
  'scripts',
  'check-unused-exports.ts',
);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, file: string, source: string) {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, source);
}

function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'stims-unused-exports-'));
  roots.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  for (const [file, source] of Object.entries(files)) {
    write(root, file, source);
  }
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: root });
  return root;
}

function runCheck(root: string, strict = true) {
  return spawnSync(
    process.execPath,
    [SCRIPT, ...(strict ? ['--strict'] : [])],
    { cwd: root, encoding: 'utf8' },
  );
}

describe('check-unused-exports', () => {
  test('flags a new export nothing references', () => {
    const root = makeRepo({ 'src/used.ts': 'export const kept = 1;\n' });
    write(
      root,
      'src/used.ts',
      'export const kept = 1;\nexport const dead = 2;\n',
    );
    const result = runCheck(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dead');
    expect(result.stderr).not.toContain('kept');
  });

  test('passes a new export another file references', () => {
    const root = makeRepo({ 'src/used.ts': 'export const kept = 1;\n' });
    write(
      root,
      'src/used.ts',
      'export const kept = 1;\nexport const live = 2;\n',
    );
    write(
      root,
      'tests/live.test.ts',
      "import { live } from '../src/used.ts';\nvoid live;\n",
    );
    const result = runCheck(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('All 1 new export(s) are referenced');
  });

  test('scans functions and packages for references instead of flagging by accident', () => {
    const root = makeRepo({
      'functions/api/base.ts': 'export const base = 1;\n',
      'packages/demo/src/base.ts': 'export const pkg = 1;\n',
    });
    write(
      root,
      'functions/api/base.ts',
      'export const base = 1;\nexport const handler = 2;\n',
    );
    write(
      root,
      'functions/api/use.ts',
      "import { handler } from './base.ts';\nvoid handler;\n",
    );
    write(
      root,
      'packages/demo/src/base.ts',
      'export const pkg = 1;\nexport const deadPkg = 2;\n',
    );
    const result = runCheck(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('deadPkg');
    expect(result.stderr).not.toContain('handler');
  });
});
