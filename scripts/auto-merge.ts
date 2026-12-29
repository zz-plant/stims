/**
 * Merges a pull request by itself when it is a small fix or a routine library
 * update and its checks have passed; every other one waits for the owner.
 *
 * .github/workflows/auto-merge.yml runs this from main's copy of the file,
 * never the pull request's, when CI finishes and when a pull request is
 * opened, pushed to, retitled or marked ready. Each run posts an "Auto-merge"
 * status on the pull request saying what will happen and why.
 *
 * GitHub cannot know whether the owner asked for a change, or whether it is
 * right. What it can read is who opened the pull request, its title, its size
 * and the files it touches, so `judge` decides on those alone and says no to
 * anything it does not recognise. `hold` on a pull request, or opening it as
 * a draft, always stops the merge.
 *
 * The merge names the exact commit that was judged and checked, so a push
 * that arrives in between is refused by GitHub, not merged unseen.
 */
import { readFileSync } from 'node:fs';

export const HOLD_LABEL = 'hold';

/** A fix with more app code than this gets a look first. */
export const MAX_LINES = 150;
export const MAX_FILES = 8;

/** The aggregate job in ci.yml, and the app id of GitHub Actions itself. */
const CI_CHECK = 'CI Status';
const GITHUB_ACTIONS_APP = 15368;

const DEPENDABOT = 'dependabot[bot]';

export type PullRequest = {
  number: number;
  state: string;
  draft: boolean;
  title: string;
  user: { login: string };
  labels: { name: string }[];
  changed_files: number;
  head: { sha: string; ref: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number; default_branch: string } };
};

export type ChangedFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  changes: number;
};

export type Commit = {
  sha: string;
  author: { login: string } | null;
  commit: { message: string; verification?: { verified: boolean } };
};

export type Verdict = { merge: boolean; why: string };

const wait = (why: string): Verdict => ({ merge: false, why });

const isTest = (path: string) =>
  /(^|\/)tests\//.test(path) || /\.test\.[jt]sx?$/.test(path);

/**
 * Why a small fix may not touch this file, or null when it may. An allowlist:
 * a path nobody thought of waits.
 */
function heldPath(path: string): string | null {
  if (isTest(path)) return null;
  // A wrong change here can put a flashing picture in front of someone whom
  // it can hurt.
  if (/flash/i.test(path)) return 'flash safety';
  // CI and the live check see code and HTTP answers, not the picture.
  if (
    /^src\/(shaders|js\/lighting|js\/core\/shaders)\//.test(path) ||
    /^src\/js\/milkdrop\/(?!overlay\/)/.test(path) ||
    /^src\/js\/core\/.*(render|webgl|webgpu|postprocessing)/.test(path)
  ) {
    return 'how presets are drawn';
  }
  if (path.startsWith('src/data/')) return 'measured data';
  if (path.startsWith('public/milkdrop-presets/')) return 'the preset catalog';
  // Headers and the service worker outlive a rollback in visitors' browsers.
  if (path === 'public/_headers' || path === 'public/service-worker.js') {
    return path;
  }
  if (/^(src|public|docs)\//.test(path)) return null;
  if (['index.html', 'CHANGELOG.md', 'README.md'].includes(path)) return null;
  if (path.startsWith('functions/')) return 'server code';
  if (path.startsWith('packages/')) return 'a published package';
  return path;
}

/** Why a fix with this title gets a look first, or null when it does not. */
function heldTitle(title: string): string | null {
  if (!/^fix(\([^)]+\))?: /.test(title)) {
    return 'its title does not start with "fix"';
  }
  if (/flash|strob/i.test(title)) return 'it is about flash safety';
  const device = title.match(
    /\b(phones?|mobile|iphones?|ipads?|ios|android|tablets?|touch|fingertip|tv|midi|gamepad)\b/i,
  );
  return device ? `its title says "${device[0]}", so try it on one` : null;
}

/** Markdown or anything under docs/; no code, config, tests or scripts. */
function isDocsPath(path: string): boolean {
  return path.endsWith('.md') || path.startsWith('docs/');
}

function judgeDocs(title: string, files: ChangedFile[]): Verdict {
  if (!/^docs(\([^)]+\))?: /.test(title)) {
    return wait('its title does not start with "docs"');
  }
  for (const { filename, previous_filename } of files) {
    if (
      !isDocsPath(filename) ||
      (previous_filename !== undefined && !isDocsPath(previous_filename))
    ) {
      return wait(`it touches ${filename}`);
    }
  }
  return { merge: true, why: 'docs-only' };
}

