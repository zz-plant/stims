/**
 * Publish the catalog's flash ratings as a feed other MilkDrop players can import.
 *
 * The WCAG 2.3.1 audit (`lab:flash-audit`, merged by `catalog:merge-flash`)
 * writes a `sensoryProfile` into catalog.json, which only Stims reads. This
 * turns those profiles into `public/milkdrop-presets/flash-ratings.json`, a
 * small, stable file that projectM, Kodi and Butterchurn-based players can
 * fetch to warn on or skip presets measured as flashing.
 *
 * Only measured presets are listed. A preset that is absent from the feed is
 * unknown, never calm: the same rule `hiddenByFlashPreference` keeps in the
 * app, because a feed that listed unmeasured presets as clean would turn "not
 * measured" into "measured safe" for every player that imported it.
 *
 * The file is derived from the catalog alone, with no timestamp of its own,
 * so it is reproducible and `--check` can catch a catalog change that forgot
 * to regenerate it. The format is documented in docs/FLASH_RATINGS_FEED.md.
 *
 * Usage:
 *   bun run generate:flash-ratings
 *   bun run generate:flash-ratings --check
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  describeFlashRisk,
  type FlashRiskLevel,
  type PresetSensoryProfile,
} from '../src/js/core/sensory-profile.ts';

const PUBLIC_DIR = join(import.meta.dir, '..', 'public');
const CATALOG_PATH = join(PUBLIC_DIR, 'milkdrop-presets', 'catalog.json');
export const FEED_PATH = join(
  PUBLIC_DIR,
  'milkdrop-presets',
  'flash-ratings.json',
);

export const FEED_FORMAT = 'stims-flash-ratings';
export const FEED_FORMAT_VERSION = 1;
const SITE = 'https://toil.fyi';
const FORMAT_DOC =
  'https://github.com/zz-plant/stims/blob/main/docs/FLASH_RATINGS_FEED.md';

/** Where a preset in the catalog came from, by the folder its file is in. */
export type FeedSource =
  | 'butterchurn-presets'
  | 'projectm-cream-of-the-crop'
  | 'projectm-upstream'
  | 'stims-bundled';

/** The rated levels; `unknown` is never written, absence carries it. */
export type FeedRating = Exclude<FlashRiskLevel, 'unknown'>;

export type FeedEntry = {
  /** Stims preset id; stable, and the key on toil.fyi. */
  id: string;
  /** Display name, as Stims shows it. */
  name: string;
  /** `matchKey(name)`: the name-matching key, see docs. */
  matchKey: string;
  source: FeedSource;
  /** sha256 of the served file after `contentFingerprint` normalization. */
  contentSha256: string;
  /** Where the exact rated source can be downloaded. */
  file: string;
  rating: FeedRating;
  label: string;
  /** True when the rating is over 3 a second, counting every reversal. */
  overWcagLimit: boolean;
  /**
   * Highest flashes in any one-second window, the worse of the general and
   * red-flash counts and the worse of the 60 and 30 fps runs.
   */
  peakFlashesPerSecond: number;
  /** Luminance swing of the strongest flash; absent on older measurements. */
  maxLuminanceDelta?: number;
  meanLuminance: number;
  measuredAt: string;
};

export type FlashRatingsFeed = {
  format: typeof FEED_FORMAT;
  formatVersion: typeof FEED_FORMAT_VERSION;
  formatDoc: string;
  publisher: string;
  /** Newest measurement in the feed; the feed has no clock of its own. */
  updated: string;
  absentMeans: 'unknown';
  coverage: {
    catalogPresets: number;
    rated: number;
    byRating: Record<FeedRating, number>;
  };
  method: string;
  caveats: string[];
  presets: FeedEntry[];
};

type CatalogEntry = {
  id: string;
  title: string;
  file: string;
  sensoryProfile?: PresetSensoryProfile;
};

type Catalog = { presets: CatalogEntry[] };

const RATINGS: FeedRating[] = ['high', 'medium', 'low', 'none'];
const RATING_ORDER = new Map(RATINGS.map((rating, i) => [rating, i]));

/**
 * The name key a player can compute from its own preset file name.
 *
 * Drops any folder and a trailing `.milk`, then applies Unicode NFKC,
 * lowercases, and collapses runs of whitespace. Nothing else: leading `_`,
 * `$$$` and `!` are kept, because packs use them to tell presets apart.
 */
