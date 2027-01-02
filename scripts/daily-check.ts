/**
 * Tests Stims on the owner's Mac for at most five minutes a day: presets on WebGPU for blank pictures and flashing, and how smoothly presets switch.
 *
 *   bun run daily-check on                 # approve this commit, start the daily job
 *   bun run daily-check off                # stop it
 *   bun run daily-check run                # do today's check now
 *   bun run daily-check run --ids=a,b      # test these presets, record nothing
 *   bun run daily-check status             # what it has found so far
 *   bun run daily-check queue a b --why="…"  # test these first, once approved
 *   bun run daily-check approve            # move it to the commit you are on
 *
 * It runs a copy of Stims that `approve` built, never the working checkout
 * and never whatever is newest on main. Everything it keeps is in one folder
 * under ~/Library/Application Support. docs/DAILY_CHECK.md explains the
 * rules; the parts are daily-check-{state,queue,browser,issue,mac}.ts.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { cpus, homedir, loadavg } from 'node:os';
import { basename, join } from 'node:path';
import type { FlashRiskLevel } from 'flash-guard';
import {
  CANARY,
  createPresetTester,
  openCheckBrowser,
  SOFTWARE,
  timeSmoothness,
} from './daily-check-browser.ts';
import { ghRunner, renderIssue, syncIssue } from './daily-check-issue.ts';
import {
  BACK_AT_THE_MAC_MS,
  jobIsOn,
  readMoment,
  reasonToWait,
  stayAwake,
  touchedWithin,
  turnJobOff,
  turnJobOn,
} from './daily-check-mac.ts';
import { addToQueue, readQueue, writeQueue } from './daily-check-queue.ts';
import {
  DAILY_BUDGET_MS,
  type DailyState,
  dayOf,
  emptyState,
  looksLikeMachineTrouble,
  MIN_START_MS,
  median,
  type PresetResult,
  planBatch,
  recordCanary,
  recordPreset,
  recordQueued,
  recordSmoothness,
  remainingMs,
  startDay,
} from './daily-check-state.ts';

const ROOT = join(import.meta.dir, '..');
const HOME =
  process.env.STIMS_DAILY_HOME ??
  join(homedir(), 'Library', 'Application Support', 'Stims daily check');
const CURRENT = join(HOME, 'current');
const STATE = join(HOME, 'state.json');
const RESULTS = join(HOME, 'results.jsonl');
const LOG = join(HOME, 'log.txt');
const LOCK = join(HOME, 'running.pid');
const ON_MAC = process.platform === 'darwin';
/** Time kept back to close the browser and update the issue. */
const WRAP_UP_MS = 15_000;
/** Above this load per core, timings would measure something else. */
const BUSY_LOAD = 0.5;

function loadState(): DailyState {
  if (!existsSync(STATE)) return emptyState();
  return {
    ...emptyState(),
    ...(JSON.parse(readFileSync(STATE, 'utf8')) as DailyState),
  };
}

function saveState(state: DailyState): void {
  // Written beside and moved into place, so a crash can't leave half a file.
  writeFileSync(`${STATE}.new`, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(`${STATE}.new`, STATE);
}

/** The commit a version folder was built from: its own name. */
const commitOf = (folder: string) => basename(realpathSync(folder));
const approvedCommit = () => (existsSync(CURRENT) ? commitOf(CURRENT) : null);

function catalog(): Map<string, FlashRiskLevel> {
  const { presets } = JSON.parse(
    readFileSync(join(ROOT, 'public/milkdrop-presets/catalog.json'), 'utf8'),
  ) as {
    presets: Array<{
      id: string;
      sensoryProfile?: { flashRiskLevel?: FlashRiskLevel };
    }>;
  };
  return new Map(
    presets.map((p) => [p.id, p.sensoryProfile?.flashRiskLevel ?? 'unknown']),
  );
}

function takeLock(): boolean {
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      // Left behind by a run that was killed.
    }
  }
  writeFileSync(LOCK, String(process.pid));
  return true;
}

const lineFor = (r: PresetResult) =>
  `${r.id}: ${r.outcome}, flashing ${r.flash} (catalog: ${r.catalogFlash}), ${r.ms} ms${r.note ? ` (${r.note})` : ''}`;

