/**
 * Reads the repository's open pull requests, and the files each one touches,
 * through `gh api`, for `agent:start` and `pr:open`.
 *
 * Two pull requests that edit the same lines conflict when the second merges,
 * and nobody sees it coming because each session only knows its own branch.
 *
 * REST only: `gh pr` needs GraphQL, which some agent sandboxes refuse.
 * Every call can fail (no `gh`, no sign-in, no network), so callers get a
 * reason instead of an exception and carry on.
 */
import { spawnSync } from 'node:child_process';

export type OpenPullRequest = {
  number: number;
  title: string;
  draft: boolean;
  branch: string;
  url: string;
  files: string[];
};

export type GhResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

export type Gh = (args: string[], input?: unknown) => GhResult;

/** `gh api <args>`, parsed. Bounded, so a dead network cannot hang a session. */
export const ghApi: Gh = (args, input) => {
  const result = spawnSync(
    'gh',
    ['api', ...args, ...(input === undefined ? [] : ['--input', '-'])],
    {
      encoding: 'utf8',
      input: input === undefined ? undefined : JSON.stringify(input),
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.error) {
    const missing = 'code' in result.error && result.error.code === 'ENOENT';
    return {
      ok: false,
      error: missing ? 'gh is not installed' : result.error.message,
    };
  }
  if (result.status !== 0) {
    const error = result.stderr.trim().split('\n')[0];
    return { ok: false, error: error || `gh exited with ${result.status}` };
  }
  try {
    return { ok: true, data: JSON.parse(result.stdout) };
  } catch {
    return { ok: false, error: 'gh returned something that is not JSON' };
  }
};

/** `owner/repo` from a GitHub remote URL, or null for any other remote. */
export function repoFromRemote(url: string): string | null {
  return /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null;
}

type ApiPull = {
  number: number;
  title: string;
  draft: boolean;
  html_url: string;
  head: { ref: string };
};

/** The open pull requests, oldest first, or the reason they can't be read. */
export function listOpenPullRequests(
  repo: string,
  gh: Gh = ghApi,
): { pulls: OpenPullRequest[] } | { error: string } {
  const listed = gh([
    `repos/${repo}/pulls?state=open&per_page=30&sort=created&direction=asc`,
  ]);
  if (!listed.ok) return { error: listed.error };
  const pulls = (listed.data as ApiPull[]).map((pull) => {
    const files = gh([`repos/${repo}/pulls/${pull.number}/files?per_page=100`]);
    return {
      number: pull.number,
      title: pull.title,
      draft: pull.draft,
      branch: pull.head.ref,
      url: pull.html_url,
      files: files.ok
        ? (files.data as { filename: string }[]).map((file) => file.filename)
        : [],
    };
  });
  return { pulls };
}

/** Other branches' pull requests that also change one of `files`. */
export function overlapping(
  pulls: OpenPullRequest[],
  files: string[],
  branch: string,
): { pull: OpenPullRequest; shared: string[] }[] {
  const mine = new Set(files);
  return pulls
    .filter((pull) => pull.branch !== branch)
    .map((pull) => ({
      pull,
      shared: pull.files.filter((file) => mine.has(file)),
    }))
    .filter(({ shared }) => shared.length > 0);
}
