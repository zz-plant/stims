/**
 * Ships the current branch through a pull request in one command.
 *
 * Validates the PR title and body with the same checks CI runs, pushes the
 * branch, opens or reuses the pull request, waits until every check has
 * passed, squash-merges the exact checked commit, and then waits for the
 * production deploy manifest and Workers Builds check to name that merge.
 *
 * Usage:
 *   bun run ship -- --title "fix(ui): keep the menu open" --body-file /tmp/pr.md
 *   bun run ship -- --title "..." --body-file /tmp/pr.md --no-merge
 *   bun run ship -- --title "..." --body-file /tmp/pr.md --dry-run
 *
 * `--no-merge` stops after checks pass so the pull request can be reviewed or
 * merged by hand. `--dry-run` validates and prints the plan without pushing,
 * opening or merging anything. Requires a clean worktree and the `gh` CLI.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export type ShipOptions = {
  title: string;
  bodyFile: string;
  base: string;
  remote: string;
  siteUrl: string;
  noMerge: boolean;
  dryRun: boolean;
  timeoutMinutes: number;
  deployTimeoutMinutes: number;
};

export type RollupItem = {
  __typename?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string | null;
  state?: string;
  detailsUrl?: string;
};

export type CheckSummary =
  | { state: 'passed'; detail: string }
  | { state: 'running'; detail: string }
  | { state: 'failed'; detail: string };

export function parseShipArgs(argv: string[]): ShipOptions {
  const options: ShipOptions = {
    title: '',
    bodyFile: '',
    base: 'main',
    remote: 'origin',
    siteUrl: 'https://toil.fyi',
    noMerge: false,
    dryRun: false,
    timeoutMinutes: 30,
    deployTimeoutMinutes: 10,
  };
  const value = (arg: string): string => {
    const index = argv.indexOf(arg);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`${arg} needs a value.`);
    }
    return next;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === '--') continue;
    if (arg === '--no-merge') {
      options.noMerge = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--title') {
      options.title = value(arg);
      index += 1;
    } else if (arg.startsWith('--title=')) {
      options.title = arg.slice('--title='.length);
    } else if (arg === '--body-file') {
      options.bodyFile = value(arg);
      index += 1;
    } else if (arg.startsWith('--body-file=')) {
      options.bodyFile = arg.slice('--body-file='.length);
    } else if (arg === '--base') {
      options.base = value(arg);
      index += 1;
    } else if (arg.startsWith('--base=')) {
      options.base = arg.slice('--base='.length);
    } else if (arg === '--remote') {
      options.remote = value(arg);
      index += 1;
    } else if (arg.startsWith('--remote=')) {
      options.remote = arg.slice('--remote='.length);
    } else if (arg === '--site-url') {
      options.siteUrl = value(arg);
      index += 1;
    } else if (arg.startsWith('--site-url=')) {
      options.siteUrl = arg.slice('--site-url='.length);
    } else if (arg === '--timeout-minutes') {
      options.timeoutMinutes = Number(value(arg));
      index += 1;
    } else if (arg.startsWith('--timeout-minutes=')) {
      options.timeoutMinutes = Number(arg.slice('--timeout-minutes='.length));
    } else if (arg === '--deploy-timeout-minutes') {
      options.deployTimeoutMinutes = Number(value(arg));
      index += 1;
    } else if (arg.startsWith('--deploy-timeout-minutes=')) {
      options.deployTimeoutMinutes = Number(
        arg.slice('--deploy-timeout-minutes='.length),
      );
    } else {
      throw new Error(`Unknown argument "${arg}".`);
    }
  }
  if (!options.title.trim()) throw new Error('--title is required.');
  if (!options.bodyFile.trim()) throw new Error('--body-file is required.');
  if (!Number.isFinite(options.timeoutMinutes) || options.timeoutMinutes <= 0) {
    throw new Error('--timeout-minutes must be a positive number.');
  }
  if (
    !Number.isFinite(options.deployTimeoutMinutes) ||
    options.deployTimeoutMinutes <= 0
  ) {
    throw new Error('--deploy-timeout-minutes must be a positive number.');
  }
  options.siteUrl = options.siteUrl.replace(/\/+$/, '');
  return options;
}

const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const FAILING = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);

/** Summarizes a PR's check rollup; `CI Status` must be green before passing. */
export function summarizeChecks(items: RollupItem[]): CheckSummary {
  const nameOf = (item: RollupItem) =>
    item.name ?? item.context ?? 'unnamed check';
  const names = (list: RollupItem[], limit = 4) => {
    const all = list.map(nameOf);
    return all.length <= limit
      ? all.join(', ')
      : `${all.slice(0, limit).join(', ')} +${all.length - limit} more`;
  };
  const failed = items.filter((item) => {
    const result = (item.conclusion ?? item.state ?? '').toUpperCase();
    return FAILING.has(result);
  });
  if (failed.length > 0) {
    return {
      state: 'failed',
      detail: names(failed, failed.length),
    };
  }
  const pending = items.filter((item) => {
    if (item.__typename === 'StatusContext') {
      return (item.state ?? '').toUpperCase() === 'PENDING';
    }
    return (item.status ?? '').toUpperCase() !== 'COMPLETED';
  });
  const ci = items.find((item) => nameOf(item) === 'CI Status');
  const ciPassed =
    ci !== undefined &&
    (PASSING.has((ci.conclusion ?? '').toUpperCase()) ||
      (ci.state ?? '').toUpperCase() === 'SUCCESS');
  if (pending.length > 0 || !ciPassed) {
    return {
      state: 'running',
      detail: pending.length > 0 ? names(pending) : 'waiting for CI Status',
    };
  }
  return { state: 'passed', detail: `${items.length} checks passed` };
}

