/**
 * Coverage for scripts/auto-merge.ts: which pull requests may merge by
 * themselves, and that nothing else does.
 *
 * The rules are tested directly. The merge is tested by running the script
 * against a stand-in for GitHub's API, so nothing here can reach a real
 * repository.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ChangedFile,
  type CheckRun,
  type Commit,
  checksState,
  judge,
  type PullRequest,
} from '../../scripts/auto-merge';

const OWNER = 'zz-plant';

const file = (filename: string, changes = 10, status = 'modified') =>
  ({ filename, changes, status }) satisfies ChangedFile;

const SMALL_FIX = [
  file('src/js/frontend/StageControls.tsx'),
  file('tests/unit/stage-controls.test.tsx'),
];

function pull(changes: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 7,
    state: 'open',
    draft: false,
    title: 'fix(ui): keep the menu open',
    user: { login: OWNER },
    labels: [],
    changed_files: 2,
    head: { sha: 'head-sha', ref: 'fix/menu', repo: { id: 1 } },
    base: { ref: 'main', repo: { id: 1, default_branch: 'main' } },
    ...changes,
  };
}

const judged = (files: ChangedFile[], changes: Partial<PullRequest> = {}) =>
  judge(pull({ changed_files: files.length, ...changes }), files, [], OWNER);

describe('small fixes', () => {
  test('lets a small, tested fix through', () => {
    expect(judged(SMALL_FIX)).toEqual({ merge: true, why: 'small fix' });
  });

  test.each<[string, Partial<PullRequest>, string]>([
    ['a fork', { head: { sha: 's', ref: 'r', repo: { id: 2 } } }, 'fork'],
    ['a deleted fork', { head: { sha: 's', ref: 'r', repo: null } }, 'fork'],
    ['another account', { user: { login: 'someone' } }, 'someone opened it'],
    ['the hold label', { labels: [{ name: 'hold' }] }, 'labelled hold'],
    ['a draft', { draft: true }, 'draft'],
    ['a feature', { title: 'feat(ui): add a menu' }, 'title'],
    ['a breaking fix', { title: 'fix(ui)!: drop the menu' }, 'title'],
    ['flash safety', { title: 'fix(stage): calm the flash key' }, 'flash'],
    ['a phone fix', { title: 'fix(dock): fit phones' }, 'phones'],
    ['a list cut short', { changed_files: 900 }, 'too large'],
  ])('holds back %s', (_, changes, why) => {
    const verdict = judged(SMALL_FIX, changes);
    expect(verdict.merge).toBe(false);
    expect(verdict.why).toContain(why);
  });

  test.each([
    '.github/workflows/ci.yml',
    'scripts/auto-merge.ts',
    'package.json',
    'bun.lock',
    'wrangler.site.jsonc',
    'AGENTS.md',
    'functions/api/feed.ts',
    'packages/milkdrop-toolchain/src/vm.ts',
    'public/_headers',
    'public/service-worker.js',
    'public/milkdrop-presets/catalog.json',
    'src/data/milkdrop-parity/measured-results.json',
    'src/js/core/services/flash-sampler.ts',
    'src/js/milkdrop/renderer-adapter.ts',
    'src/js/core/webgpu-renderer.ts',
    'a-new-directory/file.ts',
  ])('holds back a change to %s', (path) => {
    expect(judged([...SMALL_FIX, file(path, 1)]).merge).toBe(false);
  });

  test('sees a file moved out of a held path', () => {
    const moved = {
      ...file('src/js/frontend/feed.ts', 0, 'renamed'),
      previous_filename: 'functions/api/feed.ts',
    };
    expect(judged([...SMALL_FIX, moved]).merge).toBe(false);
  });

  test('counts app code, not tests, against the size limit', () => {
    const [code, spec] = SMALL_FIX as [ChangedFile, ChangedFile];
    expect(judged([{ ...code, changes: 151 }, spec]).merge).toBe(false);
    expect(judged([code, { ...spec, changes: 900 }]).merge).toBe(true);
  });

  test('wants a test with app code, and no test deleted', () => {
    expect(judged([file('src/js/frontend/a.ts')]).merge).toBe(false);
    expect(judged([file('src/css/chrome.css')]).merge).toBe(true);
    const deleted = file('tests/unit/old.test.ts', 5, 'removed');
    expect(judged([...SMALL_FIX, deleted]).merge).toBe(false);
  });
});

describe('docs-only changes', () => {
  const DOCS = [file('docs/RUNTIME_PERFORMANCE.md', 20), file('README.md', 4)];
  const docs = (
    files: ChangedFile[] = DOCS,
    changes: Partial<PullRequest> = {},
  ) =>
    judged(files, {
      title: 'docs(perf): record the latest measurements',
      ...changes,
    });

  test('lets a docs-only PR through', () => {
    expect(docs()).toEqual({ merge: true, why: 'docs-only' });
  });

  test('allows docs assets and renamed Markdown files', () => {
    const moved = {
      ...file('docs/guides/new-name.md', 0, 'renamed'),
      previous_filename: 'docs/guides/old-name.md',
    };
    expect(docs([...DOCS, file('docs/assets/clip.png', 0), moved]).merge).toBe(
      true,
    );
  });

  test.each<[string, ChangedFile[], Partial<PullRequest>, string]>([
    [
      'code beside the docs',
      [...DOCS, file('src/js/frontend/App.tsx', 2)],
      {},
      'src/js/frontend/App.tsx',
    ],
    [
      'a script change',
      [...DOCS, file('scripts/ship.ts', 10)],
      {},
      'scripts/ship.ts',
    ],
    [
      'a config change',
      [...DOCS, file('.github/workflows/ci.yml', 1)],
      {},
      '.github/workflows/ci.yml',
    ],
    [
      'a test change',
      [...DOCS, file('tests/unit/auto-merge.test.ts', 1)],
      {},
      'tests/unit/auto-merge.test.ts',
    ],
    [
      'a file moved out of docs',
      [
        ...DOCS,
        {
          ...file('src/js/frontend/guide.ts', 0, 'renamed'),
          previous_filename: 'docs/guide.md',
        },
      ],
      {},
      'src/js/frontend/guide.ts',
    ],
    [
      'a non-docs title',
      DOCS,
      { title: 'feat(docs): rewrite the guide' },
      'title',
    ],
    ['the hold label', DOCS, { labels: [{ name: 'hold' }] }, 'hold'],
    ['a draft', DOCS, { draft: true }, 'draft'],
    [
      'another account',
      DOCS,
      { user: { login: 'someone' } },
      'someone opened it',
    ],
  ])('holds back %s', (_, files, changes, why) => {
    const verdict = docs(files, changes);
    expect(verdict.merge).toBe(false);
    expect(verdict.why).toContain(why);
  });
});

const entry = (name: string, size?: string) =>
  `- dependency-name: "${name}"\n  dependency-version: 1.2.3\n` +
  '  dependency-type: direct:development\n' +
  (size ? `  update-type: version-update:semver-${size}\n` : '');

function bump(entries: string[], login = 'dependabot[bot]'): Commit {
  return {
    sha: 'head-sha',
    author: { login },
    commit: {
      message: `chore(deps): bump\n\n- [Release notes](https://example.com)\n\n---\nupdated-dependencies:\n${entries.join('')}...`,
      verification: { verified: true },
    },
  };
}

const LIBRARY_FILES = [file('bun.lock', 400), file('package.json')];

describe('library updates', () => {
  const updates = (commits: Commit[], files = LIBRARY_FILES) =>
    judge(
      pull({
        user: { login: 'dependabot[bot]' },
        title: 'chore(deps): bump the minor-and-patch group',
        changed_files: files.length,
      }),
      files,
      commits,
      OWNER,
    );

  test('lets minor and patch updates through', () => {
    const commit = bump([entry('vite', 'patch'), entry('knip', 'minor')]);
    const files = [file('bun.lock'), file('packages/flash-guard/package.json')];
    expect(updates([commit], files)).toEqual({
      merge: true,
      why: 'library update',
    });
  });

  test('holds back a commit GitHub cannot verify as Dependabot’s', () => {
    const commit = bump([entry('vite', 'patch')]);
    commit.commit.verification = { verified: false };
    expect(updates([commit]).merge).toBe(false);
  });

  test.each<[string, Commit[], ChangedFile[]]>([
    [
      'one major among minors',
      [bump([entry('a', 'minor'), entry('b', 'major')])],
      LIBRARY_FILES,
    ],
    [
      'an update of unstated size',
      [bump([entry('a', 'minor'), entry('b')])],
      LIBRARY_FILES,
    ],
    ['three.js', [bump([entry('three', 'minor')])], LIBRARY_FILES],
    ['a commit listing nothing', [bump([])], LIBRARY_FILES],
    [
      'someone else’s commit on the branch',
      [bump([entry('a', 'patch')]), bump([entry('a', 'patch')], OWNER)],
      LIBRARY_FILES,
    ],
    [
      'GitHub Actions',
      [bump([entry('actions/checkout', 'minor')])],
      [file('.github/workflows/ci.yml')],
    ],
    [
      'code beside the update',
      [bump([entry('a', 'patch')])],
      [file('bun.lock'), file('src/js/app.ts')],
    ],
  ])('holds back %s', (_, commits, files) => {
    expect(updates(commits, files).merge).toBe(false);
  });
});

const check = (
  name: string,
  conclusion: string | null,
  id = 1,
  app = 15368,
): CheckRun => ({
  id,
  name,
  conclusion,
  status: conclusion ? 'completed' : 'in_progress',
  app: { id: app },
});

describe('checks', () => {
  test.each<[string, CheckRun[], 'passed' | 'running' | 'failed']>([
    [
      'passed',
      [check('CI Status', 'success'), check('Skipped', 'skipped')],
      'passed',
    ],
    ['CI not started', [check('Validate PR title', 'success')], 'running'],
    ['CI running', [check('CI Status', null)], 'running'],
    [
      'another check running',
      [
        check('CI Status', 'success'),
        check('Workers Builds: stims', null, 2, 85455),
      ],
      'running',
    ],
    [
      'a failure beside a green CI',
      [check('CI Status', 'success'), check('Validate PR title', 'failure')],
      'failed',
    ],
    [
      'a cancelled test job',
      [check('CI Status', 'success'), check('Gate test suite', 'cancelled')],
      'failed',
    ],
    [
      'a failure since re-run green',
      [
        check('CI Status', 'success'),
        check('Validate PR title', 'failure', 1),
        check('Validate PR title', 'success', 2),
      ],
      'passed',
    ],
    [
      'a failure whose check was skipped later',
      [
        check('CI Status', 'success'),
        check('Validate PR title', 'failure', 1),
        check('Validate PR title', 'skipped', 2),
      ],
      'failed',
    ],
    [
      'a look-alike CI Status from another app',
      [check('CI Status', 'success', 1, 999)],
      'running',
    ],
  ])('%s', (_, runs, state) => {
    expect(checksState(runs).state).toBe(state);
  });
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

type GitHub = {
  pr?: Partial<PullRequest>;
  /** The check runs on each successive look; the last one repeats. */
  checks?: CheckRun[][];
  openThreads?: number;
  /** The label is added after this many looks at the pull request. */
  heldAfter?: number;
  refuse?: boolean;
  event?: unknown;
};

