/**
 * Runs the test suite by profile, mapping each profile to the test categories
 * it covers and executing slow or serial categories in their own passes.
 *
 * `--profile <name>` selects a profile (default `fast`), `--changed` runs only
 * tests affected by uncommitted changes, and `--watch` re-runs on edit.
 * `--base <ref>` widens `--changed` to everything since the merge base with
 * that ref, for work that is already committed.
 * `--no-bail` (or STIMS_NO_BAIL=1) keeps running past the first failing file so
 * one run reports every failure instead of stopping at the first.
 * `--timeout <ms>` sets bun's default per-test timeout for every pass (tests
 * that pass their own timeout keep it), and `--junit-dir <dir>` also writes
 * one junit report per pass into that directory; each report carries every
 * test's duration. `--cost-dir <dir>` preloads scripts/test-cost-recorder.ts,
 * which logs each test's CPU time there (see that file).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { describeUntested, findUntestedChanges } from './untested-changes.ts';

const TEST_DIR = path.resolve('tests');
// React component tests are `.test.tsx`. Matching only ts/js silently
// excluded 13 unit files from every profile — they ran only when a developer
// pointed `bun test` at them by hand, so a guard could rot for a month and the
// gate stayed green. Mirrors bun test's own default extension set.
const TEST_FILE_PATTERN = /\.test\.(?:ts|tsx|js|jsx)$/;

/**
 * Test categories are defined by the folder a test lives in, not by a
 * hand-maintained allowlist. Adding a test file puts it in a category
 * automatically, so a new browser or corpus test can no longer land in the
 * fast gate — or get silently quarantined out of every gate — by omission.
 *
 * - `slow`   excluded from the `fast` profile. `corpus` is slow but still runs
 *   in `bun run check` via the `gate` profile: the parity and golden-snapshot
 *   tests it holds guard the dual-backend boundary, and leaving them to a CI
 *   job meant a compiler change could go green locally and red after push.
 * - `serial` runs in its own pass with `--max-concurrency=1`. Browser-backed
 *   tests contend for GPU and port resources, and time out when interleaved
 *   with the rest of the suite.
 *
 * `serial` is a property of a *file*, though, and marking whole categories
 * only covered the case where every file in one is browser-backed. `corpus`
 * is not that: two of its fourteen files drive real Chromium and the rest are
 * CPU-heavy compute, so the browser pair got fanned out by `--parallel`
 * alongside them and lost exactly the contention this trait exists to
 * prevent — `preset-flash-risk` failed every corpus run while passing alone.
 * `isBrowserBackedTest` therefore lifts those files out of the parallel pass
 * on their own merits, whatever category they live in.
 */
const CATEGORY_TRAITS = {
  unit: { slow: false, serial: false },
  compat: { slow: false, serial: false },
  corpus: { slow: true, serial: false },
  e2e: { slow: true, serial: true },
} as const;

type Category = keyof typeof CATEGORY_TRAITS;

const CATEGORIES = Object.keys(CATEGORY_TRAITS) as Category[];

const INTEGRATION_TEST = 'tests/e2e/agent-integration.test.ts';

/** Profiles are compositions of categories. */
const PROFILES: Record<string, Category[]> = {
  all: ['unit', 'compat', 'corpus', 'e2e'],
  gate: ['unit', 'compat', 'corpus'],
  fast: ['unit', 'compat'],
  unit: ['unit'],
  compat: ['compat'],
  corpus: ['corpus'],
  e2e: ['e2e'],
};

