/**
 * Merge a photosensitivity audit report into the bundled preset catalogs:
 * catalog.json and the ones in `libraries/`. A preset in two of them gets the
 * same rating in both.
 *
 * scripts/analyze-preset-flash.ts measures presets and writes a report; this
 * turns that report into the `sensoryProfile` field the catalog ships and the
 * UI reads. Until this existed the audit's findings died in a JSON file on
 * someone's disk — the type was declared, the instrument ran, and no measured
 * result ever reached a user.
 *
 * Merging is additive and idempotent. Presets absent from the report keep
 * whatever profile they already had (usually none), because a partial audit
 * must never look like a clean bill of health for the rest of the catalog:
 * the UI distinguishes "measured, calm" from "not measured".
 *
 * Pass one report per display rate, and a preset's profile is the worse of
 * them, channel by channel. The audit at 60 fps is what most visitors see;
 * power saving caps the stage at 30, where time-driven colour moves twice as
 * far per frame and some presets flash that are calm at 60. A preset only
 * one of the reports covers is merged from that one, and the summary names
 * how many were.
 *
 * A preset the audit ran on without getting a picture it can judge keeps its
 * old profile too, unless `--drop-unusable` is passed. Pass it after a fix to
 * the audit itself: the old profile then came from the broken reading, and
 * no rating is better than a wrong one.
 *
 * Usage:
 *   bun run scripts/merge-flash-audit.ts --in=flash-audit.json
 *   bun run scripts/merge-flash-audit.ts --in=audit-60.json --in=audit-30.json
 *   bun run scripts/merge-flash-audit.ts --in=report.json --check
 *   bun run scripts/merge-flash-audit.ts --in=report.json --dry-run
 *   bun run scripts/merge-flash-audit.ts --in=report.json --drop-unusable
 *
 * After a merge, `bun run generate:flash-ratings` republishes the public
 * flash-ratings feed (docs/FLASH_RATINGS_FEED.md) from the updated catalog.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import {
  type FlashMeasurement,
  type PresetSensoryProfile,
  toSensoryProfile,
} from '../src/js/core/sensory-profile.ts';
import { readArg } from './lib/cli.ts';
import { presetCatalogPaths, uniquePresets } from './preset-catalogs.ts';

export type FlashReport = {
  /** The audit writes `presetId`; older reports in scratch/ used `id`. */
  presetId?: string;
  id?: string;
  error?: string;
  peakFlashesPerSecond?: number;
  peakRedFlashesPerSecond?: number;
  meanLuminance?: number;
  luminanceVolatility?: number;
  /** Absent from reports written before the audit recorded it. */
  maxFlashLuminanceDelta?: number;
};

/** A report file as `lab:flash-audit` writes it. */
type AuditFile = {
  generatedAt?: string;
  /** Display rate the frames were stepped at; reports before it ran at 60. */
  fps?: number;
  reports?: FlashReport[];
};

type CatalogEntry = {
  id: string;
  sensoryProfile?: PresetSensoryProfile;
  [key: string]: unknown;
};

function parseArgs(argv: string[]) {
  const get = (name: string) => readArg(argv, `--${name}`);
  const inputs = argv
    .filter((a) => a.startsWith('--in='))
    .flatMap((a) => a.slice('--in='.length).split(','))
    .filter(Boolean);
  return {
    in: inputs.length > 0 ? inputs : ['flash-audit.json'],
    check: argv.includes('--check'),
    dryRun: argv.includes('--dry-run'),
    dropUnusable: argv.includes('--drop-unusable'),
    // The audit records when it ran; allow overriding for reproducible tests.
    measuredAt: get('measured-at'),
  };
}

/**
 * A capture whose picture is uniformly black or white and still. It cannot
 * show a flash: nothing changes, and the WCAG rule needs the darker frame
 * under 0.8. Presets that stay dark under the audit's synthetic
 * signal read this way (eos-heater-core-c at a mean luminance of 0.001,
 * even after a 15 s warm-up), and so do presets that saturate to white.
 */
const BLANK_LUMINANCE_FLOOR = 0.005;
const BLANK_LUMINANCE_CEILING = 0.95;
const BLANK_VOLATILITY_MAX = 0.001;

