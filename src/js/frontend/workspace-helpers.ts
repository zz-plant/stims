/**
 * Workspace Helpers & State Utilities — provides shared utility functions for preset scoring,
 * query normalization, route state transitions, catalog transformation, and accessibility filtering.
 */

import {
  DISCOVER_ROUTES,
  type SemanticDiscoveryRoute,
} from '../../../functions/discover-slugs.ts';
import { hiddenByFlashPreference } from '../core/sensory-profile.ts';
import {
  DEFAULT_QUALITY_PRESETS,
  describeQualityPresetImpact,
  type QualityPreset,
} from '../core/settings-panel.ts';
import { parseURLParams } from '../core/url-params.ts';
import { detectReducedMotion } from '../core/visual-session.ts';
import {
  creditedHandles,
  creditsHandle,
  resolveHandleKey,
} from '../milkdrop/preset-handles.ts';
import type { MilkdropCatalogEntry } from '../milkdrop/types.ts';
import type {
  LaunchIntent,
  PresetCatalogEntry,
  SessionRouteState,
} from './contracts.ts';
import {
  type CompiledFieldMatcher,
  createFieldMatcher,
  FIELD_PENALTY,
  type MatchField,
  matchesFields,
  normalizeMatchText,
  type ScoreFieldsOptions,
  scoreFields,
  toMatchField,
} from './preset-matching.ts';

export { type CompiledFieldMatcher, createFieldMatcher };

/** Stims' own repository — surfaced on the launch screen and in credits. */
export const STIMS_REPO_URL = 'https://github.com/zz-plant/stims';

export type StarterPreset = {
  key: string;
  label: string;
  summary: string;
  preset: PresetCatalogEntry;
};

const COLLECTION_TAG_LABEL_MAP: Record<string, string> = {
  'collection:favorites': 'Saved presets',
  'collection:hall-of-fame': 'Hall of Fame',
  'collection:audio-reactive': 'Audio-reactive',
  'collection:butterchurn': 'Butterchurn',
  'collection:cream-of-the-crop': 'Cream of the Crop',
  'collection:classic-milkdrop': 'Classic MilkDrop',
  'collection:rovastar-and-collaborators': 'Rovastar and collaborators',
  'collection:stims': 'Stims reference experiences',
};

/**
 * Pages an author publishes under — their own home, not a place their files
 * ended up.
 *
 * Most preset authors have no live page. Pointing their byline at a preset
 * pack that merely redistributes their work implies "this is their site" and
 * quietly credits the distributor, so those links are deliberately absent
 * rather than approximated. An entry belongs here only when the author
 * publishes there themselves.
 */
const AUTHOR_PROFILES: Record<string, string> = {
  geiss: 'http://www.geisswerks.com/milkdrop/',
};

export function resolveAuthorUrl(
  author?: string,
  explicitUrl?: string,
): string | undefined {
  if (explicitUrl) return explicitUrl;
  if (!author) return undefined;
  // Only link a byline that resolves to exactly one author — a chain like
  // "Flexi + Geiss" must not link the whole credit to one of its hands.
  const handles = creditedHandles(author);
  if (handles.length !== 1) return undefined;
  return AUTHOR_PROFILES[resolveHandleKey(handles[0])];
}