/** `run --ids=`: the same tests, printed and not recorded. */
async function testByName(ids: string[]): Promise<boolean> {
  const levels = catalog();
  const unknown = ids.filter((id) => !levels.has(id));
  if (unknown.length) throw new Error(`Not presets: ${unknown.join(', ')}`);
  const lab = await openCheckBrowser();
  const tester = createPresetTester(lab);
  try {
    console.log(`Graphics card: ${lab.gpu}`);
    let allDraw = true;
    for (const id of ids) {
      const result = await tester.test(id, levels.get(id) ?? 'unknown');
      if (result.outcome !== 'draws') allDraw = false;
      console.log(lineFor(result));
    }
    return allDraw;
  } finally {
    await tester.close();
    await lab.close();
  }
}

/** One go at today's check, inside today's remaining time. */
async function runCheck({ scheduled }: { scheduled: boolean }): Promise<void> {
  const state = loadState();
  const day = dayOf(new Date());
  startDay(state, day);
  // By hand is an explicit ask, so it gets its own five minutes.
  const budget = scheduled ? remainingMs(state) : DAILY_BUDGET_MS;
  if (budget < MIN_START_MS) return;
  if (scheduled) {
    const reason = reasonToWait(readMoment());
    if (reason) {
      if (state.lastSkip?.reason !== reason) {
        state.lastSkip = { at: new Date().toISOString(), reason };
        saveState(state);
      }
      return;
    }
  }
  if (!takeLock()) {
    if (!scheduled) console.log('The check is already running.');
    return;
  }
  const commit = commitOf(ROOT);
  const levels = catalog();
  const queued = readQueue(ROOT).map((entry) => entry.id);
  const started = performance.now();
  const spentBefore = state.day.spentMs;
  const elapsed = () => performance.now() - started;
  const left = () => budget - WRAP_UP_MS - elapsed();
  const save = () => {
    state.day.spentMs = Math.round(spentBefore + elapsed());
    saveState(state);
  };
  const say = (line: string) =>
    console.log(`${new Date().toISOString()} ${line}`);
  let gpu = state.smoothness.at(-1)?.gpu ?? 'unknown';
  const results: PresetResult[] = [];
  let testing: string | null = null;
  /** Stuck, or took Chrome down: to be tried again first thing tomorrow. */
  const unfinished = (id: string): PresetResult => ({
    id,
    outcome: 'no-load',
    flash: 'unknown',
    catalogFlash: levels.get(id) ?? 'unknown',
    ms: 0,
  });
  let recorded = false;
  const record = () => {
    if (recorded) return true;
    recorded = true;
    if (looksLikeMachineTrouble(results)) return false;
    for (const result of results) {
      recordPreset(state, result, day, commit);
      if (queued.includes(result.id)) recordQueued(state, result.id, commit);
      appendFileSync(
        RESULTS,
        `${JSON.stringify({ day, commit, gpu, ...result })}\n`,
      );
    }
    // A new version's retests come first, so any progress covers them.
    if (results.length > 0) state.retestedOn = commit;
    return true;
  };
  /** The hard stop, whatever is stuck. Playwright takes Chrome down too. */
  const hardStop = setTimeout(() => {
    say(`Out of time${testing ? ` while testing ${testing}` : ''}; stopping`);
    if (testing) results.push(unfinished(testing));
    record();
    state.lastRun = {
      at: new Date().toISOString(),
      summary: `${results.length} presets tested, then stopped at the time limit`,
    };
    save();
    rmSync(LOCK, { force: true });
    process.exit(0);
  }, budget);
  if (ON_MAC) stayAwake();

  let summary = '';
  let lab: Awaited<ReturnType<typeof openCheckBrowser>> | null = null;
  let canaryTried = false;
  try {
    lab = await openCheckBrowser();
    gpu = lab.gpu;
    say(`Stims ${commit.slice(0, 8)} on ${lab.gpu}`);
    let tester = createPresetTester(lab);
    const canary = await tester.test(CANARY, levels.get(CANARY) ?? 'unknown');
    canaryTried = true;
    recordCanary(state, canary.outcome === 'draws', day, commit);
    if (canary.outcome !== 'draws') {
      summary = `${CANARY} did not draw (${canary.outcome}), so nothing else was tested`;
    } else {
      if (!state.day.smoothnessDone) {
        /** Neither part should share a graphics card with the other's leftovers. */
        const freshBrowser = async () => {
          await lab?.close();
          lab = await openCheckBrowser();
          return lab;
        };
        const load = (loadavg()[0] ?? 0) / cpus().length;
        if (load > BUSY_LOAD && !SOFTWARE) {
          say(`Mac is busy (load ${load.toFixed(2)} per core): no timing`);
        } else {
          try {
            const from = elapsed();
            const timing = await timeSmoothness(await freshBrowser());
            if (scheduled && touchedWithin(elapsed() - from)) {
              throw new Error('somebody used the Mac meanwhile');
            }
            recordSmoothness(state, { day, commit, ...timing });
            state.day.smoothnessDone = true;
            say(`Smoothness: ${JSON.stringify(timing)}`);
          } catch (error) {
            say(
              `Could not time it: ${(error as Error).message.split('\n')[0]}`,
            );
          }
        }
        tester = createPresetTester(await freshBrowser());
        save();
      }

      let stopped = 'out of time for today';
      let slowest = 10_000;
      const batch = planBatch(state, [...levels.keys()], day, commit, queued);
      for (const id of batch) {
        if (left() < slowest * 2) break;
        if (scheduled && touchedWithin(BACK_AT_THE_MAC_MS)) {
          stopped = 'the Mac is in use again';
          break;
        }
        testing = id;
        const result = await tester
          .test(id, levels.get(id) ?? 'unknown')
          .catch((error: Error) => {
            stopped = error.message;
            return null;
          });
        testing = null;
        if (!result) {
          results.push(unfinished(id));
          break;
        }
        results.push(result);
        // Retests of failures take longest and are rare; plan for ordinary ones.
        if (result.outcome === 'draws') slowest = Math.max(slowest, result.ms);
        say(lineFor(result));
      }
      await tester.close();
      summary = record()
        ? `${results.length} presets tested, then ${stopped}`
        : `${results.length} presets tested, but so many failed at once that the results were thrown away`;
    }
  } catch (error) {
    // Chrome gone, or no longer offering WebGPU: as bad as drawing nothing.
    if (!canaryTried) recordCanary(state, false, day, commit);
    summary = `could not run: ${(error as Error).message.split('\n')[0]}`;
  } finally {
    await lab?.close();
  }
  state.lastSkip = null;
  state.lastRun = { at: new Date().toISOString(), summary };
  save();
  say(summary);
  try {
    say(await report(state, gpu, day));
  } catch (error) {
    say(
      `Could not reach GitHub, will try next time: ${(error as Error).message}`,
    );
  }
  save();
  clearTimeout(hardStop);
  rmSync(LOCK, { force: true });
}