/**
 * A report row is usable only if it completed, carries both flash channels,
 * and captured a picture that could have flashed.
 *
 * The red channel is required, not defaulted to zero. Reports predating it
 * (scratch/flash-audit-sample50.json) would otherwise be merged as though a
 * red-flash measurement had been taken and come back clean — turning "not
 * measured" into "measured safe", which is the one direction a
 * photosensitivity signal must never fail in. Re-run the audit instead.
 * A blank capture is refused for the same reason: its zero says nothing
 * about the preset. A longer `--warmup` helps slow feedback builds; the
 * rest need real audio to be measured.
 */
export function toMeasurement(report: FlashReport): FlashMeasurement | null {
  if (report.error) return null;
  if (
    typeof report.peakFlashesPerSecond !== 'number' ||
    typeof report.peakRedFlashesPerSecond !== 'number' ||
    typeof report.meanLuminance !== 'number' ||
    typeof report.luminanceVolatility !== 'number'
  ) {
    return null;
  }
  if (
    report.luminanceVolatility < BLANK_VOLATILITY_MAX &&
    (report.meanLuminance < BLANK_LUMINANCE_FLOOR ||
      report.meanLuminance > BLANK_LUMINANCE_CEILING)
  ) {
    return null;
  }
  return {
    peakFlashesPerSecond: report.peakFlashesPerSecond,
    peakRedFlashesPerSecond: report.peakRedFlashesPerSecond,
    meanLuminance: report.meanLuminance,
    luminanceVolatility: report.luminanceVolatility,
    // Optional, unlike the red channel: without it the profile carries no
    // swing and the governor primes gently, which claims nothing.
    ...(typeof report.maxFlashLuminanceDelta === 'number'
      ? { maxFlashLuminanceDelta: report.maxFlashLuminanceDelta }
      : {}),
  };
}

/**
 * Presets the audit ran on and could judge in none of the reports. An error
 * row is left out: a crash or a timeout says nothing about the old rating.
 */
export function unusablePresets(reports: readonly FlashReport[]): Set<string> {
  const ids = (rows: readonly FlashReport[]) =>
    rows.flatMap((row) => row.presetId ?? row.id ?? []);
  const judged = new Set(ids(reports.filter((row) => toMeasurement(row))));
  const failed = new Set(ids(reports.filter((row) => row.error)));
  return new Set(
    ids(reports).filter((id) => !judged.has(id) && !failed.has(id)),
  );
}

/**
 * One preset's measurements at several display rates, as the worse of them.
 *
 * Each flash channel takes its own maximum, so red flashes at one rate and
 * general flashes at another both count, and the flash swing is the
 * largest any rate recorded. Mean luminance describes the picture rather
 * than a risk, so it is averaged.
 */
export function combineMeasurements(
  measurements: FlashMeasurement[],
): FlashMeasurement {
  if (measurements.length === 0) {
    throw new Error('combineMeasurements needs at least one measurement');
  }
  const max = (pick: (m: FlashMeasurement) => number) =>
    Math.max(...measurements.map(pick));
  const swings = measurements.flatMap((m) =>
    typeof m.maxFlashLuminanceDelta === 'number'
      ? [m.maxFlashLuminanceDelta]
      : [],
  );
  return {
    peakFlashesPerSecond: max((m) => m.peakFlashesPerSecond),
    peakRedFlashesPerSecond: max((m) => m.peakRedFlashesPerSecond),
    luminanceVolatility: max((m) => m.luminanceVolatility),
    meanLuminance:
      measurements.reduce((sum, m) => sum + m.meanLuminance, 0) /
      measurements.length,
    ...(swings.length > 0
      ? { maxFlashLuminanceDelta: Math.max(...swings) }
      : {}),
  };
}

/**
 * Write the measured profiles onto every catalog's entries, in place.
 *
 * A preset can be in catalog.json and in a library, and both copies get the
 * rating, so it holds whichever one a reader takes. The counts are of
 * presets, not of entries.
 */
