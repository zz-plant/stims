/**
 * Deploys the built site to production, checks it live, and puts the previous
 * version back when the new one breaks something that worked before it.
 *
 * `site:deploy` runs this after the fast tests and the build, so a merge to
 * main is tested, released, checked and, if need be, undone inside one Workers
 * Builds run, with nobody watching. The steps:
 *
 *  1. Note the version serving all traffic, and run check:production-edge's
 *     checks against the site as it is.
 *  2. `wrangler deploy`.
 *  3. Look until two looks in a row show this commit in /deploy-manifest.json
 *     and no check failing that passed in step 1. That is success.
 *  4. When several looks in a row show the site answering wrongly instead,
 *     `wrangler rollback` to the version from step 1 and look again.
 *
 * Only a wrong answer from the site counts as broken. A request that never
 * arrives, a check that already failed before the deploy, and an edge still
 * serving the old commit all leave the release up; the run fails without an
 * undo, because putting an old version back would not fix any of them. It
 * also never undoes a release that a newer one has already replaced.
 *
 * An undo restores the Worker and its static files. It does not restore what
 * the release wrote to D1, R2, Vectorize or KV, and Cloudflare refuses one
 * across a Durable Object migration.
 *
 * The run exits 1 after an undo, so the commit's "Workers Builds: stims" check
 * goes red. The commit is still on main: later releases include it, and are
 * undone too, until it is fixed or reverted.
 *
 *   --site=<url>        site to check (default https://toil.fyi)
 *   --interval-ms=<n>   pause between looks (default 10000)
 *   --looks=<n>         looks before giving up (default 15)
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProductionEdge, type EdgeResult } from './check-production-edge';

const CONFIG = ['--config', 'wrangler.site.jsonc'];

/** Looks in a row that must agree before the release passes or is undone. */
const HEALTHY_LOOKS = 2;
const BROKEN_LOOKS = 4;

function option(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const arg = process.argv.find((value) => value.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : fallback;
}

const site = option('site', 'https://toil.fyi').replace(/\/$/, '');
const intervalMs = Number(option('interval-ms', '10000'));
const maxLooks = Number(option('looks', '15'));

const log = (message: string) => console.log(`[site-release] ${message}`);

function wrangler(args: string[], env: Record<string, string> = {}) {
  return Bun.spawnSync(['bunx', 'wrangler', ...args, ...CONFIG], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'inherit',
  });
}

