/** `pr:open` refuses a duplicate or a pull request CI would reject. */
import { describe, expect, test } from 'bun:test';
import {
  listOpenPullRequests,
  repoFromRemote,
} from '../../scripts/github-prs.ts';
import { type OpenRequest, reasonsNotToOpen } from '../../scripts/pr-open.ts';

const good: OpenRequest = {
  branch: 'fix/focus',
  title: 'fix(editor): keep focus in the search box',
  body: '## Summary\n\nKeeps focus.\n\n## Testing\n\n- `bun run check`: passed',
  commits: 1,
  dirty: [],
  pulls: [],
};
const pull = {
  number: 7,
  title: 'fix: other',
  draft: true,
  branch: 'fix/other',
  url: 'https://github.com/o/r/pull/7',
  files: [],
};

describe('reasonsNotToOpen', () => {
  test('lets a finished branch through', () => {
    expect(reasonsNotToOpen({ ...good, pulls: [pull] })).toEqual([]);
  });

  test.each<[string, Partial<OpenRequest>, string]>([
    ['a second one', { pulls: [{ ...pull, branch: good.branch }] }, '#7'],
    ['uncommitted work', { dirty: ['src/a.ts'] }, 'src/a.ts'],
    ['no commits', { commits: 0 }, 'No commits'],
    ['main', { branch: 'main' }, 'worktree:new'],
    ['a title without a type', { title: 'Keep focus' }, 'Title:'],
    ['a TODO left in', { body: `${good.body}\n- TODO: more` }, 'TODO'],
  ])('refuses %s', (_name, change, expected) => {
    const reasons = reasonsNotToOpen({ ...good, ...change });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(expected);
  });
});

test('a pull request whose files cannot be read is still listed', () => {
  const open = listOpenPullRequests('o/r', ([path]) =>
    path?.includes('/files')
      ? { ok: false, error: 'HTTP 502' }
      : {
          ok: true,
          data: [
            {
              number: 7,
              title: 'fix: other',
              draft: true,
              html_url: pull.url,
              head: { ref: 'fix/other' },
            },
          ],
        },
  );
  expect(open).toEqual({ pulls: [pull] });
});

test.each([
  ['https://github.com/zz-plant/stims.git', 'zz-plant/stims'],
  ['https://github.com/zz-plant/stims', 'zz-plant/stims'],
  ['git@github.com:zz-plant/stims.git', 'zz-plant/stims'],
])('reads the repository from %s', (url, repo) => {
  expect(repoFromRemote(url)).toBe(repo);
});