async function listTestFiles(dir: string): Promise<string[]> {
  try {
    const glob = new Bun.Glob('**/*.test.{ts,tsx,js,jsx}');
    const files: string[] = [];
    const relDir = path.relative(process.cwd(), dir);
    for await (const file of glob.scan({ cwd: dir })) {
      files.push(path.join(relDir, file).replace(/\\/g, '/'));
    }
    return files.sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

async function listCategoryFiles(category: Category): Promise<string[]> {
  const dir = path.join(TEST_DIR, category);
  return listTestFiles(dir);
}

/**
 * True when a test file drives a real browser.
 *
 * Keyed on `browserTest` rather than a hand-maintained list of paths, for the
 * same reason categories are keyed on folders: a new browser-backed test must
 * land in the serial pass by existing, not by someone remembering to add it.
 * The marker is exact — `tests/test-helpers.ts` exports `browserTest` as the
 * gate for "a real Chromium is installed", so a file that imports it is a file
 * that launches one, and nothing else in the suite mentions it.
 */
async function isBrowserBackedTest(file: string): Promise<boolean> {
  try {
    const source = await fs.readFile(file, 'utf8');
    return /\bbrowserTest\b/.test(source);
  } catch {
    // Unreadable here means bun test will fail on it in a moment and say so
    // properly. Treating it as ordinary keeps that the reported failure.
    return false;
  }
}

/** Splits a file list into [browserBacked, rest], preserving order. */
async function partitionBrowserBacked(
  files: string[],
): Promise<[string[], string[]]> {
  const flags = await Promise.all(files.map(isBrowserBackedTest));
  const browserBacked = files.filter((_, index) => flags[index]);
  const rest = files.filter((_, index) => !flags[index]);
  return [browserBacked, rest];
}

/**
 * Guard against the failure mode this layout exists to prevent: a test file
 * dropped straight into `tests/` belongs to no category, so no profile would
 * ever select it and it would never run.
 */
async function assertNoUncategorizedTests(): Promise<void> {
  const entries = await fs.readdir(TEST_DIR, { withFileTypes: true });
  const stray = entries
    .filter((entry) => entry.isFile() && TEST_FILE_PATTERN.test(entry.name))
    .map((entry) => `tests/${entry.name}`);

  if (stray.length > 0) {
    throw new Error(
      `Test files must live in a category folder (${CATEGORIES.join(', ')}), ` +
        `otherwise no profile will run them. Uncategorized:\n` +
        stray.map((file) => `  - ${file}`).join('\n'),
    );
  }
}

// Dev runs stop at the first failing file for fast feedback, which hides the
// rest of a broken suite (an agent then needs a second run per failure).
// `--no-bail` / STIMS_NO_BAIL=1 opts out for a full failure list.
const NO_BAIL =
  process.argv.includes('--no-bail') || process.env.STIMS_NO_BAIL === '1';

/** The value after `flag` in argv, read at command-build time like NO_BAIL. */
function flagValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

// test:budget lowers this to find tests leaning on bun's 5s default.
const TIMEOUT_MS = flagValue('--timeout');
const JUNIT_DIR = flagValue('--junit-dir');
const COST_DIR = flagValue('--cost-dir');
const COST_RECORDER = path.resolve(
  import.meta.dirname,
  'test-cost-recorder.ts',
);
// The recorder reads its directory from bun test's environment. Bun.spawn
// passes the environment the process started with, not later writes to
// process.env, so the variable goes to each spawn explicitly.
const COST_ENV = COST_DIR
  ? { ...process.env, STIMS_TEST_COST_DIR: path.resolve(COST_DIR) }
  : undefined;
/** One report per bun invocation: the serial pass runs one per file. */
let junitReports = 0;
const nextJunitReport = () => {
  junitReports += 1;
  return junitReports;
};

type ParsedArgs = {
  profile: string;
  watch: boolean;
  changed: boolean;
  base?: string;
  explicitFiles: string[];
};

export function parseArgs(argv: string[]): ParsedArgs {
  let profile: string | undefined;
  let watch = false;
  let changed = false;
  let base: string | undefined;
  const explicitFiles: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') continue;

    if (arg === '--watch') {
      watch = true;
      continue;
    }

    if (arg === '--changed') {
      changed = true;
      continue;
    }

    // Read at command-build time (see NO_BAIL); consumed here so it is not
    // mistaken for a test file path.
    if (arg === '--no-bail') continue;
    if (arg === '--timeout' || arg === '--junit-dir' || arg === '--cost-dir') {
      index += 1;
      continue;
    }

    if (arg === '--base') {
      base = argv[index + 1];
      if (!base) throw new Error('--base needs a branch or commit.');
      changed = true;
      index += 1;
      continue;
    }

    if (arg === '--profile') {
      profile = argv[index + 1] ?? profile;
      index += 1;
      continue;
    }

    explicitFiles.push(arg);
  }

  // Every doc, and the `bun run help` line above, says a bare `bun run test`
  // is unit + compat. It used to fall through to `all`, so the command people
  // ran for a quick check also ran corpus and the serial browser e2e passes:
  // minutes instead of seconds, and failures when Chromium was missing.
  // `all` is one `--profile` away, and `check:all` asks for it by name.
  return {
    profile: profile ?? 'fast',
    watch,
    changed,
    ...(base ? { base } : {}),
    explicitFiles,
  };
}

function resolveProfileCategories(profile: string): Category[] {
  const categories = PROFILES[profile];
  if (categories) {
    return categories;
  }

  throw new Error(
    `Unknown test profile "${profile}". Expected one of: ${Object.keys(PROFILES)
      .concat('integration')
      .join(', ')}.`,
  );
}

function buildBunTestCmd({
  files,
  watch,
  changed,
  parallel,
  maxConcurrency,
  bail,
}: {
  files: string[];
  watch: boolean;
  /** `true` for uncommitted changes, or the commit to compare against. */
  changed?: boolean | string;
  parallel?: number | true;
  maxConcurrency?: number;
  bail?: boolean;
}): string[] {
  // Dev feedback stops at the first failing test file; CI keeps running so a
  // single failure cannot mask the rest of a suite. `--bail` is inert under
  // `--watch`, which must keep running after a failure.
  const bailEnabled = (bail ?? true) && !watch && !process.env.CI && !NO_BAIL;

  return [
    'bun',
    'test',
    '--preload=./tests/setup.ts',
    ...(COST_DIR ? [`--preload=${COST_RECORDER}`] : []),
    ...(watch ? ['--watch'] : []),
    ...(typeof changed === 'string'
      ? [`--changed=${changed}`]
      : changed
        ? ['--changed']
        : []),
    ...(bailEnabled ? ['--bail'] : []),
    ...(parallel === true
      ? ['--parallel']
      : typeof parallel === 'number'
        ? [`--parallel=${parallel}`]
        : []),
    ...(typeof maxConcurrency === 'number'
      ? [`--max-concurrency=${maxConcurrency}`]
      : []),
    ...(TIMEOUT_MS ? [`--timeout=${TIMEOUT_MS}`] : []),
    ...(JUNIT_DIR
      ? [
          '--reporter=junit',
          `--reporter-outfile=${path.join(JUNIT_DIR, `${nextJunitReport()}.xml`)}`,
        ]
      : []),
    ...files,
  ];
}

async function runBunTest(options: {
  files: string[];
  watch: boolean;
  changed?: boolean | string;
  parallel?: number | true;
  maxConcurrency?: number;
}) {
  const proc = Bun.spawn({
    cmd: buildBunTestCmd(options),
    cwd: process.cwd(),
    env: COST_ENV,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });

  return proc.exited;
}

/**
 * `bun test` executes files sequentially inside a single process, so the fast
 * suite would otherwise pin to one core. `--parallel` (Bun 1.3.13+) fans test
 * files out across worker processes with work stealing and per-file atomic
 * output — replacing the byte-weighted shard packer and its hand-maintained
 * per-file weight table that this script used to carry. Override the worker
 * count with STIMS_TEST_SHARDS=n (n=1 restores single-process behavior);
 * unset, bun sizes the pool to the machine's CPU count.
 */
function resolveParallelism(): number | true {
  const requested = Number.parseInt(process.env.STIMS_TEST_SHARDS ?? '', 10);
  if (Number.isFinite(requested) && requested > 0) return requested;
  return true;
}

/**
 * The worker pool for a hand-picked or `--changed` set of files, which gives
 * each file its own globals, as the profiles do. Watch mode can only drive one
 * process, and STIMS_TEST_SHARDS=1 still means a single process everywhere.
 */
function isolatedParallelism(watch: boolean): number | true | undefined {
  const parallel = resolveParallelism();
  return watch || parallel === 1 ? undefined : parallel;
}

/**
 * Browser-backed categories run each file in its own `bun test` process:
 * these suites hold WebGL contexts and dev-server connections that the
 * runner does not release until the process exits, and accumulating them in
 * one process starves small machines and hangs later tests.
 *
 * On CI's 2-core runner the files must also run one at a time or they starve
 * each other. A developer machine has the CPU and GPU to overlap a few — and
 * every e2e file owns a unique dev-server port (`check:e2e-ports`), so they
 * don't collide.
 * Default is 2, not more: these suites carry 5–45s timeout budgets that
 * start flaking when the machine is also running other sessions' browser
 * work. STIMS_E2E_CONCURRENCY overrides (1 restores strictly serial runs).
 */
const SERIAL_FILE_CONCURRENCY = process.env.CI
  ? 1
  : Math.max(
      1,
      Number.parseInt(process.env.STIMS_E2E_CONCURRENCY ?? '', 10) || 2,
    );

async function runSerialCategory(files: string[]): Promise<number> {
  const concurrency = Math.min(SERIAL_FILE_CONCURRENCY, files.length);

  if (concurrency <= 1) {
    for (const file of files) {
      const exitCode = await runBunTest({
        files: [file],
        watch: false,
        maxConcurrency: 1,
      });
      if (exitCode !== 0) return exitCode;
    }
    return 0;
  }

  const queue = [...files];
  const active = new Set<ReturnType<typeof Bun.spawn>>();
  // If we die (Ctrl-C, or the quality gate killing us on a sibling step's
  // failure), the child processes must die too — otherwise they keep running
  // detached and invisible, silently burning CPU.
  const killActive = () => {
    for (const proc of active) proc.kill();
  };
  process.once('SIGINT', killActive);
  process.once('SIGTERM', killActive);

  let worstExitCode = 0;
  try {
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (;;) {
          const file = queue.shift();
          if (!file) return;

          const proc = Bun.spawn({
            cmd: buildBunTestCmd({
              files: [file],
              watch: false,
              maxConcurrency: 1,
            }),
            cwd: process.cwd(),
            env: COST_ENV,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          });
          active.add(proc);
          const [exitCode, stdout, stderr] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ]);
          active.delete(proc);

          console.log(
            `\n==> ${file} ${exitCode === 0 ? 'passed' : `FAILED (exit ${exitCode})`}`,
          );
          if (stdout.trim()) console.log(stdout.trim());
          if (stderr.trim()) console.error(stderr.trim());
          if (exitCode !== 0) {
            worstExitCode = worstExitCode || exitCode;
          }
        }
      }),
    );
  } finally {
    process.off('SIGINT', killActive);
    process.off('SIGTERM', killActive);
  }

  return worstExitCode;
}

