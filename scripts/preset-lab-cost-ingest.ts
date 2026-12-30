/**
 * Turns timed runs into the per-preset frame costs
 * (`src/data/preset-frame-cost.json`) and the list of presets that autoplay
 * and shuffle skip on weak devices (`src/data/weak-device-skips.json`).
 *
 * Two kinds of run, both on WebGL at quality step 6, the lowest the adaptive
 * controller goes to, with the Battery saver preset a low-tier device starts
 * on:
 *
 *   script    main-thread milliseconds a frame on a fast machine. Script speed
 *             scales with the processor, so one fast machine can stand in for
 *             a slow one.
 *   drawing   milliseconds until a frame's pixels are done, drawn in software
 *             with no graphics card. A fast card can't stand in for a slow
 *             one: on an M1 Max every preset took about the same time.
 *
 * A results file has a line per reading, tab-separated: the kind, the preset
 * id, then milliseconds a frame. Further columns are ignored, and so are lines
 * of any other kind. The lowest reading of a preset counts, because other work
 * on the machine only ever adds time.
 *
 * How the runs were made, and what the limits assume, is in
 * docs/RUNTIME_PERFORMANCE.md under "Every preset at the lowest quality".
 *
 * Usage:
 *   bun run lab:cost-ingest -- --results <file> --kind script|drawing \
 *       --machine <label> --measured-at <YYYY-MM-DD>
 *   bun run check:preset-cost     # both files are valid and agree
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBrowsablePresets } from './preset-catalogs.ts';

const DATA_DIR = join(import.meta.dir, '..', 'src', 'data');
export const PRESET_FRAME_COST_PATH = join(DATA_DIR, 'preset-frame-cost.json');
export const WEAK_DEVICE_SKIPS_PATH = join(DATA_DIR, 'weak-device-skips.json');

const KINDS = ['script', 'drawing'] as const;
type CostKind = (typeof KINDS)[number];

/** What the controller asks for when even its last step misses the budget. */
const WEAK_DEVICE_FRAME_MS = 1000 / 30;

/**
 * How much slower a cheap phone runs script than the M1 Max that timed it.
 * Lighthouse's CPU benchmark gives that Mac 3120 and Chrome's low-tier phone
 * 264.
 */
const CHEAP_PHONE_SLOWDOWN = 3120 / 264;

/**
 * A preset over either limit can't reach 30 frames a second on a weak device,
 * even at the lowest quality. Drawing needs no conversion: a machine that
 * draws in software is in the low tier itself (core/gpu-name.ts).
 */
export const FRAME_COST_LIMITS_MS: Record<CostKind, number> = {
  script: Number((WEAK_DEVICE_FRAME_MS / CHEAP_PHONE_SLOWDOWN).toFixed(2)),
  drawing: Number(WEAK_DEVICE_FRAME_MS.toFixed(2)),
};

interface CostRun {
  /** What did the timing, such as 'Apple M1 Max, Chrome 159'. */
  machine: string;
  /** YYYY-MM-DD. */
  measuredAt: string;
}

export interface PresetFrameCosts {
  version: 2;
  runs: Record<CostKind, CostRun>;
  /** Milliseconds a frame by preset id: script, then drawing. Null is untimed. */
  presets: Record<string, [script: number | null, drawing: number | null]>;
}

const isMs = (value: unknown) =>
  value === null ||
  (typeof value === 'number' && Number.isFinite(value) && value > 0);

/** Throws on anything the ingest would not have written. */
export function parsePresetFrameCosts(raw: unknown): PresetFrameCosts {
  const costs = raw as PresetFrameCosts;
  if (costs?.version !== 2) {
    throw new Error(`Unsupported frame-cost version ${costs?.version}.`);
  }
  for (const kind of KINDS) {
    const run = costs.runs?.[kind];
    if (!run?.machine || !/^\d{4}-\d{2}-\d{2}$/u.test(run.measuredAt)) {
      throw new Error(`The ${kind} run needs a machine and a YYYY-MM-DD date.`);
    }
  }
  for (const [id, entry] of Object.entries(costs.presets ?? {})) {
    if (!Array.isArray(entry) || entry.length !== 2 || !entry.every(isMs)) {
      throw new Error(`"${id}" needs two positive times, or null for untimed.`);
    }
  }
  return costs;
}

/** The lowest reading of one kind for each preset in a results file. */
export function readLowestReadings(text: string, kind: CostKind) {
  const lowest = new Map<string, number>();
  for (const line of text.split('\n')) {
    const [lineKind, id, ms] = line.split('\t');
    const value = Number(ms);
    if (lineKind !== kind || !id || !(value > 0)) continue;
    lowest.set(id, Math.min(value, lowest.get(id) ?? value));
  }
  return lowest;
}

/** Puts one run's readings in, leaving the other kind's as they were. */
export function mergeRun(
  costs: PresetFrameCosts,
  kind: CostKind,
  run: CostRun,
  readings: ReadonlyMap<string, number>,
  browsableIds: ReadonlySet<string>,
): PresetFrameCosts {
  const column = KINDS.indexOf(kind);
  const presets: PresetFrameCosts['presets'] = {};
  for (const id of [...browsableIds].sort()) {
    const entry = [
      ...(costs.presets[id] ?? [null, null]),
    ] as PresetFrameCosts['presets'][string];
    const reading = readings.get(id);
    if (reading !== undefined) entry[column] = Number(reading.toFixed(2));
    if (entry.some((ms) => ms !== null)) presets[id] = entry;
  }
  return { version: 2, runs: { ...costs.runs, [kind]: run }, presets };
}

/** The presets over either limit, in id order. */
export function weakDeviceSkips(costs: PresetFrameCosts): string[] {
  return Object.entries(costs.presets)
    .filter(
      ([, [script, drawing]]) =>
        (script ?? 0) > FRAME_COST_LIMITS_MS.script ||
        (drawing ?? 0) > FRAME_COST_LIMITS_MS.drawing,
    )
    .map(([id]) => id)
    .sort();
}

/** One preset a line, so a new run reads as a list of changes. */
export function serializePresetFrameCosts(costs: PresetFrameCosts): string {
  const lines = Object.entries(costs.presets).map(
    ([id, entry]) =>
      `    ${JSON.stringify(id)}: [${entry.map((ms) => JSON.stringify(ms)).join(', ')}]`,
  );
  const runs = KINDS.map(
    (kind) =>
      `    ${JSON.stringify(kind)}: ${JSON.stringify(costs.runs[kind])}`,
  );
  return `{\n  "version": 2,\n  "runs": {\n${runs.join(',\n')}\n  },\n  "presets": {\n${lines.join(',\n')}\n  }\n}\n`;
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
    costs = mergeRun(
      costs,
      'script',
      costs.runs.script,
      new Map(),
      browsableIds,
    );
  } else {
    const kind = KINDS.find((entry) => entry === option('kind'));
    if (!kind) throw new Error(`--kind is one of ${KINDS.join(', ')}.`);
    costs = mergeRun(
      costs,
      kind,
      { machine: option('machine'), measuredAt: option('measured-at') },
      readLowestReadings(readFileSync(option('results'), 'utf8'), kind),
      browsableIds,
    );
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
