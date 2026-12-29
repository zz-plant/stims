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
  'check-guard-registry.ts',
);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'stims-guard-registry-'));
  roots.push(root);
  return root;
}

function write(root: string, file: string, source: string) {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, source);
}

function runGuard(root: string) {
  return spawnSync(process.execPath, [SCRIPT], {
    cwd: root,
    encoding: 'utf8',
  });
}

function initRepo(root: string) {
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
}

describe('check-guard-registry', () => {
  test('fails visibly when git cannot report changed files', () => {
    const root = makeDir();
    const result = runGuard(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Failed to query git for changed files');
  });

  test('fails a staged file with a banned pattern', () => {
    const root = makeDir();
    initRepo(root);
    write(root, 'src/js/bad.ts', "console.log('nope');\n");
    execFileSync('git', ['add', 'src/js/bad.ts'], { cwd: root });
    const result = runGuard(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('console.log');
  });

  test('passes a clean repository with no changed files', () => {
    const root = makeDir();
    initRepo(root);
    write(root, 'src/js/clean.ts', 'export const clean = 1;\n');
    execFileSync('git', ['add', 'src/js/clean.ts'], { cwd: root });
    execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: root });
    const result = runGuard(root);
    expect(result.status).toBe(0);
  });
});