export function prettifyCollectionTag(collectionTag: string) {
  if (COLLECTION_TAG_LABEL_MAP[collectionTag]) {
    return COLLECTION_TAG_LABEL_MAP[collectionTag];
  }
  return collectionTag
    .replace(/^collection:/u, '')
    .split(/[-_]/u)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

const normalizeSearchText = normalizeMatchText;

/**
 * True when the browse filter should keep this entry for `query`.
 *
 * Thin boolean over the shared scorer, so the browse filter and the command
 * palette agree about what matches. `scorePresetEntry` gives the same answer
 * with ordering attached.
 */
export function matchesPreset(
  entry: PresetCatalogEntry,
  queryOrMatcher: string | CompiledFieldMatcher,
) {
  if (typeof queryOrMatcher === 'string') {
    return matchesFields(queryOrMatcher, getPresetMatchFields(entry));
  }
  return queryOrMatcher.matches(getPresetMatchFields(entry));
}

/**
 * The catalog entry for whatever is on the stage right now, or null.
 *
 * Autoplay moves the stage on without moving `selectedPreset`, so those two
 * ids drift apart routinely and the selection alone is not an answer. Every
 * caller that asks "what is playing" needs the same three-source lookup, so
 * it lives here rather than being re-derived at each one — the version that
 * fell back to null on a drift made "save what's playing" read as
 * not-a-favorite forever, so it could only ever add.
 */
export function findActivePresetEntry(
  activePresetId: string | null | undefined,
  sources: {
    selectedPreset?: PresetCatalogEntry | null;
    catalog?: readonly PresetCatalogEntry[];
    favoritePresets?: readonly PresetCatalogEntry[];
  },
): PresetCatalogEntry | null {
  if (!activePresetId) return null;
  const { selectedPreset, catalog, favoritePresets } = sources;
  if (selectedPreset?.id === activePresetId) return selectedPreset;
  return (
    catalog?.find((entry) => entry.id === activePresetId) ??
    favoritePresets?.find((entry) => entry.id === activePresetId) ??
    null
  );
}

/**
 * Relevance score for one catalog entry, or null when it does not match.
 * Same tiers the command palette ranks with.
 */
export function scorePresetEntry(
  entry: PresetCatalogEntry,
  queryOrMatcher: string | CompiledFieldMatcher,
  options?: ScoreFieldsOptions,
) {
  if (typeof queryOrMatcher === 'string') {
    return scoreFields(queryOrMatcher, getPresetMatchFields(entry), options);
  }
  return queryOrMatcher.score(getPresetMatchFields(entry));
}

export type BrowseSortMode =
  | 'relevance'
  | 'curated'
  | 'title'
  | 'author'
  | 'recent'
  | 'favorites-first'
  | 'like-saved'
  | 'random';

const BROWSE_SORT_MODES: ReadonlySet<string> = new Set<BrowseSortMode>([
  'relevance',
  'curated',
  'title',
  'author',
  'recent',
  'favorites-first',
  'like-saved',
  'random',
]);

/**
 * A stored sort choice, or null for anything this build no longer offers.
 * "High fidelity first" (`webgpu-supported`) sorted on WebGPU support, which
 * every bundled preset reports, so it never reordered anything; it was
 * removed, and a visitor who had chosen it gets the default again.
 */
export function parseBrowseSortMode(
  value: string | null,
): BrowseSortMode | null {
  return value !== null && BROWSE_SORT_MODES.has(value)
    ? (value as BrowseSortMode)
    : null;
}

/**
 * Order browse results for a given sort mode. Lives here beside
 * `matchesPreset` so the browse filter and sort stay testable as plain
 * functions rather than only through a rendered sheet.
 *
 * `seed` only affects 'random': it keeps the shuffle stable across re-renders
 * so rows don't jump while the user scrolls.
 */
function deterministicPresetHash(id: string, seed: number): number {
  let hash = (seed | 0) ^ 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function sortBrowseEntries(
  entries: PresetCatalogEntry[],
  sort: BrowseSortMode,
  seed: number,
  /** The search in force, which 'relevance' ranks by. */
  query = '',
  /**
   * Resemblance to the visitor's saved presets, which 'like-saved' ranks by
   * (`PresetVisualVectors.affinity`). Empty until the vectors load, and for
   * a visitor with nothing saved; presets with no vector sort last.
   */
  affinity: ReadonlyMap<string, number> = new Map(),
  /**
   * How much each preview looks like the search, when the search is made of
   * visual terms (`scoreVisualQuery`). 'relevance' ranks presets that name
   * the term first, then by this. Empty for any other search.
   */
  visualScores: ReadonlyMap<string, number> = new Map(),
): PresetCatalogEntry[] {
  const sorted = [...entries];
  switch (sort) {
    case 'curated':
      return sorted.sort(
        (a, b) =>
          (a.curatedRank ?? Number.MAX_SAFE_INTEGER) -
            (b.curatedRank ?? Number.MAX_SAFE_INTEGER) ||
          (b.quality?.score ?? 0) - (a.quality?.score ?? 0) ||
          a.title.localeCompare(b.title),
      );
    // "Best match": strongest match for the search first. It had no case
    // here and fell through to the unsorted default, so search only ever
    // filtered and never ranked. Without a search there is nothing to match,
    // so the incoming order stands; ties keep it too (the sort is stable).
    case 'relevance': {
      if (!query.trim()) return sorted;
      const matcher = createFieldMatcher(query, { allowSubsequence: false });
      // "tunnel": the presets called tunnel-something, then every preview by
      // how tunnel-like it looks. The tags the build wrote are one cut of
      // that same measurement, so they would only reorder it by coarser means.
      if (visualScores.size > 0) {
        const literal = new Map<string, number>();
        for (const entry of sorted) {
          literal.set(
            entry.id,
            matcher.score(getPresetLiteralFields(entry)) ??
              Number.NEGATIVE_INFINITY,
          );
        }
        const compare = (a: number, b: number) =>
          a === b ? 0 : a > b ? -1 : 1;
        const visualOf = (entry: PresetCatalogEntry) =>
          visualScores.get(entry.id) ?? Number.NEGATIVE_INFINITY;
        return sorted.sort(
          (a, b) =>
            compare(
              literal.get(a.id) ?? Number.NEGATIVE_INFINITY,
              literal.get(b.id) ?? Number.NEGATIVE_INFINITY,
            ) || compare(visualOf(a), visualOf(b)),
        );
      }
      const scores = new Map<string, number>();
      for (const entry of sorted) {
        scores.set(
          entry.id,
          scorePresetEntry(entry, matcher) ?? Number.NEGATIVE_INFINITY,
        );
      }
      const scoreOf = (entry: PresetCatalogEntry) =>
        scores.get(entry.id) ?? Number.NEGATIVE_INFINITY;
      // Compared, not subtracted: two non-matches would subtract to NaN.
      return sorted.sort((a, b) =>
        scoreOf(a) === scoreOf(b) ? 0 : scoreOf(a) > scoreOf(b) ? -1 : 1,
      );
    }
    case 'title':
      return sorted.sort((a, b) => a.title.localeCompare(b.title));
    case 'author':
      return sorted.sort((a, b) =>
        (a.author ?? 'Unknown').localeCompare(b.author ?? 'Unknown'),
      );
    case 'recent':
      return sorted.sort(
        (a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0),
      );
    case 'favorites-first':
      return sorted.sort(
        (a, b) => Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite)),
      );
    // Saved presets score 1 against themselves, so they lead, followed by
    // whatever looks most like any one of them. Before the vectors arrive
    // (or with nothing saved) every score is missing and the incoming order
    // stands, since the sort is stable.
    case 'like-saved': {
      const scoreOf = (entry: PresetCatalogEntry) =>
        affinity.get(entry.id) ?? Number.NEGATIVE_INFINITY;
      return sorted.sort((a, b) =>
        scoreOf(a) === scoreOf(b) ? 0 : scoreOf(a) > scoreOf(b) ? -1 : 1,
      );
    }
    case 'random': {
      const hashes = new Map<string, number>();
      for (let i = 0; i < sorted.length; i += 1) {
        const id = sorted[i].id;
        if (!hashes.has(id)) {
          hashes.set(id, deterministicPresetHash(id, seed));
        }
      }
      return sorted.sort(
        (a, b) => (hashes.get(a.id) ?? 0) - (hashes.get(b.id) ?? 0),
      );
    }
    default:
      return sorted;
  }
}