export function mergeProfiles(
  catalogs: readonly CatalogEntry[][],
  profiles: ReadonlyMap<string, PresetSensoryProfile>,
  drop: ReadonlySet<string> = new Set(),
) {
  const changed = new Set<string>();
  const dropped = new Set<string>();
  const matchedIds = new Set<string>();
  const dirty = catalogs.map(() => false);
  for (const [index, presets] of catalogs.entries()) {
    for (const entry of presets) {
      if (drop.has(entry.id)) {
        if (!entry.sensoryProfile) continue;
        delete entry.sensoryProfile;
        dropped.add(entry.id);
        dirty[index] = true;
        continue;
      }
      const profile = profiles.get(entry.id);
      if (!profile) continue;
      matchedIds.add(entry.id);
      if (JSON.stringify(entry.sensoryProfile) === JSON.stringify(profile)) {
        continue;
      }
      entry.sensoryProfile = profile;
      changed.add(entry.id);
      dirty[index] = true;
    }
  }
  return {
    changed: changed.size,
    unchanged: matchedIds.size - changed.size,
    dropped: dropped.size,
    matchedIds,
    dirty,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  const measured = new Map<
    string,
    { measurements: FlashMeasurement[]; rates: Set<number>; at: string }
  >();
  const rates = new Set<number>();
  let skipped = 0;
  const allReports: FlashReport[] = [];
  for (const file of args.in) {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as AuditFile;
    const reports = raw.reports ?? [];
    if (reports.length === 0) {
      console.error(`No reports found in ${file}.`);
      process.exit(1);
    }
    allReports.push(...reports);
    const fps = raw.fps ?? 60;
    rates.add(fps);
    const at = args.measuredAt ?? raw.generatedAt ?? new Date().toISOString();
    for (const report of reports) {
      const id = report.presetId ?? report.id;
      if (!id) continue;
      const measurement = toMeasurement(report);
      if (!measurement) {
        skipped += 1;
        continue;
      }
      const entry = measured.get(id) ?? {
        measurements: [],
        rates: new Set<number>(),
        at,
      };
      entry.measurements.push(measurement);
      entry.rates.add(fps);
      if (at > entry.at) entry.at = at;
      measured.set(id, entry);
    }
  }

  const profiles = new Map<string, PresetSensoryProfile>();
  let partialRates = 0;
  for (const [id, entry] of measured) {
    if (entry.rates.size < rates.size) partialRates += 1;
    profiles.set(
      id,
      toSensoryProfile(combineMeasurements(entry.measurements), entry.at),
    );
  }

  const catalogs = presetCatalogPaths().map((path) => ({
    path,
    document: JSON.parse(readFileSync(path, 'utf8')) as {
      presets: CatalogEntry[];
    },
  }));

  const drop = args.dropUnusable
    ? unusablePresets(allReports)
    : new Set<string>();
  const { changed, unchanged, dropped, matchedIds, dirty } = mergeProfiles(
    catalogs.map((catalog) => catalog.document.presets),
    profiles,
    drop,
  );
  let unmatched = 0;
  for (const id of profiles.keys()) {
    if (!matchedIds.has(id)) unmatched += 1;
  }

  const browsable = uniquePresets(catalogs.map((c) => c.document.presets));
  const withProfile = browsable.filter((p) => p.sensoryProfile).length;
  const rateNote =
    rates.size > 1
      ? `${partialRates} of them at only some of ${[...rates].sort((a, b) => b - a).join('/')} fps, `
      : '';
  const summary =
    `${profiles.size} measured (${skipped} unusable), ` +
    rateNote +
    `${changed} updated, ${unchanged} already current, ` +
    (args.dropUnusable ? `${dropped} dropped, ` : '') +
    `${unmatched} not in catalog. ` +
    `Coverage now ${withProfile}/${browsable.length} ` +
    `(${Math.round((100 * withProfile) / browsable.length)}%).`;

  if (args.check) {
    if (dirty.some(Boolean)) {
      console.error(`Catalog sensory profiles are stale. ${summary}`);
      console.error('Run: bun run catalog:merge-flash -- --in=<report.json>');
      process.exit(1);
    }
    console.log(`Catalog sensory profiles are current. ${summary}`);
    return;
  }

  if (args.dryRun) {
    console.log(`[dry run] ${summary}`);
    return;
  }

  for (const [index, { path, document }] of catalogs.entries()) {
    if (!dirty[index]) continue;
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
    console.log(`Wrote ${relative(process.cwd(), path)}`);
  }
  console.log(summary);
}

// Import-safe: the tests exercise toMeasurement directly.
if (import.meta.main) {
  main();
}