async function runScript(github: GitHub) {
  const checks = github.checks ?? [[check('CI Status', 'success')]];
  let looks = 0;
  let checkLooks = 0;
  const merges: unknown[] = [];
  const statuses: string[] = [];
  const pr = pull(github.pr);
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === '/graphql') {
        const nodes = Array(github.openThreads ?? 0).fill({
          isResolved: false,
        });
        return Response.json({
          data: { repository: { pullRequest: { reviewThreads: { nodes } } } },
        });
      }
      const path = pathname.replace('/repos/zz-plant/stims', '');
      if (path === '/labels/hold') return Response.json({});
      if (path === '/pulls') return Response.json([pr]);
      if (path === '/pulls/7/files') return Response.json(SMALL_FIX);
      if (path === '/pulls/7/commits') return Response.json([]);
      if (path === '/pulls/7/merge') {
        merges.push(await req.json());
        return github.refuse
          ? Response.json({ message: 'conflict' }, { status: 409 })
          : Response.json({ merged: true });
      }
      if (path === '/pulls/7') {
        looks += 1;
        const isHeld =
          github.heldAfter !== undefined && looks > github.heldAfter;
        return Response.json({
          ...pr,
          labels: isHeld ? [{ name: 'hold' }] : [],
        });
      }
      if (path === `/statuses/${pr.head.sha}`) {
        statuses.push(
          ((await req.json()) as { description: string }).description,
        );
        return Response.json({});
      }
      if (path === `/commits/${pr.head.sha}/check-runs`) {
        const now = checks[Math.min(checkLooks, checks.length - 1)];
        checkLooks += 1;
        return Response.json({ check_runs: now });
      }
      return new Response(`unexpected ${pathname}`, { status: 500 });
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'stims-auto-merge-'));
  cleanups.push(() => {
    void server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  const eventPath = join(dir, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify(
      github.event ?? {
        workflow_run: { head_branch: 'fix/menu', head_sha: 'head-sha' },
      },
    ),
  );
  const child = Bun.spawn([process.execPath, 'scripts/auto-merge.ts'], {
    env: {
      ...process.env,
      GITHUB_API_URL: `http://localhost:${server.port}`,
      GITHUB_REPOSITORY: 'zz-plant/stims',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test',
      AUTO_MERGE_POLL_MS: '5',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stderr, code] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe('');
  expect(code).toBe(0);
  return { merges, status: statuses.at(-1) };
}

describe('merging', () => {
  test('squashes exactly the commit whose checks passed', async () => {
    const { merges } = await runScript({});
    expect(merges).toEqual([{ sha: 'head-sha', merge_method: 'squash' }]);
  });

  test('waits for a check outside CI, then merges', async () => {
    const preview = (conclusion: string | null) =>
      check('Workers Builds: stims', conclusion, 2, 85455);
    const ci = check('CI Status', 'success');
    const { merges } = await runScript({
      checks: [
        [ci, preview(null)],
        [ci, preview(null)],
        [ci, preview('success')],
      ],
    });
    expect(merges).toHaveLength(1);
  });

  test('never merges a failed check', async () => {
    const { merges, status } = await runScript({
      checks: [[check('CI Status', 'failure')]],
    });
    expect(merges).toEqual([]);
    expect(status).toBe('Waits: "CI Status" did not pass');
  });

  test('says what will happen before CI is done', async () => {
    const { merges, status } = await runScript({
      checks: [[]],
    });
    expect(merges).toEqual([]);
    expect(status).toStartWith('Merges itself when checks pass');
  });

  test('stops when hold is added while it waits', async () => {
    const { merges, status } = await runScript({
      heldAfter: 1,
      checks: [
        [check('CI Status', 'success'), check('Preview', null, 2, 85455)],
        [check('CI Status', 'success')],
      ],
    });
    expect(merges).toEqual([]);
    expect(status).toBe('Waits for you: it is labelled hold');
  });

  test('waits on an unresolved review comment', async () => {
    const { merges } = await runScript({ openThreads: 1 });
    expect(merges).toEqual([]);
  });

  test('ignores a CI run of a commit since replaced', async () => {
    const { merges } = await runScript({
      event: { workflow_run: { head_branch: 'fix/menu', head_sha: 'older' } },
    });
    expect(merges).toEqual([]);
  });

  test('reports a merge GitHub refuses', async () => {
    const { status } = await runScript({ refuse: true });
    expect(status).toBe('Waits for you: GitHub refused the merge');
  });
});