/** The version serving all traffic, or null if unknown or split. */
function deployedVersion(): string | null {
  const result = wrangler(['deployments', 'status', '--json']);
  if (result.exitCode !== 0) return null;
  const text = result.stdout.toString();
  try {
    const { versions } = JSON.parse(
      text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1),
    ) as { versions: { version_id: string; percentage: number }[] };
    return (
      versions.find(({ percentage }) => percentage === 100)?.version_id ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Deploys dist/ and returns the new version's id, or null if unreported.
 *
 * Wrangler reports the id in a file. Workers Builds sets the directory, and
 * takes the id for its GitHub check only from a file Wrangler named itself,
 * so WRANGLER_OUTPUT_FILE_PATH, which would name the file, is cleared.
 */
function deploy(): { ok: boolean; version: string | null } {
  const own = process.env.WRANGLER_OUTPUT_FILE_DIRECTORY
    ? null
    : mkdtempSync(join(tmpdir(), 'stims-release-'));
  const dir = own ?? (process.env.WRANGLER_OUTPUT_FILE_DIRECTORY as string);
  const reports = () => (existsSync(dir) ? readdirSync(dir) : []);
  try {
    const earlier = new Set(reports());
    const result = wrangler(['deploy'], {
      WRANGLER_OUTPUT_FILE_DIRECTORY: dir,
      WRANGLER_OUTPUT_FILE_PATH: '',
    });
    process.stdout.write(result.stdout);
    if (result.exitCode !== 0) return { ok: false, version: null };
    try {
      const entry = reports()
        .filter((name) => !earlier.has(name))
        .flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n'))
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .findLast(({ type }) => type === 'deploy');
      const id = entry?.version_id;
      return { ok: true, version: typeof id === 'string' ? id : null };
    } catch {
      return { ok: true, version: null };
    }
  } finally {
    if (own) rmSync(own, { recursive: true, force: true });
  }
}

/** The commit the site says it serves; `missing` when it answers without one. */
async function liveCommit(): Promise<string> {
  try {
    const res = await fetch(`${site}/deploy-manifest.json`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return 'missing';
    const body = (await res.json().catch(() => null)) as {
      commit?: unknown;
    } | null;
    return typeof body?.commit === 'string' ? body.commit : 'missing';
  } catch {
    return 'unreachable';
  }
}

const wrongAnswers = (results: EdgeResult[]) =>
  results.filter(({ failure }) => failure?.kind === 'http');

type Look = {
  verdict: 'healthy' | 'broken' | 'unclear';
  summary: string;
};

/** One look at the site, judged against what already failed before. */
async function look(
  commit: string | null,
  knownFailures: ReadonlySet<string>,
): Promise<Look> {
  const [live, results] = await Promise.all([
    liveCommit(),
    checkProductionEdge(site),
  ]);
  const broken = wrongAnswers(results).filter(
    ({ endpoint }) => !knownFailures.has(endpoint),
  );
  // An edge that still serves another commit says nothing about this one.
  const isOther =
    commit !== null && ![commit, 'missing', 'unreachable'].includes(live);
  if (isOther) {
    return {
      verdict: 'unclear',
      summary: `still serving ${live.slice(0, 8)}`,
    };
  }
  if (broken.length > 0) {
    return {
      verdict: 'broken',
      summary: broken
        .map(({ endpoint, failure }) => `${endpoint}: ${failure?.reason}`)
        .join('; '),
    };
  }
  if (live === 'missing' && !knownFailures.has('/deploy-manifest.json')) {
    return { verdict: 'broken', summary: '/deploy-manifest.json is missing' };
  }
  const silent = results.filter(
    ({ endpoint, failure }) => failure && !knownFailures.has(endpoint),
  );
  if (live === 'unreachable' || silent.length > 0) {
    return { verdict: 'unclear', summary: 'some requests got no answer' };
  }
  return { verdict: 'healthy', summary: 'every check passed' };
}

/** Looks until enough in a row agree, or the looks run out. */
async function settle(
  commit: string | null,
  knownFailures: ReadonlySet<string>,
): Promise<Look> {
  let last: Look = { verdict: 'unclear', summary: 'not checked' };
  let streak = 0;
  for (let index = 1; index <= maxLooks; index += 1) {
    await Bun.sleep(intervalMs);
    const next = await look(commit, knownFailures);
    streak = next.verdict === last.verdict ? streak + 1 : 1;
    last = next;
    log(`look ${index}: ${next.verdict}, ${next.summary}`);
    if (next.verdict === 'healthy' && streak >= HEALTHY_LOOKS) return next;
    if (next.verdict === 'broken' && streak >= BROKEN_LOOKS) return next;
  }
  return {
    verdict: 'unclear',
    summary: `no steady answer after ${maxLooks} looks (last: ${last.summary})`,
  };
}

function fail(message: string): never {
  console.error(`\n[site-release] ❌ ${message}`);
  process.exit(1);
}

const { commit } = JSON.parse(
  readFileSync(join('dist', 'deploy-manifest.json'), 'utf8'),
) as { commit: string };
const short = commit.slice(0, 8);

const previous = deployedVersion();
const [baseline, baselineCommit] = await Promise.all([
  checkProductionEdge(site),
  liveCommit(),
]);
const knownFailures = new Set(
  baseline.filter(({ failure }) => failure).map(({ endpoint }) => endpoint),
);
if (baselineCommit === 'missing') knownFailures.add('/deploy-manifest.json');
log(`before: version ${previous ?? 'unknown'}, commit ${baselineCommit}`);
if (knownFailures.size > 0) {
  log(`already failing, so not judged: ${[...knownFailures].join(', ')}`);
}

const release = deploy();
if (!release.ok) fail(`wrangler could not deploy ${short}.`);
log(`deployed ${short} as version ${release.version ?? 'unknown'}`);

const outcome = await settle(commit, knownFailures);
if (outcome.verdict === 'healthy') {
  log(`✅ ${short} is live and passed its checks.`);
  process.exit(0);
}

const current = deployedVersion();
if (release.version && current && current !== release.version) {
  log(`Version ${current} has replaced ${short}; that release checks itself.`);
  process.exit(0);
}
if (outcome.verdict === 'unclear') {
  fail(`${short} is deployed but could not be confirmed: ${outcome.summary}.`);
}
if (!previous || previous === release.version) {
  fail(
    `${short} is broken and there is no known version to put back: ${outcome.summary}.`,
  );
}

log(`${short} is broken (${outcome.summary}). Putting ${previous} back.`);
const undo = wrangler([
  'rollback',
  previous,
  '--message',
  `Undo ${short}: it failed its live check`,
  '--yes',
]);
process.stdout.write(undo.stdout);
if (undo.exitCode !== 0 || deployedVersion() !== previous) {
  fail(`${short} is broken and is STILL LIVE: the undo did not take.`);
}
const restored = await settle(null, knownFailures);
fail(
  restored.verdict === 'healthy'
    ? `${short} was undone: ${outcome.summary}. The previous version is back and passes its checks.`
    : `${short} was undone, but the previous version is not passing either: ${restored.summary}.`,
);
