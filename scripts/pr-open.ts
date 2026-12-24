/**
 * Pushes the current branch and opens its pull request, as a draft.
 *
 * It refuses what costs a round trip later: a second pull request for a
 * branch that already has one, a title or description CI would reject, and
 * uncommitted work that would be left out. It also names the open pull
 * requests that edit the same files, since whichever merges second conflicts.
 *
 * Draft is the default because a small `fix` merges itself once its checks
 * pass (docs/AUTO_MERGE.md). `--ready` opens it for merging, for work the
 * owner asked for and does not need to see first.
 *
 * Usage:
 *   bun run pr:body > /tmp/body.md      # scaffold, then fill in the TODOs
 *   bun run pr:open -- --title "fix(editor): keep focus" --body-file /tmp/body.md
 *   bun run pr:open -- --title "…" --body-file /tmp/body.md --ready
 *   bun run pr:open -- --title "…" --body-file /tmp/body.md --dry-run
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { prTitleError, resolveConfig, validatePrBody } from 'agent-ergonomics';
import stimsConfig from '../agent-ergonomics.config.ts';
import {
  ghApi,
  listOpenPullRequests,
  type OpenPullRequest,
  overlapping,
  repoFromRemote,
} from './github-prs.ts';

export type OpenRequest = {
  branch: string;
  title: string;
  body: string;
  commits: number;
  dirty: string[];
  pulls: OpenPullRequest[];
};

/** Everything that would make this pull request wrong or redundant. */
export function reasonsNotToOpen(request: OpenRequest): string[] {
  const reasons: string[] = [];
  const existing = request.pulls.find((pull) => pull.branch === request.branch);
  if (request.branch === 'main' || request.branch === 'HEAD') {
    reasons.push('Not on a branch: start one with bun run worktree:new.');
  }
  if (existing) {
    reasons.push(
      `This branch already has pull request #${existing.number} (${existing.url}). Push to it instead.`,
    );
  }
  if (request.commits === 0) reasons.push('No commits ahead of origin/main.');
  if (request.dirty.length > 0) {
    reasons.push(
      `${request.dirty.length} uncommitted file(s) would be left out: ${request.dirty.slice(0, 5).join(', ')}`,
    );
  }
  const titleError = prTitleError(
    request.title,
    resolveConfig(stimsConfig).commitMsg,
  );
  if (titleError) reasons.push(`Title: ${titleError}`);
  for (const error of validatePrBody(request.body)) {
    reasons.push(`Description: ${error}`);
  }
  return reasons;
}

function git(...args: string[]) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return {
    ok: result.status === 0,
    out: result.stdout.trim(),
    err: result.stderr.trim(),
  };
}

function main(argv: string[]): number {
  const value = (flag: string) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const title = value('--title');
  const bodyFile = value('--body-file');
  if (!title || !bodyFile) {
    console.error(
      'Usage: bun run pr:open -- --title "<type(scope): summary>" --body-file <file> [--ready] [--dry-run]',
    );
    return 2;
  }

  const repo = repoFromRemote(git('remote', 'get-url', 'origin').out);
  if (!repo) {
    console.error('The origin remote is not a GitHub repository.');
    return 1;
  }
  const open = listOpenPullRequests(repo);
  if ('error' in open) {
    console.error(`Could not read the open pull requests: ${open.error}`);
    return 1;
  }

  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').out;
  const lines = (out: string) => out.split('\n').filter(Boolean);
  const body = readFileSync(bodyFile, 'utf8');
  const reasons = reasonsNotToOpen({
    branch,
    title,
    body,
    commits: Number(git('rev-list', '--count', 'origin/main..HEAD').out),
    dirty: lines(git('status', '--porcelain').out).map((line) =>
      line.trim().replace(/^\S+\s+/, ''),
    ),
    pulls: open.pulls,
  });
  if (reasons.length > 0) {
    for (const reason of reasons) console.error(`✖ ${reason}`);
    return 1;
  }

  const files = lines(git('diff', '--name-only', 'origin/main...HEAD').out);
  for (const { pull, shared } of overlapping(open.pulls, files, branch)) {
    console.warn(
      `⚠ #${pull.number} (${pull.title}) also edits ${shared.join(', ')}. Say so in the description: whichever merges second will conflict.`,
    );
  }

  const draft = !argv.includes('--ready');
  if (argv.includes('--dry-run')) {
    console.log(
      `Would push ${branch} and open "${title}"${draft ? ' as a draft' : ''}.`,
    );
    return 0;
  }

  const push = git('push', '-u', 'origin', 'HEAD');
  if (!push.ok) {
    console.error(`Push failed: ${push.err}`);
    return 1;
  }
  const created = ghApi(['-X', 'POST', `repos/${repo}/pulls`], {
    title,
    body,
    draft,
    head: branch,
    base: 'main',
  });
  if (!created.ok) {
    console.error(`Could not open the pull request: ${created.error}`);
    return 1;
  }
  const pull = created.data as { number: number; html_url: string };
  console.log(
    `Opened #${pull.number}${draft ? ' as a draft' : ''}: ${pull.html_url}`,
  );
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