/** GitHub adds the PR number to the squash subject when it makes the commit. */
export function squashSubject(title: string, number: number): string {
  const suffix = ` (#${number})`;
  return title.includes(suffix) ? title : `${title}${suffix}`;
}

type RunResult = { status: number | null; stdout: string; stderr: string };

function run(
  command: string,
  args: string[],
  options: { cwd?: string; quiet?: boolean } = {},
): RunResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? process.cwd(),
    encoding: 'utf8',
  });
  const out: RunResult = {
    status: result.status,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? result.error?.message ?? '').trim(),
  };
  if (result.status !== 0 && !options.quiet) {
    const detail = out.stderr || out.stdout || 'command failed';
    throw new Error(`${command} ${args.join(' ')}: ${detail.slice(-800)}`);
  }
  return out;
}

const git = (...args: string[]) => run('git', args).stdout;
const gh = (...args: string[]) => run('gh', args).stdout;
const tryGh = (...args: string[]) => run('gh', args, { quiet: true });
const ghJson = <T>(...args: string[]): T => JSON.parse(gh(...args)) as T;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function formatMinutes(minutes: number) {
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

async function waitForChecks(
  number: number,
  headSha: string,
  timeoutMinutes: number,
): Promise<{ merged: boolean; mergeSha?: string }> {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  let lastDetail = '';
  while (Date.now() < deadline) {
    const pr = ghJson<{
      headRefOid: string;
      state: string;
      statusCheckRollup: RollupItem[] | null;
      mergeCommit: { oid: string } | null;
    }>(
      'pr',
      'view',
      String(number),
      '--json',
      'headRefOid,state,statusCheckRollup,mergeCommit',
    );
    // Auto-merge (small fixes, docs-only) can merge while we wait; that is
    // success, not a failure to merge ourselves.
    if (pr.state === 'MERGED' && pr.mergeCommit?.oid) {
      return { merged: true, mergeSha: pr.mergeCommit.oid };
    }
    if (pr.state !== 'OPEN') {
      throw new Error(`PR #${number} is ${pr.state}, not open.`);
    }
    if (pr.headRefOid !== headSha) {
      throw new Error(
        `PR #${number} head is ${pr.headRefOid}, expected ${headSha}.`,
      );
    }
    const summary = summarizeChecks(pr.statusCheckRollup ?? []);
    if (summary.state === 'passed') return { merged: false };
    if (summary.state === 'failed') {
      throw new Error(`Checks failed: ${summary.detail}`);
    }
    if (summary.detail !== lastDetail) {
      console.log(`Waiting for checks: ${summary.detail}`);
      lastDetail = summary.detail;
    }
    await sleep(15_000);
  }
  throw new Error(
    `Timed out after ${formatMinutes(timeoutMinutes)} waiting for checks.`,
  );
}

async function waitForDeploy(
  repo: string,
  mergeSha: string,
  siteUrl: string,
  timeoutMinutes: number,
) {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  let manifestCommit: string | null = null;
  let buildState = 'not started';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${siteUrl}/deploy-manifest.json`, {
        headers: { 'cache-control': 'no-cache' },
      });
      if (response.ok) {
        const body = (await response.json()) as { commit?: string };
        manifestCommit = body.commit ?? null;
      }
    } catch {
      // A transient network error is retried until the deadline.
    }
    const runs = ghJson<{
      check_runs: Array<{
        name: string;
        status: string;
        conclusion: string | null;
        details_url?: string;
      }>;
    }>('api', `repos/${repo}/commits/${mergeSha}/check-runs`);
    const build = runs.check_runs.findLast(
      (check) => check.name === 'Workers Builds: stims',
    );
    if (build) {
      buildState =
        build.status === 'completed'
          ? (build.conclusion ?? 'completed')
          : build.status;
      if (
        build.status === 'completed' &&
        build.conclusion !== 'success' &&
        build.conclusion !== 'neutral' &&
        build.conclusion !== 'skipped'
      ) {
        throw new Error(
          `Workers Builds failed (${build.conclusion}): ${build.details_url ?? ''}`,
        );
      }
    }
    if (manifestCommit === mergeSha && buildState === 'success') return;
    console.log(
      `Waiting for deploy: manifest ${manifestCommit?.slice(0, 8) ?? 'unknown'}, Workers Builds ${buildState}`,
    );
    await sleep(10_000);
  }
  throw new Error(
    `Timed out after ${formatMinutes(timeoutMinutes)} waiting for deploy (manifest ${manifestCommit?.slice(0, 8) ?? 'unknown'}, Workers Builds ${buildState}).`,
  );
}

const USAGE = `Usage: bun run ship -- --title "<conventional title>" --body-file <path> [options]

Validates the PR title/body, pushes, opens or reuses the PR, waits for checks,
squash-merges the checked commit, and waits for the production deploy.

Options:
  --no-merge                 Stop after checks pass
  --dry-run                  Validate and print the plan without changing anything
  --base <branch>            Base branch (default main)
  --remote <name>            Git remote (default origin)
  --site-url <url>           Site to read deploy-manifest.json from
  --timeout-minutes <n>      Check timeout (default 30)
  --deploy-timeout-minutes <n>  Deploy timeout (default 10)
  --help                     Show this help`;

async function main(argv: string[]) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const options = parseShipArgs(argv);
  if (!existsSync(options.bodyFile)) {
    throw new Error(`Body file not found: ${options.bodyFile}`);
  }
  if (git('status', '--porcelain')) {
    throw new Error('Commit or stash the worktree before shipping.');
  }
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch === 'HEAD') throw new Error('Cannot ship a detached HEAD.');
  if (branch === options.base) {
    throw new Error(`Refusing to ship directly from ${options.base}.`);
  }
  run('bun', ['run', 'check:commit-msg', '--', '--pr-title', options.title]);
  run('bun', ['run', 'pr:body', '--', '--check', options.bodyFile]);

  git('fetch', options.remote, options.base);
  const baseRef = `${options.remote}/${options.base}`;
  const ahead = Number(git('rev-list', '--count', `${baseRef}..HEAD`));
  if (!Number.isFinite(ahead) || ahead < 1) {
    throw new Error(`No commits on ${branch} ahead of ${baseRef}.`);
  }
  const headSha = git('rev-parse', 'HEAD');

  if (options.dryRun) {
    console.log(`Dry run: would push ${branch} (${headSha.slice(0, 8)}).`);
    console.log(
      `Dry run: would open PR "${options.title}" against ${options.base}.`,
    );
    console.log(
      options.noMerge
        ? 'Dry run: would wait for checks and stop before merge.'
        : `Dry run: would merge after checks and wait for ${options.siteUrl}/deploy-manifest.json.`,
    );
    return;
  }

  run('git', ['push', '--set-upstream', options.remote, 'HEAD']);

  const pr = tryGh(
    'pr',
    'view',
    branch,
    '--json',
    'number,url,state,headRefOid',
  );
  type PrInfo = { number: number; url: string; state: string };
  let prInfo: PrInfo | null = null;
  if (pr.status === 0) {
    prInfo = JSON.parse(pr.stdout) as PrInfo;
    if (prInfo.state !== 'OPEN') {
      throw new Error(`PR for ${branch} is ${prInfo.state}.`);
    }
    console.log(`Using PR #${prInfo.number}: ${prInfo.url}`);
  } else {
    const created = gh(
      'pr',
      'create',
      '--title',
      options.title,
      '--body-file',
      options.bodyFile,
      '--base',
      options.base,
      '--head',
      branch,
    );
    const url = created.split('\n').find((line) => line.startsWith('http'));
    if (!url) throw new Error(`gh pr create returned no URL: ${created}`);
    prInfo = ghJson<PrInfo>('pr', 'view', branch, '--json', 'number,url,state');
    console.log(`Opened PR #${prInfo.number}: ${url}`);
  }
  if (!prInfo) throw new Error('Could not resolve the pull request.');

  const checks = await waitForChecks(
    prInfo.number,
    headSha,
    options.timeoutMinutes,
  );
  let mergeSha = checks.mergeSha ?? '';
  if (checks.merged) {
    console.log(`PR #${prInfo.number} was already merged as ${mergeSha}.`);
    if (options.noMerge) return;
  } else {
    console.log(`Checks passed for PR #${prInfo.number}.`);
    if (options.noMerge) return;
    gh(
      'pr',
      'merge',
      String(prInfo.number),
      '--squash',
      '--subject',
      squashSubject(options.title, prInfo.number),
      '--body-file',
      options.bodyFile,
      '--match-head-commit',
      headSha,
    );
    const merged = ghJson<{
      state: string;
      mergeCommit: { oid: string } | null;
    }>('pr', 'view', String(prInfo.number), '--json', 'state,mergeCommit');
    if (merged.state !== 'MERGED' || !merged.mergeCommit?.oid) {
      throw new Error(`PR #${prInfo.number} did not merge (${merged.state}).`);
    }
    mergeSha = merged.mergeCommit.oid;
    console.log(`Merged PR #${prInfo.number} as ${mergeSha}.`);
  }

  const repo = ghJson<{ nameWithOwner: string }>(
    'repo',
    'view',
    '--json',
    'nameWithOwner',
  ).nameWithOwner;
  await waitForDeploy(
    repo,
    mergeSha,
    options.siteUrl,
    options.deployTimeoutMinutes,
  );
  console.log(
    `Deployed ${mergeSha.slice(0, 8)}: ${options.siteUrl}/deploy-manifest.json matches and Workers Builds succeeded.`,
  );
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
