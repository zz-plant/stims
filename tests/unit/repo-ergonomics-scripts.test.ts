import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from '../../scripts/run-tests.ts';

function runScript(script: string, ...args: string[]): number {
  const result = spawnSync('bun', ['run', script, ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status === null) {
    throw new Error(
      `${script} terminated by signal ${result.signal ?? 'unknown'}`,
    );
  }
  return result.status;
}

/**
 * Smoke test for the unbounded-cache guard. The full logic is diff-scoped and
 * exercised against the live tree; here we verify the script runs clean on the
 * current repo in advisory and strict mode. The strict case reads the live git
 * diff, so this suite checks for false positives, not planted-container hits.
 */
describe('check-cache-bounds', () => {
  // Each case spawns a fresh `bun` subprocess for a script that takes well
  // under a second alone, but the gate runs ~450 test files in parallel and
  // saturated process startup has pushed these past bun's 5 s default
  // (they are repeat offenders in `bun run test:budget`). The subprocess,
  // not the script under test, is the slow part, so these carry a generous
  // explicit timeout instead of leaning on the default.
  test('advisory mode exits 0 on the current repo', () => {
    expect(runScript('scripts/check-cache-bounds.ts')).toBe(0);
  }, 15000);

  test('strict mode exits 0 when the diff is clean of new containers', () => {
    // Runs against the live diff; a clean signal means no unbounded growth
    // container was added since the last commit.
    expect(runScript('scripts/check-cache-bounds.ts', '--strict')).toBe(0);
  }, 15000);
});

describe('check-commit-msg', () => {
  // The rules themselves are covered in packages/agent-ergonomics/tests/
  // commit-msg.test.ts. This runs the hook's real entry point, so it covers the
  // wiring: scripts/check-commit-msg.ts loading this repo's config, whose hint
  // for a vague subject differs from the package default.
  async function checkCommitMsg(subject: string) {
    const file = path.join(
      tmpdir(),
      `commit-msg-${Math.random().toString(36).slice(2)}.txt`,
    );
    await fs.writeFile(file, subject);
    const proc = Bun.spawn({
      cmd: ['bun', 'run', 'scripts/check-commit-msg.ts', file],
      cwd: process.cwd(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    await proc.exited;
    return {
      code: proc.exitCode ?? 0,
      stderr: await new Response(proc.stderr).text(),
    };
  }

  test('the commit-msg hook applies this repo config', async () => {
    const vague = await checkCommitMsg('fixes');
    expect(vague.code).toBe(1);
    expect(vague.stderr).toContain('preceded repeated fix flurries');
    expect((await checkCommitMsg('update audio handler')).code).toBe(1);
    expect(
      (await checkCommitMsg('fix(audio): close context on unmount')).code,
    ).toBe(0);
  });
});

describe('check-duplicate-css', () => {
  test('passes on the current repo', () => {
    expect(runScript('scripts/check-duplicate-css.ts')).toBe(0);
  });
});

describe('check-test-density', () => {
  test('passes in --check mode on the current repo', () => {
    expect(runScript('scripts/check-test-density.ts', '--check')).toBe(0);
  }, 15000);
});

describe('scripts/run-tests.ts argument parsing', () => {
  test('a bare run is the fast profile, not every category', () => {
    // `bun run test` with no flags: the docs and `bun run help` promise
    // unit + compat. Falling through to `all` ran corpus and browser e2e.
    expect(parseArgs([]).profile).toBe('fast');
  });

  test('--changed and --watch keep the fast default', () => {
    expect(parseArgs(['--changed']).profile).toBe('fast');
    expect(parseArgs(['--watch']).profile).toBe('fast');
  });

  test('an explicit profile wins', () => {
    expect(parseArgs(['--profile', 'all']).profile).toBe('all');
    expect(parseArgs(['--changed', '--profile', 'gate']).profile).toBe('gate');
  });

  test('flag values are not mistaken for test files', () => {
    const parsed = parseArgs([
      '--',
      '--no-bail',
      '--timeout',
      '2500',
      '--junit-dir',
      'reports',
      'tests/unit/example.test.ts',
    ]);
    expect(parsed.explicitFiles).toEqual(['tests/unit/example.test.ts']);
    expect(parsed.profile).toBe('fast');
  });
});