function judgeFix(title: string, files: ChangedFile[]): Verdict {
  const held = heldTitle(title);
  if (held) return wait(held);
  for (const { filename, previous_filename, status } of files) {
    const held = heldPath(filename) ?? heldPath(previous_filename ?? filename);
    if (held) return wait(`it touches ${held}`);
    if (status === 'removed' && isTest(filename)) {
      return wait('it deletes a test');
    }
  }
  const code = files.filter(
    ({ filename }) => !isTest(filename) && !filename.endsWith('.md'),
  );
  const lines = code.reduce((sum, { changes }) => sum + changes, 0);
  if (code.length > MAX_FILES) {
    return wait(`it changes ${code.length} files (limit ${MAX_FILES})`);
  }
  if (lines > MAX_LINES) {
    return wait(`it changes ${lines} lines (limit ${MAX_LINES})`);
  }
  if (
    code.some(({ filename }) => filename.startsWith('src/js/')) &&
    !files.some(({ filename }) => isTest(filename))
  ) {
    return wait('it changes app code without a test');
  }
  return { merge: true, why: 'small fix' };
}

function judgeLibraries(files: ChangedFile[], commits: Commit[]): Verdict {
  if (
    commits.length === 0 ||
    commits.some(
      ({ author, commit }) =>
        author?.login !== DEPENDABOT || commit.verification?.verified !== true,
    )
  ) {
    return wait('someone other than Dependabot changed it');
  }
  const other = files.find(
    ({ filename }) =>
      !/^(bun\.lock|package\.json|packages\/[^/]+\/package\.json)$/.test(
        filename,
      ),
  );
  if (other) {
    return wait(
      other.filename.startsWith('.github/')
        ? 'it updates GitHub Actions'
        : `it touches ${other.filename}`,
    );
  }
  // Dependabot lists every update in its commit message, with the size of
  // the version jump. One without a size it can vouch for waits.
  const listed = commits.flatMap(({ commit }) =>
    commit.message.split(/^- (?=dependency-name:)/m).slice(1),
  );
  if (listed.length === 0) return wait('it does not list its updates');
  for (const entry of listed) {
    const name = entry.match(/^dependency-name: "?([^"\n]+)"?/)?.[1] ?? '?';
    const size = entry.match(/^\s+update-type: version-update:semver-(\w+)/m);
    if (name === 'three' || name === '@types/three') {
      return wait('three.js draws the picture, so check it by eye');
    }
    if (size?.[1] !== 'minor' && size?.[1] !== 'patch') {
      return wait(`${name} is a major or unknown update`);
    }
  }
  return { merge: true, why: 'library update' };
}

/** Whether this pull request may merge once its checks pass, and why. */
export function judge(
  pr: PullRequest,
  files: ChangedFile[],
  commits: Commit[],
  owner: string,
): Verdict {
  if (pr.head.repo?.id !== pr.base.repo.id) return wait('it is from a fork');
  if (pr.base.ref !== pr.base.repo.default_branch) {
    return wait(`it targets ${pr.base.ref}`);
  }
  if (pr.labels.some(({ name }) => name.toLowerCase() === HOLD_LABEL)) {
    return wait(`it is labelled ${HOLD_LABEL}`);
  }
  if (pr.draft) return wait('it is a draft');
  if (files.length !== pr.changed_files) return wait('it is too large to read');
  if (pr.user.login === DEPENDABOT) return judgeLibraries(files, commits);
  if (pr.user.login !== owner) return wait(`${pr.user.login} opened it`);
  if (/^docs(\([^)]+\))?: /.test(pr.title)) {
    return judgeDocs(pr.title, files);
  }
  return judgeFix(pr.title, files);
}

export type CheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  app: { id: number } | null;
};

/**
 * Reads the newest run of each check on a commit. A run that was skipped says
 * nothing about the commit, so it does not hide an earlier run that failed:
 * PR automation skips its title check on events that cannot change the title.
 */
export function checksState(
  runs: CheckRun[],
): { state: 'passed' | 'running' } | { state: 'failed'; name: string } {
  const newest = new Map<string, CheckRun>();
  for (const run of runs) {
    if (run.conclusion === 'skipped') continue;
    const key = `${run.app?.id}/${run.name}`;
    if ((newest.get(key)?.id ?? 0) < run.id) newest.set(key, run);
  }
  for (const { name, status, conclusion } of newest.values()) {
    if (
      status === 'completed' &&
      !['success', 'neutral'].includes(conclusion ?? '')
    ) {
      return { state: 'failed', name };
    }
  }
  const ci = newest.get(`${GITHUB_ACTIONS_APP}/${CI_CHECK}`);
  const isDone =
    ci?.conclusion === 'success' &&
    [...newest.values()].every(({ status }) => status === 'completed');
  return { state: isDone ? 'passed' : 'running' };
}

const api = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const repository = process.env.GITHUB_REPOSITORY ?? '';
const repoPath = `/repos/${repository}`;