async function report(
  state: DailyState,
  gpu: string,
  day: string,
): Promise<string> {
  if (process.env.STIMS_DAILY_NO_POST === '1' || !ON_MAC) {
    const problems = Object.values(state.problems);
    if (problems.length === 0) return 'nothing to report';
    const { title, body } = renderIssue(problems, gpu);
    return `would post (posting is off):\n${title}\n\n${body}`;
  }
  return syncIssue(state, { gh: ghRunner(), gpu, day });
}

function step(title: string, command: string[], cwd: string): void {
  console.log(`\n${title}\n  ${command.join(' ')}`);
  const { exitCode } = Bun.spawnSync(command, {
    cwd,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, STIMS_SKIP_POSTINSTALL_BUILD: '1' },
  });
  if (exitCode !== 0) throw new Error(`${command[0]} exited with ${exitCode}`);
}

/**
 * Makes `ref` (default: the commit checked out here) the version the daily
 * job runs: a clean copy of that commit with its locked packages, built, and
 * shown to draw before it takes over from the last one.
 */
function approve(ref = 'HEAD'): void {
  const git = Bun.spawnSync(
    ['git', 'rev-parse', '--verify', `${ref}^{commit}`],
    {
      cwd: ROOT,
    },
  );
  const commit = git.stdout.toString().trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(
      `No such commit here: ${ref}. Run this in your Stims checkout.`,
    );
  }
  if (approvedCommit() === commit) {
    console.log(`Already on ${commit.slice(0, 8)}.`);
    return;
  }
  if (!takeLock()) throw new Error('A check is running; try again after it.');
  const versions = join(HOME, 'versions');
  const target = join(versions, commit);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  try {
    const archive = join(HOME, 'copy.tar');
    step(
      `Copying Stims ${commit.slice(0, 8)}`,
      ['git', 'archive', '--format=tar', '-o', archive, commit],
      ROOT,
    );
    step('Unpacking it', ['tar', '-xf', archive, '-C', target], HOME);
    rmSync(archive, { force: true });
    const script = join(target, 'scripts', 'daily-check.ts');
    if (!existsSync(script)) {
      throw new Error('That commit is older than the daily check.');
    }
    step(
      'Installing its locked packages, without running their install scripts',
      [process.execPath, 'install', '--frozen-lockfile', '--ignore-scripts'],
      target,
    );
    step('Building the site', [process.execPath, 'run', 'build'], target);
    step(
      'Checking that it draws',
      [
        process.execPath,
        'run',
        script,
        'run',
        `--ids=${CANARY}`,
        '--must-draw',
      ],
      target,
    );
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    rmSync(LOCK, { force: true });
    throw error;
  }
  rmSync(`${CURRENT}.new`, { force: true });
  symlinkSync(target, `${CURRENT}.new`);
  renameSync(`${CURRENT}.new`, CURRENT);
  for (const old of readdirSync(versions)) {
    if (old !== commit) {
      rmSync(join(versions, old), { recursive: true, force: true });
    }
  }
  rmSync(LOCK, { force: true });
  console.log(
    `\nApproved ${commit.slice(0, 8)}. The daily check runs this version until you approve another.`,
  );
}