/**
 * Files changed in the working tree (modified + untracked), and since `base`
 * when given, relative to the repository root. Used by `--changed` to
 * distinguish "nothing changed" from "changed, but no test depends on it".
 */
export async function listChangedFiles(base?: string): Promise<string[]> {
  const run = async (cmd: string[]): Promise<string> => {
    try {
      const proc = Bun.spawn({
        cmd,
        cwd: process.cwd(),
        stdout: 'pipe',
        stderr: 'ignore',
      });
      return await new Response(proc.stdout).text();
    } catch {
      return '';
    }
  };

  const tracked = await run(['git', 'diff', '--name-only', base ?? 'HEAD']);
  const untracked = await run([
    'git',
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);

  const files = [...tracked.split('\n'), ...untracked.split('\n')]
    .map((line) => line.trim())
    .filter(Boolean);

  return [...new Set(files)];
}

export const getChangedFiles = listChangedFiles;
export const changedFiles = listChangedFiles;
export const getGitChangedFiles = listChangedFiles;

async function mergeBase(ref: string): Promise<string> {
  const proc = Bun.spawnSync(['git', 'merge-base', 'HEAD', ref]);
  if (proc.exitCode !== 0) {
    throw new Error(`--base ${ref}: ${proc.stderr.toString().trim()}`);
  }
  return proc.stdout.toString().trim();
}

async function main() {
  const { profile, watch, changed, base, explicitFiles } = parseArgs(
    process.argv.slice(2),
  );
  const changedSince = base ? await mergeBase(base) : undefined;

  if (explicitFiles.length > 0) {
    process.exit(
      await runBunTest({
        files: explicitFiles,
        watch,
        changed: changedSince ?? changed,
        parallel: isolatedParallelism(watch),
      }),
    );
  }

  await assertNoUncategorizedTests();

  // `integration` stays a single-file profile: CI runs it as its own job.
  if (profile === 'integration') {
    process.exit(
      await runBunTest({
        files: [INTEGRATION_TEST],
        watch,
        changed,
        maxConcurrency: 1,
      }),
    );
  }

  // `--changed` hands the profile's file list to a single `bun test --changed`
  // pass, which builds the import graph and keeps only files transitively
  // affected by uncommitted git changes. The pass still uses bun's worker
  // pool: a change to a shared module selects hundreds of files, and in one
  // process a single leak or timeout then failed every file after it.
  if (changed) {
    const changedFiles = await listChangedFiles(changedSince);
    if (changedFiles.length === 0) {
      console.log('--changed: no changed files, nothing to run');
      process.exit(0);
    }

    const categories = resolveProfileCategories(profile);
    const files = (await Promise.all(categories.map(listCategoryFiles))).flat();

    const exitCode = await runBunTest({
      files,
      watch,
      changed: changedSince ?? true,
      parallel: isolatedParallelism(watch),
    });
    // Bun counts the tests a change reaches, never the files none of them do,
    // so a run that passed (or found nothing to run) names those itself.
    const untested = describeUntested(await findUntestedChanges(changedFiles));
    if (untested) console.log(`\n${untested}`);
    process.exit(exitCode);
  }

  const categories = resolveProfileCategories(profile);

  const parallel = categories.filter((c) => !CATEGORY_TRAITS[c].serial);
  const serial = categories.filter((c) => CATEGORY_TRAITS[c].serial);

  const [browserBackedParallelFiles, parallelFiles] =
    await partitionBrowserBacked(
      (await Promise.all(parallel.map(listCategoryFiles))).flat(),
    );

  // Watch mode can only drive one bun process, so keep it to a single pass.
  if (watch) {
    const files = (await Promise.all(categories.map(listCategoryFiles))).flat();
    process.exit(await runBunTest({ files, watch, maxConcurrency: 1 }));
  }

  if (parallelFiles.length > 0) {
    const parallel = resolveParallelism();
    const exitCode = await runBunTest({
      files: parallelFiles,
      watch: false,
      // n=1 keeps the documented escape hatch: a plain in-process run with
      // unbuffered output, no worker pool.
      ...(parallel === 1 ? {} : { parallel }),
    });
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
  }

  // Browser-backed files from otherwise-parallel categories get the serial
  // treatment their contention needs: one process each, and only once the
  // parallel pass has released its CPU.
  if (browserBackedParallelFiles.length > 0) {
    const exitCode = await runSerialCategory(browserBackedParallelFiles);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
  }

  for (const category of serial) {
    const files = await listCategoryFiles(category);
    if (files.length === 0) continue;

    const exitCode = await runSerialCategory(files);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
  }

  process.exit(0);
}

if (import.meta.main) await main();