async function request(method: string, path: string, body?: unknown) {
  return fetch(`${api}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'x-github-api-version': '2022-11-28',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
}

async function call<T>(method: string, path: string, body?: unknown) {
  const res = await request(method, path, body);
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as T;
}

/** Every page of a list, for lists of at most 300 (three pages). */
async function list<T>(path: string, key?: string): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= 3; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const data = await call<T[] | Record<string, T[]>>(
      'GET',
      `${path}${separator}per_page=100&page=${page}`,
    );
    const batch = (key ? (data as Record<string, T[]>)[key] : data) as T[];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

async function openReviewThreads(number: number): Promise<number> {
  const [owner, name] = repository.split('/');
  const { data } = await call<{
    data: {
      repository: {
        pullRequest: { reviewThreads: { nodes: { isResolved: boolean }[] } };
      };
    };
  }>('POST', '/graphql', {
    query: `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100) { nodes { isResolved } }
        }
      }
    }`,
    variables: { owner, name, number },
  });
  return data.repository.pullRequest.reviewThreads.nodes.filter(
    ({ isResolved }) => !isResolved,
  ).length;
}

/** Judges a pull request as it is now, review comments included. */
async function currentVerdict(number: number) {
  const pr = await call<PullRequest>('GET', `${repoPath}/pulls/${number}`);
  const [files, commits] = await Promise.all([
    list<ChangedFile>(`${repoPath}/pulls/${number}/files`),
    list<Commit>(`${repoPath}/pulls/${number}/commits`),
  ]);
  const owner = repository.split('/')[0] as string;
  let verdict = judge(pr, files, commits, owner);
  if (verdict.merge) {
    const open = await openReviewThreads(number);
    if (open > 0) verdict = wait(`${open} review comments are unresolved`);
  }
  return { pr, verdict };
}

async function report(sha: string, description: string) {
  console.log(description);
  await call('POST', `${repoPath}/statuses/${sha}`, {
    state: 'success',
    context: 'Auto-merge',
    description: description.slice(0, 140),
  });
}

/** So the label can be picked from the menu the first time it is needed. */
async function ensureHoldLabel() {
  const existing = await request('GET', `${repoPath}/labels/${HOLD_LABEL}`);
  if (existing.status !== 404) return;
  await request('POST', `${repoPath}/labels`, {
    name: HOLD_LABEL,
    color: 'b60205',
    description: 'Never merges by itself',
  });
}

type Event = { workflow_run: { head_branch: string; head_sha: string } };

async function pullRequestNumber(event: Event): Promise<number | null> {
  const run = event.workflow_run;
  const owner = repository.split('/')[0];
  const head = encodeURIComponent(`${owner}:${run.head_branch}`);
  const open = await list<PullRequest>(
    `${repoPath}/pulls?state=open&head=${head}`,
  );
  return open.find((pr) => pr.head.sha === run.head_sha)?.number ?? null;
}

async function main() {
  const event = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH as string, 'utf8'),
  ) as Event;
  const number = await pullRequestNumber(event);
  if (number === null) {
    console.log('No open pull request at this commit.');
    return;
  }
  await ensureHoldLabel();

  const pollMs = Number(process.env.AUTO_MERGE_POLL_MS ?? '20000');
  // CI is the slow one, and its finish starts a run of its own. What this
  // waits for is a check outside Actions, such as Cloudflare's preview.
  for (let look = 0; look < 30; look += 1) {
    const { pr, verdict } = await currentVerdict(number);
    if (pr.state !== 'open') {
      console.log(`#${number} is ${pr.state}.`);
      return;
    }
    const { sha } = pr.head;
    if (!verdict.merge) {
      await report(sha, `Waits for you: ${verdict.why}`);
      return;
    }
    const runs = await list<CheckRun>(
      `${repoPath}/commits/${sha}/check-runs?filter=latest`,
      'check_runs',
    );
    const checks = checksState(runs);
    if (checks.state === 'failed') {
      await report(sha, `Waits: "${checks.name}" did not pass`);
      return;
    }
    if (checks.state === 'passed') {
      const merged = await request('PUT', `${repoPath}/pulls/${number}/merge`, {
        sha,
        merge_method: 'squash',
      });
      if (merged.ok) {
        console.log(`Merged #${number} at ${sha} (${verdict.why}).`);
        return;
      }
      console.log(`${merged.status} ${await merged.text()}`);
      await report(sha, 'Waits for you: GitHub refused the merge');
      return;
    }
    if (look === 0) {
      await report(
        sha,
        `Merges itself when checks pass (${verdict.why}). Label it ${HOLD_LABEL} to stop that`,
      );
    }
    const isCiDone = runs.some(
      ({ name, conclusion }) => name === CI_CHECK && conclusion === 'success',
    );
    if (!isCiDone) return;
    await Bun.sleep(pollMs);
  }
  console.log('The other checks did not finish; merge it by hand.');
}

if (import.meta.main) await main();