export function matchKey(nameOrPath: string): string {
  const base = nameOrPath.split(/[\\/]/).pop() ?? nameOrPath;
  return base
    .replace(/\.milk$/i, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The text a content fingerprint is taken over.
 *
 * Line endings become `\n`, each line is trimmed, empty lines go, and so
 * does the `fRating=` line: packs re-rate presets without changing them,
 * which would otherwise defeat the hash (the cream-of-the-crop README warns
 * about exactly this).
 */
export function contentFingerprint(source: string): string {
  return source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^frating\s*=/i.test(line))
    .join('\n');
}

export function contentSha256(source: string): string {
  return createHash('sha256')
    .update(contentFingerprint(source), 'utf8')
    .digest('hex');
}

export function sourceForFile(file: string): FeedSource {
  if (file.startsWith('/milkdrop-presets/butterchurn/')) {
    return 'butterchurn-presets';
  }
  if (
    file.startsWith('/milkdrop-presets/libraries/projectm-cream-of-the-crop/')
  ) {
    return 'projectm-cream-of-the-crop';
  }
  if (file.startsWith('/milkdrop-presets/libraries/projectm-upstream/')) {
    return 'projectm-upstream';
  }
  return 'stims-bundled';
}

const METHOD =
  'WCAG 2.3.1 general and red flash test, per pixel, with a sliding window ' +
  'one third of the visual field (packages/flash-guard). Each preset is ' +
  "rendered by Stims' engine on a fixed simulated clock, at 960x540, under " +
  "the engine's synthetic audio signal. Since 2026-10-13 each preset is " +
  'measured at 60 fps and again at 30 fps and the rating is the worse of ' +
  'the two; earlier ratings may come from 60 fps alone.';

const CAVEATS = [
  'Rates count every reversal of luminance. WCAG 2.3.1 counts a rise and the fall after it as one flash, so by its count they are about half, and a preset with a peak of 4 to 6 is within its limit although overWcagLimit is true.',
  'A rating flags content for review. It is not a medical determination, and no rating, including "none", means a preset is safe for any person.',
  'A preset absent from this feed has not been measured. Treat it as unknown, not as calm.',
  "Ratings describe Stims' render, which has not been certified against MilkDrop's for most presets. Another player's render of the same preset can differ.",
  'Ratings are read on WebGL. Stims draws some presets differently on WebGPU, which Chrome uses: of 132 checked on both, 6 flashed over the limit only on WebGPU.',
  'Every rating used a synthetic audio signal, not real music. Music with stronger transients can make a preset flash more.',
  'A rating describes how Stims drew the preset on its measuredAt date. Copies of this feed from before 2026-12-24 rate several flashing presets as none, because the audit was reading the wrong buffer.',
];

/** Build the feed from the catalog and a reader for each preset's source. */
export function buildFlashRatingsFeed(
  catalog: Catalog,
  readSource: (file: string) => string,
): FlashRatingsFeed {
  const presets: FeedEntry[] = [];
  for (const entry of catalog.presets) {
    const profile = entry.sensoryProfile;
    if (!profile || profile.flashRiskLevel === 'unknown') continue;
    const rating = profile.flashRiskLevel;
    presets.push({
      id: entry.id,
      name: entry.title,
      matchKey: matchKey(entry.title),
      source: sourceForFile(entry.file),
      contentSha256: contentSha256(readSource(entry.file)),
      file: `${SITE}${encodeURI(entry.file)}`,
      rating,
      label: describeFlashRisk(rating),
      overWcagLimit: rating === 'high',
      peakFlashesPerSecond: profile.maxTransitionsPerSecondEstimate,
      ...(typeof profile.maxLuminanceDelta === 'number'
        ? { maxLuminanceDelta: profile.maxLuminanceDelta }
        : {}),
      meanLuminance: profile.meanLuminance,
      measuredAt: profile.measuredAt,
    });
  }

  // Riskiest first, then by id, so a diff of the file reads as a change in
  // ratings rather than a reshuffle of the catalog.
  presets.sort(
    (a, b) =>
      (RATING_ORDER.get(a.rating) ?? 0) - (RATING_ORDER.get(b.rating) ?? 0) ||
      a.id.localeCompare(b.id),
  );

  const byRating = Object.fromEntries(RATINGS.map((r) => [r, 0])) as Record<
    FeedRating,
    number
  >;
  for (const preset of presets) byRating[preset.rating] += 1;

  const updated = presets.reduce(
    (latest, p) => (p.measuredAt > latest ? p.measuredAt : latest),
    '',
  );

  return {
    format: FEED_FORMAT,
    formatVersion: FEED_FORMAT_VERSION,
    formatDoc: FORMAT_DOC,
    publisher: SITE,
    updated,
    absentMeans: 'unknown',
    coverage: {
      catalogPresets: catalog.presets.length,
      rated: presets.length,
      byRating,
    },
    method: METHOD,
    caveats: CAVEATS,
    presets,
  };
}

export function serializeFeed(feed: FlashRatingsFeed): string {
  return `${JSON.stringify(feed, null, 2)}\n`;
}

/** The feed as the committed catalog and preset files produce it. */
export function buildFromRepository(): string {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as Catalog;
  const feed = buildFlashRatingsFeed(catalog, (file) =>
    readFileSync(join(PUBLIC_DIR, file), 'utf8'),
  );
  return serializeFeed(feed);
}

function main() {
  const check = process.argv.includes('--check');
  const next = buildFromRepository();
  let current = '';
  try {
    current = readFileSync(FEED_PATH, 'utf8');
  } catch {
    current = '';
  }
  if (check) {
    if (current !== next) {
      console.error(
        'flash-ratings.json is out of date with catalog.json. Run: bun run generate:flash-ratings',
      );
      process.exit(1);
    }
    console.log('flash-ratings.json matches catalog.json.');
    return;
  }
  writeFileSync(FEED_PATH, next);
  const feed = JSON.parse(next) as FlashRatingsFeed;
  console.log(
    `Wrote ${feed.coverage.rated} rated presets of ${feed.coverage.catalogPresets} to public/milkdrop-presets/flash-ratings.json.`,
  );
}

if (import.meta.main) {
  main();
}
