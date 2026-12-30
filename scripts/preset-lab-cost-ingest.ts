/**
 * Turns a timed run into the per-preset frame costs
 * (`src/data/preset-frame-cost.json`) and the list of presets that autoplay
 * and shuffle skip on weak devices (`src/data/weak-device-skips.json`).
 *
 * A cost is main-thread milliseconds a frame, on WebGL at quality step 6, the
 * lowest the adaptive controller goes to, with the Battery saver preset a
 * low-tier device starts on. Script speed scales with the processor, so one
 * fast machine can stand in for a slow one.
 *
 * It says nothing about drawing. A fast graphics card draws every preset in
 * about the same time, and a machine without one times its processor, which
 * AGENTS.md rules out as evidence of speed. Drawing needs a run on a real weak
 * device.
 *
 * A results file has a line per reading, tab-separated: `script`, the preset
 * id, then milliseconds a frame. Further columns are ignored, and so are lines
 * of any other kind. The lowest reading of a preset counts, because other work
 * on the machine only ever adds time.
 *
 * How the run was made, and what the limit assumes, is in
 * docs/RUNTIME_PERFORMANCE.md under "Every preset at the lowest quality".
 *
 * Usage:
 *   bun run lab:cost-ingest -- --results <file> --machine <label> \
 *       --measured-at <YYYY-MM-DD>
 *   bun run lab:cost-ingest -- --prune   # after presets left the catalog
 *   bun run check:preset-cost            # both files are valid and agree
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBrowsablePresets } from './preset-catalogs.ts';

const DATA_DIR = join(import.meta.dir, '..', 'src', 'data');
export const PRESET_FRAME_COST_PATH = join(DATA_DIR, 'preset-frame-cost.json');
export const WEAK_DEVICE_SKIPS_PATH = join(DATA_DIR, 'weak-device-skips.json');

/** What the controller asks for when even its last step misses the budget. */
const WEAK_DEVICE_FRAME_MS = 1000 / 30;

/**
 * How much slower a cheap phone runs script than the M1 Max that timed it.
 * Lighthouse's CPU benchmark gives that Mac 3120 and Chrome's low-tier phone
 * 264.
 */
const CHEAP_PHONE_SLOWDOWN = 3120 / 264;

/**
 * A preset over this on the Mac can't reach 30 frames a second on a cheap
 * phone, even at the lowest quality.
 */
export const SCRIPT_LIMIT_MS = Number(
  (WEAK_DEVICE_FRAME_MS / CHEAP_PHONE_SLOWDOWN).toFixed(2),
);

interface CostRun {
  /** What did the timing, such as 'Apple M1 Max, Chrome 159'. */
  machine: string;
  /** YYYY-MM-DD. */
  measuredAt: string;
}

export interface PresetFrameCosts {
  version: 3;
  run: CostRun;
  /** Milliseconds of script a frame by preset id. */
  presets: Record<string, number>;
}

/** Throws on anything the ingest would not have written. */
export function parsePresetFrameCosts(raw: unknown): PresetFrameCosts {
  const costs = raw as PresetFrameCosts;
  if (costs?.version !== 3) {
    throw new Error(`Unsupported frame-cost version ${costs?.version}.`);
  }
  if (
    !costs.run?.machine ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(costs.run.measuredAt)
  ) {
    throw new Error('The run needs a machine and a YYYY-MM-DD date.');
  }
  for (const [id, ms] of Object.entries(costs.presets ?? {})) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
      throw new Error(`"${id}" needs a positive time.`);
    }
  }
  return costs;
}

/** The lowest script reading for each preset in a results file. */
export function readLowestReadings(text: string) {
  const lowest = new Map<string, number>();
  for (const line of text.split('\n')) {
    const [kind, id, ms] = line.split('\t');
    const value = Number(ms);
    if (kind !== 'script' || !id || !(value > 0)) continue;
    lowest.set(id, Math.min(value, lowest.get(id) ?? value));
  }
  return lowest;
}

/** Puts a run's readings in, and drops presets that left Browse. */
export function mergeRun(
  costs: PresetFrameCosts,
  run: CostRun,
  readings: ReadonlyMap<string, number>,
  browsableIds: ReadonlySet<string>,
): PresetFrameCosts {
  const presets: PresetFrameCosts['presets'] = {};
  for (const id of [...browsableIds].sort()) {
    const ms = readings.get(id) ?? costs.presets[id];
    if (ms !== undefined) presets[id] = Number(ms.toFixed(2));
  }
  return { version: 3, run, presets };
}

/** The presets over the limit, in id order. */
export function weakDeviceSkips(costs: PresetFrameCosts): string[] {
  return Object.entries(costs.presets)
    .filter(([, ms]) => ms > SCRIPT_LIMIT_MS)
    .map(([id]) => id)
    .sort();
}

export function serializePresetFrameCosts(costs: PresetFrameCosts): string {
  return `${JSON.stringify(costs, null, 2)}\n`;
}

export function serializeSkips(ids: readonly string[]): string {
  return `${JSON.stringify(ids, null, 2)}\n`;
}

/** What is wrong with the two committed files, or an empty list. */
export function findCostProblems(
  costsText: string,
  skipsText: string,
  browsableIds: ReadonlySet<string>,
): string[] {
  const costs = parsePresetFrameCosts(JSON.parse(costsText));
  const problems: string[] = [];
  const unknown = Object.keys(costs.presets).filter(
    (id) => !browsableIds.has(id),
  );
  if (unknown.length > 0) {
    problems.push(
      `${unknown.length} preset(s) with a frame cost are not in Browse (first: "${unknown[0]}").`,
    );
  }
  if (serializeSkips(weakDeviceSkips(costs)) !== skipsText) {
    problems.push('weak-device-skips.json does not match the frame costs.');
  }
  return problems;
}

function option(name: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (!value) {
    console.error(`--${name} is missing. See the top of this script.`);
    process.exit(1);
  }
  return value;
}

function main() {
  const browsableIds = new Set(readBrowsablePresets().map(({ id }) => id));
  const costsText = readFileSync(PRESET_FRAME_COST_PATH, 'utf8');

  if (process.argv.includes('--check')) {
    const skipsText = readFileSync(WEAK_DEVICE_SKIPS_PATH, 'utf8');
    const problems = findCostProblems(costsText, skipsText, browsableIds);
    if (problems.length > 0) {
      console.error(
        `${problems.join('\n')}\nRun \`bun run lab:cost-ingest\` (see the top of the script), or \`bun run lab:cost-ingest -- --prune\` after presets left the catalog.`,
      );
      process.exit(1);
    }
    console.log('Preset frame costs and the weak-device skips agree.');
    return;
  }

  let costs = parsePresetFrameCosts(JSON.parse(costsText));
  if (process.argv.includes('--prune')) {
    costs = mergeRun(costs, costs.run, new Map(), browsableIds);
  } else {
    const run = {
      machine: option('machine'),
      measuredAt: option('measured-at'),
    };
    const readings = readLowestReadings(
      readFileSync(option('results'), 'utf8'),
    );
    if (readings.size === 0) {
      throw new Error('The results file has no script times.');
    }
    costs = mergeRun(costs, run, readings, browsableIds);
  }
  const skips = weakDeviceSkips(parsePresetFrameCosts(costs));
  writeFileSync(PRESET_FRAME_COST_PATH, serializePresetFrameCosts(costs));
  writeFileSync(WEAK_DEVICE_SKIPS_PATH, serializeSkips(skips));
  console.log(
    `${Object.keys(costs.presets).length} presets have a frame cost; weak devices skip ${skips.length}.`,
  );
}

if (import.meta.main) {
  main();
}
