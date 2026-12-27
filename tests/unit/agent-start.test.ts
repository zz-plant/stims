import { expect, test } from 'bun:test';
import { formatSession } from '../../scripts/agent-start.ts';

test('warns when the shared main checkout has uncommitted work', () => {
  const text = formatSession({
    cwd: '/repo',
    branch: 'feat/x',
    head: 'abc1234',
    isMainCheckout: true,
    dirty: [' M src/a.ts', '?? src/b.ts'],
    worktrees: 66,
    mergedWorktrees: 9,
    ahead: 2,
    changed: [],
    openPulls: null,
  }).join('\n');

  expect(text).toContain('main checkout — SHARED with other sessions');
  expect(text).toContain('dirty:  2 file(s)');
  expect(text).toContain('9 merged and pruneable');
  expect(text).toContain('worktree:new');
  expect(text).toContain('bun run ship');
  expect(text).toContain('⚠ This is the main checkout');
});

test('does not warn in a clean worktree', () => {
  const text = formatSession({
    cwd: '/worktrees/repo-fix',
    branch: 'fix/x',
    head: 'def5678',
    isMainCheckout: false,
    dirty: [],
    worktrees: 66,
    mergedWorktrees: 0,
    ahead: 0,
    changed: [],
    openPulls: { error: 'gh is not installed' },
  }).join('\n');

  expect(text).toContain('role:   worktree');
  expect(text).toContain('dirty:  none');
  expect(text).toContain('could not read them (gh is not installed)');
  expect(text).not.toContain('⚠');
  expect(text).not.toContain('worktree:prune');
  expect(text).not.toContain('bun run ship');
});

test('lists open pull requests and marks one that edits the same file', () => {
  const pull = {
    draft: false,
    url: 'https://github.com/o/r/pull/1',
    title: 'fix: one',
  };
  const text = formatSession({
    cwd: '/worktrees/repo-fix',
    branch: 'fix/x',
    head: 'def5678',
    isMainCheckout: false,
    dirty: [],
    worktrees: 1,
    mergedWorktrees: 0,
    ahead: 1,
    changed: ['src/a.ts', 'src/b.ts'],
    openPulls: {
      pulls: [
        { ...pull, number: 1, branch: 'fix/x', files: ['src/a.ts'] },
        {
          ...pull,
          number: 2,
          draft: true,
          title: 'feat: two',
          branch: 'feat/two',
          files: ['src/b.ts', '1', '2', '3', '4', '5'],
        },
        { ...pull, number: 3, branch: 'fix/z', files: ['src/z.ts'] },
      ],
    },
  }).join('\n');

  expect(text).toContain('#1 fix: one (this branch)');
  expect(text).toContain('#2 draft feat: two');
  expect(text).toContain('src/b.ts, 1, 2, 3 … and 2 more');
  expect(text).toContain('⚠ #2 also edits src/b.ts');
  expect(text).not.toContain('⚠ #1');
  expect(text).not.toContain('⚠ #3');
});
