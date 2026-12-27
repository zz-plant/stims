/**
 * One screen at the start of a session: where this checkout is, whether it is
 * safe to edit, and what to run next.
 *
 * The main checkout is shared by several sessions, and dozens of worktrees
 * make "where am I" a multi-command question. This prints the branch, HEAD,
 * dirty files, whether this is the main checkout, how many merged worktrees
 * are waiting to be pruned, and the open pull requests with the files they
 * touch, marking those that edit a file this branch has changed.
 *
 * Usage:
 *   bun run agent:start
 *   bun run agent:start -- --offline   # skip GitHub
 *   bun run agent:start -- --json
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import {
  listOpenPullRequests,
  type OpenPullRequest,
  overlapping,
  repoFromRemote,
} from './github-prs.ts';
import { analyzeWorktrees, parseWorktreePorcelain } from './worktree-prune.ts';

export type SessionSummary = {
  cwd: string;
  branch: string;
  head: string;
  isMainCheckout: boolean;
  dirty: string[];
  worktrees: number;
  mergedWorktrees: number;
  /** Commits on this branch ahead of origin/main. */
  ahead: number;
  /** Files this branch changes, committed or not. */
  changed: string[];
  /** Null when `--offline`; an error says why GitHub could not be read. */
  openPulls: { pulls: OpenPullRequest[] } | { error: string } | null;
};

/** Files listed per pull request before "and N more". */
const FILES_SHOWN = 4;

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? '').trim(),
  };
}

function git(cwd: string, ...args: string[]) {
  return run('git', args, cwd);
}

/** The main checkout and the one running this script are never counted as pruneable. */
function collectSession(cwd: string, offline: boolean): SessionSummary {
  const top = git(cwd, 'rev-parse', '--show-toplevel').out || cwd;
  const common = git(
    cwd,
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ).out;
  const main = common ? dirname(common) : top;
  const branch =
    git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD').out || '(unknown)';
  const head = git(cwd, 'rev-parse', '--short', 'HEAD').out || '(unknown)';
  const status = git(cwd, 'status', '--porcelain').out;
  const dirty = status === '' ? [] : status.split('\n');

  const listed = git(cwd, 'worktree', 'list', '--porcelain').out;
  const entries = parseWorktreePorcelain(listed);
  // Reuse the squash-aware analysis so a branch whose tree is already on main
  // counts as pruneable even though its tip is not an ancestor.
  const mergedWorktrees = analyzeWorktrees(
    cwd,
    { base: 'main', remote: 'origin' },
    false,
    true,
  ).filter(
    (entry) => entry.merged && entry.branch !== null && entry.branch !== branch,
  ).length;

  const changed = [
    ...git(cwd, 'diff', '--name-only', 'origin/main...HEAD')
      .out.split('\n')
      .filter(Boolean),
    ...dirty.map((line) => line.trim().replace(/^\S+\s+/, '')),
  ];
  const aheadRaw = Number(
    git(cwd, 'rev-list', '--count', 'origin/main..HEAD').out,
  );
  const ahead = Number.isFinite(aheadRaw) ? aheadRaw : 0;
  const repo = repoFromRemote(git(cwd, 'remote', 'get-url', 'origin').out);

  return {
    cwd: top,
    branch,
    head,
    isMainCheckout: resolve(top) === resolve(main),
    dirty,
    worktrees: entries.length,
    mergedWorktrees,
    ahead,
    changed: [...new Set(changed)],
    openPulls: offline || !repo ? null : listOpenPullRequests(repo),
  };
}

function formatPulls(summary: SessionSummary): string[] {
  const { openPulls } = summary;
  if (!openPulls) return [];
  if ('error' in openPulls) {
    return [`  PRs:    could not read them (${openPulls.error})`];
  }
  const { pulls } = openPulls;
  if (pulls.length === 0) return ['  PRs:    none open'];
  const lines = [`  PRs:    ${pulls.length} open`];
  for (const pull of pulls) {
    const mine = pull.branch === summary.branch ? ' (this branch)' : '';
    const more = pull.files.length - FILES_SHOWN;
    lines.push(
      `    #${pull.number}${pull.draft ? ' draft' : ''} ${pull.title}${mine}`,
      `      ${pull.files.slice(0, FILES_SHOWN).join(', ')}${more > 0 ? ` … and ${more} more` : ''}`,
    );
  }
  for (const { pull, shared } of overlapping(
    pulls,
    summary.changed,
    summary.branch,
  )) {
    lines.push(`  ⚠ #${pull.number} also edits ${shared.join(', ')}`);
  }
  return lines;
}

export function formatSession(summary: SessionSummary): string[] {
  const lines = [
    'Stims session',
    `  cwd:    ${summary.cwd}`,
    `  branch: ${summary.branch} (${summary.head})`,
    `  role:   ${summary.isMainCheckout ? 'main checkout — SHARED with other sessions' : 'worktree'}`,
    `  dirty:  ${summary.dirty.length === 0 ? 'none' : `${summary.dirty.length} file(s)`}`,
  ];
  for (const file of summary.dirty.slice(0, 5)) lines.push(`    ${file}`);
  if (summary.dirty.length > 5) {
    lines.push(`    … and ${summary.dirty.length - 5} more`);
  }
  lines.push(
    `  trees:  ${summary.worktrees} worktree(s), ${summary.mergedWorktrees} merged and pruneable`,
  );
  lines.push(...formatPulls(summary));
  lines.push(
    '',
    'Next:',
    '  bun run help --for "<symptom>"   find the right instrument',
    '  bun run check:quick              fast gate while editing',
    '  bun run worktree:new -- <branch> start a change away from this checkout',
  );
  if (summary.ahead > 0) {
    lines.push(
      '  bun run ship -- --title "<title>" --body-file <file>  ship this branch',
    );
  }
  if (summary.mergedWorktrees > 0) {
    lines.push(
      '  bun run worktree:prune           size the merged worktrees (dry run)',
    );
  }
  if (summary.isMainCheckout && summary.dirty.length > 0) {
    lines.push(
      '',
      '⚠ This is the main checkout and it has uncommitted work. Another session',
      '  can switch branches under you. Move the change to its own worktree:',
      '    bun run worktree:new -- <branch>',
    );
  }
  return lines;
}

function main(argv: string[]): number {
  const summary = collectSession(process.cwd(), argv.includes('--offline'));
  if (argv.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }
  for (const line of formatSession(summary)) console.log(line);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