/**
 * Distinct authors for the "Browse by author" filter.
 *
 * MilkDrop bylines are accretive credit chains, so the filter lists the
 * individual handles credited across the catalog rather than the raw author
 * strings. Listing the strings instead both split one author across spelling
 * variants and buried anyone who mostly published in company — 102 catalog
 * presets credit Phat, and only 5 name him alone.
 */
export function getAuthorOptions(entries: PresetCatalogEntry[]): string[] {
  const byKey = new Map<string, string>();
  for (const entry of entries) {
    for (const handle of creditedHandles(entry.author)) {
      byKey.set(resolveHandleKey(handle), handle);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

/** True when the entry's credit chain names this author anywhere in it. */
export function matchesAuthor(
  entry: PresetCatalogEntry,
  author: string | null,
) {
  if (!author) return true;
  return creditsHandle(entry.author, author);
}

/**
 * The presets a curated `/discover/` or `/author/` page stands for: the list
 * Browse opens on there (the route's collection tag, search and author), with
 * neither the visitor's own filters nor the flash preference applied. The
 * sitemap build, the edge's hub lists and the section under the stage all
 * list a hub's presets through this one rule.
 */
export function discoveryRouteFilter(
  route: Pick<
    SemanticDiscoveryRoute,
    'collectionTag' | 'searchQuery' | 'author'
  >,
): (entry: PresetCatalogEntry) => boolean {
  const matcher = route.searchQuery
    ? createFieldMatcher(route.searchQuery, { allowSubsequence: false })
    : null;
  return (entry) =>
    (!route.collectionTag ||
      Boolean(entry.tags?.includes(route.collectionTag))) &&
    (!matcher || matchesPreset(entry, matcher)) &&
    matchesAuthor(entry, route.author ?? null);
}

let topicFilters: ((entry: PresetCatalogEntry) => boolean)[] | null = null;

/**
 * Which topic hubs list a preset, by the filter Browse opens each with: bit i
 * is set for DISCOVER_ROUTES[i]. The catalog table stores this value.
 */
export function presetTopicMask(entry: PresetCatalogEntry): number {
  topicFilters ??= DISCOVER_ROUTES.map(discoveryRouteFilter);
  return topicFilters.reduce(
    (mask, matches, bit) => (matches(entry) ? mask | (1 << bit) : mask),
    0,
  );
}

/**
 * The "Reduce flashing" filter, applied wherever presets are listed or
 * shuffled into.
 *
 * Only *measured* high-risk presets are removed. An unmeasured preset stays
 * in the list — hiding it would quietly shrink the catalog to whatever the
 * lab has audited and imply everything remaining had been cleared, which is
 * the opposite of what a partial audit means.
 */
export function passesFlashPreference(
  entry: PresetCatalogEntry,
  reduceFlashing: boolean,
) {
  if (!reduceFlashing) return true;
  return !hiddenByFlashPreference(entry.sensoryProfile);
}

/** How many catalog entries each collection tag actually contains. */
export function getCollectionCounts(
  entries: PresetCatalogEntry[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags ?? []) {
      if (!tag.startsWith('collection:')) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Order the collection rail by how much each collection narrows the list, so
 * the most selective collections take the seats visible without scrolling.
 * Ties keep the curated order.
 */
export function sortCollectionsBySelectivity(
  tags: string[],
  counts: Map<string, number>,
): string[] {
  return [...tags].sort((a, b) => {
    const byCount = (counts.get(a) ?? 0) - (counts.get(b) ?? 0);
    // Stable within a tie so the curated order still shows through.
    return byCount !== 0 ? byCount : tags.indexOf(a) - tags.indexOf(b);
  });
}

export function getCollectionTags(entries: PresetCatalogEntry[]) {
  const collectionTags = new Set<string>();
  entries.forEach((entry) => {
    entry.tags?.forEach((tag) => {
      if (tag.startsWith('collection:')) {
        collectionTags.add(tag);
      }
    });
  });
  return [...collectionTags].sort((left, right) => left.localeCompare(right));
}

export function getFeaturedCollectionTags(collectionTags: string[]) {
  // The rail offers only collections that narrow the list and do not repeat
  // one another. Butterchurn records where presets came from, not a pick,
  // and Classic MilkDrop and Rovastar & Collaborators sit inside the hall of
  // fame; all three stay searchable and reachable by URL.
  const featuredHints = [
    'collection:hall-of-fame',
    'collection:cream-of-the-crop',
    'collection:audio-reactive',
    'collection:slow-patterns',
  ];
  const featured = featuredHints.filter((tag) => collectionTags.includes(tag));
  if (featured.length > 0) {
    return featured;
  }
  return collectionTags.slice(0, 4);
}

export function buildAppliedFilterSummary({
  searchQuery,
  collectionTag,
  authorFilter,
}: {
  searchQuery: string;
  collectionTag: string | null;
  authorFilter?: string | null;
}) {
  const appliedFilters = [
    searchQuery.trim().length > 0 ? `Search: "${searchQuery.trim()}"` : null,
    collectionTag
      ? `Collection: ${prettifyCollectionTag(collectionTag)}`
      : null,
    authorFilter ? `Author: ${authorFilter}` : null,
  ].filter(Boolean);

  if (appliedFilters.length === 0) {
    return 'Applied filters: none';
  }

  return `Applied filters: ${appliedFilters.join(' · ')}`;
}

export function buildPresetSearchIndex(entry: PresetCatalogEntry) {
  const collectionLabels = (entry.tags ?? [])
    .filter((tag) => tag.startsWith('collection:'))
    .map((tag) => prettifyCollectionTag(tag));
  const rawTerms = [
    entry.id,
    entry.title,
    entry.author,
    ...(entry.tags ?? []),
    ...collectionLabels,
  ]
    .filter(Boolean)
    .join(' ');
  return normalizeSearchText(rawTerms);
}

function deriveSemanticVibeTerms(entry: PresetCatalogEntry): string[] {
  const text =
    `${entry.id} ${entry.title ?? ''} ${(entry.tags ?? []).join(' ')}`.toLowerCase();
  const vibes: string[] = [];

  if (
    /\b(?:neon|cyber|grid|laser|matrix|wire|synth|glow|future)\b/u.test(text)
  ) {
    vibes.push('cyberpunk', 'synthwave', 'techno', 'neon', 'futuristic');
  }
  // Each group below feeds one /discover/ hub, so the groups must not share
  // trigger words: when ambient, space, fractal, trippy and psychedelic all
  // fired on the same words, their hubs listed the same presets and Google
  // treated the pages as duplicates of each other.
  if (
    /\b(?:calm|ambient|drift|zen|relax|float|ocean|water|fluid)\b/u.test(text)
  ) {
    vibes.push('ambient', 'chill', 'meditative', 'liquid');
  }
  if (
    /\b(?:space|cosmos|cosmic|galaxy|ether|nebula|star|stars|planet)\b/u.test(
      text,
    )
  ) {
    vibes.push('cosmic', 'deep-space');
  }
  if (
    /\b(?:acid|psycho|psych|psychedelic|kaleido|kaleidoscope|mirror)\b/u.test(
      text,
    )
  ) {
    vibes.push('psychedelic', 'kaleidoscope');
  }
  if (/\b(?:trippy|spiral|vortex|spin|dimension|hypno)\b/u.test(text)) {
    vibes.push('trippy', 'hypnotic');
  }
  if (/\b(?:fractal|mandelbrot|julia|recursive)\b/u.test(text)) {
    vibes.push('fractal');
  }
  if (
    /\b(?:bass|kick|drum|rave|strobe|speed|intense|energy|power|shock|quake|pulse)\b/u.test(
      text,
    )
  ) {
    vibes.push('bass-heavy', 'rave', 'strobe', 'high-energy', 'percussive');
  }
  if (
    /\b(?:cube|sphere|polygon|shape|geometry|poly|vector|line|ring)\b/u.test(
      text,
    )
  ) {
    vibes.push('geometric', 'minimalist', 'clean', '3d');
  }

  return vibes;
}

const presetMatchFieldsCache = new WeakMap<PresetCatalogEntry, MatchField[]>();
const presetLiteralFieldsCache = new WeakMap<
  PresetCatalogEntry,
  MatchField[]
>();

/**
 * What the preset says about itself: title, author, id, tags and collection
 * labels, without the semantic terms derived from its preview or name. A
 * visual-term search ranks these hits first, because a preset that names the
 * term has said so, while a preview's resemblance is a measurement.
 */
function getPresetLiteralFields(entry: PresetCatalogEntry): MatchField[] {
  const cached = presetLiteralFieldsCache.get(entry);
  if (cached !== undefined) {
    return cached;
  }
  const tags = entry.tags ?? [];
  const fields: MatchField[] = [
    toMatchField(entry.title ?? '', FIELD_PENALTY.title),
    toMatchField(entry.author ?? '', FIELD_PENALTY.author),
    toMatchField(entry.id, FIELD_PENALTY.id),
    ...tags.map((tag) => toMatchField(tag, FIELD_PENALTY.tag)),
    ...tags
      .filter((tag) => tag.startsWith('collection:'))
      .map((tag) =>
        toMatchField(prettifyCollectionTag(tag), FIELD_PENALTY.tag),
      ),
  ].filter((field) => field.text.length > 0);
  presetLiteralFieldsCache.set(entry, fields);
  return fields;
}

/**
 * The fields a typed query is matched against, weighted so a title hit
 * outranks the same hit on an author, tag or semantic term.
 *
 * searchTerms are included here (the query-matching path) and deliberately
 * kept out of buildPresetSearchIndex: describePresetMood reads that index, and
 * semantic terms like "dark" or "fire" would re-bucket preset moods.
 */
function getPresetMatchFields(entry: PresetCatalogEntry): MatchField[] {
  const cached = presetMatchFieldsCache.get(entry);
  if (cached !== undefined) {
    return cached;
  }
  const fields: MatchField[] = [
    ...getPresetLiteralFields(entry),
    ...(entry.searchTerms ?? []).map((term) =>
      toMatchField(term, FIELD_PENALTY.semantic),
    ),
    ...deriveSemanticVibeTerms(entry).map((term) =>
      toMatchField(term, FIELD_PENALTY.semantic),
    ),
  ].filter((field) => field.text.length > 0);
  presetMatchFieldsCache.set(entry, fields);
  return fields;
}

const moodCache = new Map<string, string>();

export function describePresetMood(entry: PresetCatalogEntry) {
  const cached = moodCache.get(entry.id);
  if (cached) return cached;

  const index = buildPresetSearchIndex(entry);
  let mood: string;

  // Anchor keywords to a word boundary so a descriptive term is only matched
  // as its own word — not as a substring buried inside an author name. Without
  // this, "star" inside the prolific author "Rovastar" (and "light" inside
  // "skylight", etc.) forced ~170 presets into "Bright pulse", making the browse
  // list read as one repeated label. Compound titles that begin with a keyword
  // ("Glowsticks", "Cubetrace") still match because the keyword starts the word.
  if (/\b(?:glow|sun|flare|star|light|bloom)/u.test(index)) {
    mood = 'Bright pulse';
  } else if (/\b(?:cube|matrix|square|line|grid|trace)/u.test(index)) {
    mood = 'Sharp geometry';
  } else if (
    /\b(?:quasar|ether|parallel|space|mars|radiation|vacuum)/u.test(index)
  ) {
    mood = 'Space drift';
  } else if (/\b(?:dark|ritual|apocalypse|demon|moon)/u.test(index)) {
    mood = 'Moody sweep';
  } else if (/\b(?:trippy|psychaos|rotation|spectro|glassworms)/u.test(index)) {
    mood = 'Psychedelic spin';
  } else if (entry.tags?.includes('collection:classic-milkdrop')) {
    mood = 'Classic rush';
  } else {
    mood = 'Instant pick';
  }

  moodCache.set(entry.id, mood);
  return mood;
}

export function buildStarterPresets(entries: PresetCatalogEntry[]) {
  const usedPresetIds = new Set<string>();
  const starterPresets: StarterPreset[] = [];

  // Score entries by fidelity so we prefer certified presets
  const scoreFidelity = (entry: PresetCatalogEntry) => {
    const fc = entry.visualCertification?.fidelityClass;
    if (fc === 'exact') return 4;
    if (fc === 'near-exact') return 3;
    if (fc === 'partial') return 2;
    return 1;
  };

  // The best entry matching a tag predicate: highest fidelity, then most
  // recently opened, then catalog order. One pass rather than filter and sort,
  // since this runs over the whole catalog for each category on every catalog
  // change; replacing only on a strictly better entry keeps the earliest of a
  // tie, as the stable sort did.
  const pickByTag = (predicate: (tag: string) => boolean) => {
    let best: PresetCatalogEntry | null = null;
    let bestScore = 0;
    let bestHistory = 0;
    for (const entry of entries) {
      if (usedPresetIds.has(entry.id) || !(entry.tags ?? []).some(predicate)) {
        continue;
      }
      const score = scoreFidelity(entry);
      const history = entry.historyIndex ?? 999;
      if (
        !best ||
        score > bestScore ||
        (score === bestScore && history < bestHistory)
      ) {
        best = entry;
        bestScore = score;
        bestHistory = history;
      }
    }
    return best;
  };

  const categories = [
    {
      key: 'popular',
      label: 'Popular pick',
      summary: 'A well-known MilkDrop favorite.',
      tagPredicate: (tag: string) => tag === 'popular',
    },
    {
      key: 'classic',
      label: 'Classic MilkDrop',
      summary: 'From the Classic MilkDrop collection.',
      tagPredicate: (tag: string) =>
        /^collection:/.test(tag) && /classic/i.test(tag),
    },
    {
      key: 'lasers',
      label: 'Bright and sharp',
      summary: 'Bright lines and sharp geometry.',
      tagPredicate: (tag: string) =>
        ['glowsticks', 'lasers', 'bright', 'geometry'].includes(tag),
    },
    {
      key: 'space',
      label: 'Space drift',
      summary: 'Slow, spacious motion.',
      tagPredicate: (tag: string) =>
        ['space', 'moody', 'atmospheric'].includes(tag) ||
        /space|cosmos/i.test(tag),
    },
  ];

  categories.forEach(({ key, label, summary, tagPredicate }) => {
    const preset = pickByTag(tagPredicate);
    if (preset) {
      usedPresetIds.add(preset.id);
      starterPresets.push({ key, label, summary, preset });
    }
  });

  // Fallback: pick the first remaining entry by order if any category missed
  if (starterPresets.length === 0 && entries.length > 0) {
    starterPresets.push({
      key: 'start-here',
      label: 'Start here',
      summary: 'The first preset in the catalog.',
      preset: entries[0],
    });
  }

  return starterPresets;
}

export function isDocumentAudioActive(): boolean {
  return document.body.dataset.audioActive === 'true';
}

export function formatPresetSupportLabel(entry: PresetCatalogEntry) {
  const visualCertification = entry.visualCertification;
  const fidelityTier = entry.fidelityTier;

  if (fidelityTier === 'semantic-only') {
    return 'Parsed (not measured)';
  }

  if (fidelityTier === 'unmeasured') {
    return 'No evidence';
  }

  if (
    visualCertification?.status === 'certified' &&
    visualCertification.measured
  ) {
    if (
      entry.expectedFidelityClass === 'exact' ||
      entry.expectedFidelityClass === 'near-exact'
    ) {
      return 'Measured parity';
    }
    return 'Measured approximation';
  }
  if (
    entry.expectedFidelityClass === 'fallback' ||
    entry.supports?.webgpu === false
  ) {
    return 'Simplified render';
  }
  if (
    visualCertification?.requiredBackend === 'webgpu' &&
    visualCertification.status !== 'certified'
  ) {
    return 'Runtime checked';
  }
  if (entry.expectedFidelityClass === 'partial') {
    return 'Approximate match';
  }
  if (entry.supports?.webgpu) {
    return 'Extra detail ready';
  }
  return 'Smooth playback';
}

export function formatPresetSupportNote(entry: PresetCatalogEntry) {
  const visualCertification = entry.visualCertification;
  const fidelityTier = entry.fidelityTier;

  if (fidelityTier === 'semantic-only') {
    return 'The compiler parses this preset, but visual verification is not yet recorded.';
  }

  if (fidelityTier === 'unmeasured') {
    return 'No compatibility evidence has been collected for this preset yet.';
  }

  if (
    visualCertification?.status === 'certified' &&
    visualCertification.measured
  ) {
    if (
      entry.expectedFidelityClass === 'exact' ||
      entry.expectedFidelityClass === 'near-exact'
    ) {
      return 'Measured against the reference render on WebGPU.';
    }
    return 'Measured against the reference render, with known approximations.';
  }
  if (
    entry.expectedFidelityClass === 'fallback' ||
    entry.supports?.webgpu === false
  ) {
    return 'Uses a fallback renderer or a simplified version until WebGPU parity improves.';
  }
  if (
    visualCertification?.requiredBackend === 'webgpu' &&
    visualCertification.status !== 'certified'
  ) {
    return visualCertification.measured
      ? (visualCertification.reasons[0] ??
          'Measured WebGPU parity has not passed yet; this is the current runtime output.')
      : 'Runs on WebGPU, but measured parity is still pending.';
  }
  if (entry.expectedFidelityClass === 'partial') {
    return 'Runs in the browser with visible approximations.';
  }
  if (entry.supports?.webgpu) {
    return 'Adds extra detail when newer GPU features are available.';
  }
  return 'Prioritizes smooth playback on lighter hardware.';
}

export function getPresetCardSupportLabel(entry: PresetCatalogEntry) {
  const label = formatPresetSupportLabel(entry);
  return label === 'Smooth playback' ? null : label;
}

// Catalog updates replace the entries that changed and keep the rest, so an
// unchanged entry maps to the object it mapped to last time. That keeps a
// one-preset patch from rebuilding every entry, and keeps entry identities
// stable for the memoised views downstream.
const mappedCatalogEntries = new WeakMap<
  MilkdropCatalogEntry,
  PresetCatalogEntry
>();

export function mapRuntimeCatalogEntry(
  entry: MilkdropCatalogEntry,
): PresetCatalogEntry {
  const cached = mappedCatalogEntries.get(entry);
  if (cached) return cached;
  const mapped = mapCatalogEntryFields(entry);
  mappedCatalogEntries.set(entry, mapped);
  return mapped;
}

function mapCatalogEntryFields(
  entry: MilkdropCatalogEntry,
): PresetCatalogEntry {
  const {
    id,
    title,
    author,
    authorUrl,
    derivedFrom,
    bundledFile,
    tags,
    isFavorite,
    rating,
    historyIndex,
    lastOpenedAt,
    fidelityClass,
    similarity,
    fidelityTier,
    visualCertification,
    quality,
    sensoryProfile,
    supports,
    preview,
    ...rest
  } = entry;

  return {
    ...rest,
    id,
    title,
    author,
    authorUrl: resolveAuthorUrl(author, authorUrl),
    derivedFrom,
    file: bundledFile,
    bundledFile,
    tags,
    isFavorite,
    rating,
    historyIndex:
      historyIndex !== undefined && historyIndex >= 0
        ? historyIndex
        : undefined,
    lastOpenedAt,
    expectedFidelityClass: fidelityClass,
    fidelityClass,
    similarity,
    fidelityTier,
    visualCertification,
    quality,
    sensoryProfile,
    supports: {
      webgl: supports?.webgl?.status === 'supported',
      webgpu: supports?.webgpu?.status === 'supported',
    },
    preview,
  };
}

export function mergeCatalogActivity(
  baseEntries: PresetCatalogEntry[],
  activityEntries: PresetCatalogEntry[],
) {
  const activityById = new Map<string, PresetCatalogEntry>();
  for (const entry of activityEntries) {
    activityById.set(entry.id, entry);
  }
  const seenIds = new Set<string>();
  const merged = baseEntries.map((entry) => {
    seenIds.add(entry.id);
    const activityEntry = activityById.get(entry.id);
    if (!activityEntry) {
      return entry;
    }

    const isFavorite = activityEntry.isFavorite ?? entry.isFavorite;
    const historyIndex = activityEntry.historyIndex ?? entry.historyIndex;
    const lastOpenedAt = activityEntry.lastOpenedAt ?? entry.lastOpenedAt;
    // The activity list carries every catalog entry, and most agree with the
    // base entry; keep the base object then rather than copy it unchanged.
    if (
      isFavorite === entry.isFavorite &&
      historyIndex === entry.historyIndex &&
      lastOpenedAt === entry.lastOpenedAt
    ) {
      return entry;
    }

    return { ...entry, isFavorite, historyIndex, lastOpenedAt };
  });

  for (const entry of activityEntries) {
    if (!seenIds.has(entry.id)) {
      seenIds.add(entry.id);
      merged.push(entry);
    }
  }

  return merged;
}

export function pickRecentPresets(
  entries: PresetCatalogEntry[],
  limit = 3,
): PresetCatalogEntry[] {
  return entries
    .filter(
      (entry) => entry.historyIndex !== undefined && entry.historyIndex >= 0,
    )
    .sort((left, right) => {
      const leftHistory = left.historyIndex ?? Number.MAX_SAFE_INTEGER;
      const rightHistory = right.historyIndex ?? Number.MAX_SAFE_INTEGER;
      if (leftHistory !== rightHistory) {
        return leftHistory - rightHistory;
      }
      const leftOpenedAt = left.lastOpenedAt ?? 0;
      const rightOpenedAt = right.lastOpenedAt ?? 0;
      return rightOpenedAt - leftOpenedAt;
    })
    .slice(0, limit);
}

/**
 * Presets opened recently enough that landing on one again would read as a
 * loop rather than a discovery.
 *
 * `pickRecentPresets` cannot serve this: it caps at three for a UI list, and
 * three is not enough to stop "Nearby" ping-ponging between a preset and its
 * nearest neighbour — the nearest neighbour of B is usually A. The window
 * matches the recency penalty in `handleShufflePreset`, so both wandering
 * controls agree on what "just played" means.
 */
export function recentlyOpenedPresetIds(
  entries: PresetCatalogEntry[],
  { withinMs = 300_000, limit = 8, now = Date.now() } = {},
): string[] {
  return entries
    .filter(
      (entry) =>
        typeof entry.lastOpenedAt === 'number' &&
        now - entry.lastOpenedAt <= withinMs,
    )
    .sort((left, right) => (right.lastOpenedAt ?? 0) - (left.lastOpenedAt ?? 0))
    .slice(0, limit)
    .map((entry) => entry.id);
}

export function pickFavoritePresets(
  entries: PresetCatalogEntry[],
  limit = 3,
): PresetCatalogEntry[] {
  return entries
    .filter((entry) => entry.isFavorite)
    .sort((left, right) => {
      const leftOpenedAt = left.lastOpenedAt ?? 0;
      const rightOpenedAt = right.lastOpenedAt ?? 0;
      if (leftOpenedAt !== rightOpenedAt) {
        return rightOpenedAt - leftOpenedAt;
      }
      const leftHistory = left.historyIndex ?? Number.MAX_SAFE_INTEGER;
      const rightHistory = right.historyIndex ?? Number.MAX_SAFE_INTEGER;
      if (leftHistory !== rightHistory) {
        return leftHistory - rightHistory;
      }
      return left.title.localeCompare(right.title);
    })
    .slice(0, limit);
}

export function buildLaunchIntent(routeState: SessionRouteState): LaunchIntent {
  return {
    presetId: routeState.presetId,
    collectionTag: routeState.collectionTag,
    panel: routeState.panel === 'editor' ? routeState.panel : null,
    audioSource: routeState.audioSource,
    agentMode: routeState.agentMode,
    previewMode: routeState.previewMode,
    visualDriver: routeState.visualDriver ?? null,
    seed: routeState.visualDriver ? readSessionSeed() : null,
    reducedMotion:
      routeState.visualDriver || routeState.sceneConfig
        ? detectReducedMotion()
        : false,
    configurationToken: routeState.sceneConfig ?? null,
  };
}

/**
 * When the engine boots for a route:
 * - `none`: nothing asked for visuals and attract mode is off;
 * - `on-intent`: only attract mode wants them, which is decorative and waits
 *   for the visitor's first gesture or a grace period;
 * - `immediate`: an embed, or a visual-session link with no preset (there is
 *   no launch page to wait for);
 * - `after-launch-paint`: a deep-linked preset or audio source, which waits
 *   for the launch page that names it to paint.
 *
 * A visual-session link (`?driver=` or `?config=`) is real launch intent, like a preset or
 * an audio source. It must boot even where attract mode is off (low-power
 * devices, reduced motion), or the viewer who asked for a stationary preview
 * gets the ordinary home page instead.
 */
export type EngineBootstrap =
  | 'none'
  | 'on-intent'
  | 'immediate'
  | 'after-launch-paint';

export function decideEngineBootstrap(
  routeState: Pick<
    SessionRouteState,
    'presetId' | 'audioSource' | 'previewMode' | 'visualDriver' | 'sceneConfig'
  >,
  attractModeEnabled: boolean,
): EngineBootstrap {
  const visualDriver = routeState.visualDriver ?? null;
  if (routeState.presetId || routeState.audioSource) {
    return routeState.previewMode ? 'immediate' : 'after-launch-paint';
  }
  // A configuration link opens its own session, so it boots like `?driver=`.
  if (visualDriver || routeState.sceneConfig) return 'immediate';
  return attractModeEnabled ? 'on-intent' : 'none';
}

function readSessionSeed(): number | null {
  if (typeof window === 'undefined') return null;
  return parseURLParams().seed;
}

export function getSettingsPresetOptions() {
  return DEFAULT_QUALITY_PRESETS;
}

export function getQualityImpactSummary(preset: QualityPreset) {
  return describeQualityPresetImpact(preset);
}

export type ImageToPresetResponse = {
  description?: string;
  milkSource?: string;
  presetId?: string;
  title?: string;
};

export type ImageToPresetAction =
  | {
      kind: 'generated-source';
      description: string;
      source: string;
      title: string;
    }
  | {
      kind: 'preset-id';
      description: string;
      presetId: string;
    };

export function resolveImageToPresetAction(
  data: ImageToPresetResponse,
): ImageToPresetAction | null {
  const description = data.description?.trim() || 'Generated from image.';
  const source = data.milkSource?.trim();
  if (source) {
    return {
      kind: 'generated-source',
      description,
      source,
      title: data.title?.trim() || 'Image-generated preset',
    };
  }
  const presetId = data.presetId?.trim();
  if (presetId) {
    return {
      kind: 'preset-id',
      description,
      presetId,
    };
  }
  return null;
}
