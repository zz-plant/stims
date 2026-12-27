/** Coverage for the pure planning and check-summary helpers in scripts/ship.ts. */
import { describe, expect, test } from 'bun:test';
import {
  parseShipArgs,
  type RollupItem,
  squashSubject,
  summarizeChecks,
} from '../../scripts/ship.ts';

describe('ship arguments', () => {
  test('parses required and optional flags', () => {
    expect(
      parseShipArgs([
        '--',
        '--title',
        'fix(ui): keep the menu open',
        '--body-file',
        '/tmp/body.md',
        '--no-merge',
        '--dry-run',
        '--timeout-minutes=5',
        '--site-url',
        'https://example.test/',
      ]),
    ).toEqual({
      title: 'fix(ui): keep the menu open',
      bodyFile: '/tmp/body.md',
      base: 'main',
      remote: 'origin',
      siteUrl: 'https://example.test',
      noMerge: true,
      dryRun: true,
      timeoutMinutes: 5,
      deployTimeoutMinutes: 10,
    });
  });

  test('rejects missing values and unknown flags', () => {
    expect(() => parseShipArgs([])).toThrow('--title is required');
    expect(() => parseShipArgs(['--title', 'x'])).toThrow(
      '--body-file is required',
    );
    expect(() =>
      parseShipArgs(['--title', 'x', '--body-file', 'b', '--wat']),
    ).toThrow('Unknown argument');
    expect(() =>
      parseShipArgs([
        '--title',
        'x',
        '--body-file',
        'b',
        '--timeout-minutes',
        '0',
      ]),
    ).toThrow('positive number');
  });
});

describe('ship check summary', () => {
  const run = (
    name: string,
    status: string,
    conclusion: string | null = null,
  ): RollupItem => ({
    __typename: 'CheckRun',
    name,
    status,
    conclusion,
  });

  test('passes only when every check is complete and CI Status is green', () => {
    expect(
      summarizeChecks([
        run('CI Status', 'COMPLETED', 'SUCCESS'),
        run('Workers Builds: stims', 'COMPLETED', 'SUCCESS'),
        run('Visual evidence (manual)', 'COMPLETED', 'SKIPPED'),
      ]).state,
    ).toBe('passed');
  });

  test('reports pending checks as running and truncates long lists', () => {
    const summary = summarizeChecks([
      run('CI Status', 'COMPLETED', 'SUCCESS'),
      run('Gate test suite', 'IN_PROGRESS'),
      run('Parity corpus', 'IN_PROGRESS'),
      run('Browser A', 'IN_PROGRESS'),
      run('Browser B', 'IN_PROGRESS'),
      run('Browser C', 'IN_PROGRESS'),
      run('Browser D', 'IN_PROGRESS'),
    ]);
    expect(summary.state).toBe('running');
    expect(summary.detail).toContain('Gate test suite');
    expect(summary.detail).toContain('+2 more');
  });

  test('does not pass before CI Status exists', () => {
    expect(
      summarizeChecks([run('Validate PR title', 'COMPLETED', 'SUCCESS')]),
    ).toEqual({ state: 'running', detail: 'waiting for CI Status' });
  });

  test('fails on a failed or cancelled check', () => {
    const failed = summarizeChecks([
      run('CI Status', 'COMPLETED', 'SUCCESS'),
      run('Parity corpus', 'COMPLETED', 'FAILURE'),
    ]);
    expect(failed).toEqual({ state: 'failed', detail: 'Parity corpus' });
    expect(
      summarizeChecks([run('CI Status', 'COMPLETED', 'CANCELLED')]).state,
    ).toBe('failed');
  });
});

test('squash subject adds the PR number once', () => {
  expect(squashSubject('fix(ui): keep the menu open', 12)).toBe(
    'fix(ui): keep the menu open (#12)',
  );
  expect(squashSubject('fix(ui): keep the menu open (#12)', 12)).toBe(
    'fix(ui): keep the menu open (#12)',
  );
});