function turnOn(): void {
  if (!ON_MAC) throw new Error('The daily job is for macOS.');
  if (!approvedCommit()) approve();
  turnJobOn({ script: join(CURRENT, 'scripts', 'daily-check.ts'), log: LOG });
  const gh = Bun.which('gh');
  const signedIn =
    gh &&
    Bun.spawnSync([gh, 'auth', 'status', '--hostname', 'github.com'], {
      stdout: 'ignore',
      stderr: 'ignore',
    }).exitCode === 0;
  console.log(
    `\nOn, with Stims ${approvedCommit()?.slice(0, 8)}. It looks for a moment every half hour: plugged in, three minutes without input, nothing keeping the display on.`,
  );
  if (!signedIn) {
    console.log(
      'GitHub issues need the gh tool, signed in: brew install gh, then gh auth login. Until then, use bun run daily-check status.',
    );
  }
}

function status(): void {
  const state = loadState();
  const version = approvedCommit();
  const total = catalog().size;
  console.log(`Daily job: ${ON_MAC && jobIsOn() ? 'on' : 'off'}`);
  console.log(`Approved version: ${version?.slice(0, 8) ?? 'none yet'}`);
  console.log(
    `Last run: ${state.lastRun ? `${state.lastRun.at}, ${state.lastRun.summary}` : 'never'}`,
  );
  if (ON_MAC) {
    const reason = reasonToWait(readMoment());
    console.log(`Right now it would ${reason ? `wait: ${reason}` : 'run'}`);
  }
  if (state.lastSkip) {
    console.log(`Waiting since ${state.lastSkip.at}: ${state.lastSkip.reason}`);
  }
  console.log(
    `Presets: ${state.tested.length} of ${total} in round ${state.cycle}`,
  );
  const timing = state.smoothness.at(-1);
  if (timing) {
    console.log(
      `Smoothness on ${timing.day}: longest frame in a switch ${median(timing.switches).toFixed(0)} ms; script per frame ${Object.entries(
        timing.work,
      )
        .map(([id, ms]) => `${id} ${ms} ms`)
        .join(', ')}`,
    );
  }
  const problems = Object.values(state.problems);
  console.log(
    `\nProblems: ${problems.length}${state.issue ? ` (issue #${state.issue.number})` : ''}`,
  );
  for (const p of problems) {
    console.log(`  ${p.kind} ${p.subject}: ${p.detail} (since ${p.since})`);
  }
  const suspects = Object.values(state.suspects);
  if (suspects.length) {
    console.log(`Failed once, to be tested again on another day:`);
    for (const { problem } of suspects) {
      console.log(`  ${problem.kind} ${problem.subject}`);
    }
  }
  const latest = new Map<string, PresetResult>();
  if (existsSync(RESULTS)) {
    for (const line of readFileSync(RESULTS, 'utf8').split('\n')) {
      if (!line) continue;
      const row = JSON.parse(line) as PresetResult;
      latest.set(row.id, row);
    }
  }
  const rows = [...latest.values()];
  // The approved copy's queue: what is queued in this checkout waits for it.
  const queue = version ? readQueue(CURRENT) : [];
  if (queue.length > 0) {
    console.log(`Queued in the approved version: ${queue.length}`);
    for (const { id, why } of queue) {
      const row =
        state.queueTested.commit === version &&
        state.queueTested.ids.includes(id)
          ? latest.get(id)
          : undefined;
      console.log(`  ${row ? lineFor(row) : `${id}: waiting`} (${why})`);
    }
  }
  const list = (title: string, found: PresetResult[]) => {
    if (found.length === 0) return;
    console.log(`${title}: ${found.length}`);
    for (const { id } of found) console.log(`  ${id}`);
  };
  list(
    'Blank on WebGPU and WebGL alike (not reported)',
    rows.filter((r) => r.outcome === 'blank-both'),
  );
  list(
    'Flash over the limit and have no rating yet (not reported)',
    rows.filter((r) => r.flash === 'high' && r.catalogFlash === 'unknown'),
  );
  console.log(`\nEverything it keeps: ${HOME}`);
}

const USAGE =
  'Usage: bun run daily-check on | off | run [--ids=a,b] | status | approve [commit] | queue [preset…] --why="…"';

/** Edits this checkout's queue, which reaches the Mac when its commit is approved. */
function queuePresets(args: string[]): void {
  const flag = args.find((a) => a.startsWith('--why='));
  const ids = args.filter((a) => !a.startsWith('--'));
  let queue = readQueue(ROOT);
  if (ids.length > 0) {
    queue = addToQueue(
      queue,
      ids,
      flag?.slice('--why='.length) ?? '',
      new Set(catalog().keys()),
    );
    writeQueue(ROOT, queue);
    console.log(
      'Commit scripts/daily-check-queue.json with the change. The Mac tests these first once the owner approves a version that has them.',
    );
  }
  for (const { id, why } of queue) console.log(`  ${id} (${why})`);
  if (queue.length === 0) console.log('Nothing is queued.');
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const ids = rest
    .find((a) => a.startsWith('--ids='))
    ?.slice('--ids='.length)
    .split(',')
    .filter(Boolean);
  if (command === 'queue') {
    queuePresets(rest);
    return 0;
  }
  mkdirSync(HOME, { recursive: true });
  switch (command) {
    case 'on':
      turnOn();
      return 0;
    case 'off':
      if (ON_MAC) turnJobOff();
      console.log(
        `Off. What it found is still in ${HOME}; delete that folder to remove everything.`,
      );
      return 0;
    case 'approve':
      approve(rest[0]);
      return 0;
    case 'status':
      status();
      return 0;
    case 'run':
    case 'scheduled': {
      // From a checkout, hand over to the approved copy.
      const here = realpathSync(ROOT);
      if (!here.startsWith(join(realpathSync(HOME), 'versions'))) {
        if (!approvedCommit()) {
          console.error('No approved version yet: bun run daily-check approve');
          return 1;
        }
        const { exitCode } = Bun.spawnSync(
          [
            process.execPath,
            'run',
            join(CURRENT, 'scripts/daily-check.ts'),
            ...argv,
          ],
          { stdio: ['ignore', 'inherit', 'inherit'] },
        );
        return exitCode ?? 1;
      }
      if (ids) {
        const allDraw = await testByName(ids);
        return allDraw || !rest.includes('--must-draw') ? 0 : 1;
      }
      if (existsSync(LOG) && statSync(LOG).size > 1_000_000) truncateSync(LOG);
      await runCheck({ scheduled: command === 'scheduled' });
      return 0;
    }
    default:
      console.log(USAGE);
      return command ? 1 : 0;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error((error as Error).message);
      process.exit(1);
    });
}
