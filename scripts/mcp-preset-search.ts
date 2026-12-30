/**
 * What `search_presets` matches on, beyond titles: the colors and motion in
 * `preset-descriptions.json` and the measured flashing in the catalog.
 *
 * An AI asked for "something slow and blue" has no use for title matches.
 * The descriptions already exist for the site's visual search; this puts them
 * in the words people use and ranks presets by how many of the query's words
 * they answer.
 */
import type { PresetSensoryProfile } from '../src/js/core/sensory-profile.ts';

export interface SearchablePreset {
  id: string;
  title: string;
  author?: string;
  tags?: string[];
  curatedRank?: number;
  sensoryProfile?: PresetSensoryProfile;
}

export interface PresetSearchHit {
  id: string;
  title: string;
  author?: string;
  match: 'title' | 'author' | 'tags' | 'look';
  look?: string;
  /** Measured calm enough for an AI to put on somebody's screen. */
  playsOnScreen: boolean;
}

/** The descriptions' terms, in words people ask with. */
const LOOK_WORDS: Array<[phrase: string, words: string]> = [
  ['static', 'still slow calm gentle quiet'],
  ['subtle motion', 'slow calm gentle quiet'],
  ['high motion', 'fast busy energetic wild'],
  ['smooth gradients', 'soft smooth'],
  ['dense edges', 'detailed intricate sharp'],
  ['monochrome neutral', 'gray grey white black monochrome'],
  ['orange', 'warm gold yellow amber'],
  ['red', 'warm crimson'],
  ['blue', 'cool cold'],
];

/**
 * The rule the tab applies (`mayShowPreset` in frontend/stage-link), so a
 * search does not offer what the screen will refuse. A test holds the two
 * together; importing the real one would pull `flash-guard`'s built files
 * into the Worker bundle.
 */
export function playsOnScreen(
  profile: PresetSensoryProfile | undefined,
): boolean {
  return (
    profile?.flashRiskLevel === 'none' || profile?.flashRiskLevel === 'low'
  );
}

/** "dominant blue-dominant palette, smooth gradients, static" →
 * "blue, smooth gradients, static, very dark". */
export function describeLook(
  description: string | undefined,
  profile: PresetSensoryProfile | undefined,
): string | undefined {
  if (!description) return undefined;
  const look = description
    .replace(/^dominant /, '')
    .replace(/(\w+)-(?:dominant|centered) palette/, '$1');
  const luminance = profile?.meanLuminance;
  if (luminance === undefined) return look;
  const light =
    luminance < 0.05 ? 'very dark' : luminance > 0.4 ? 'bright' : null;
  return light ? `${look}, ${light}` : look;
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);

export function searchPresets(
  presets: readonly SearchablePreset[],
  descriptions: Readonly<Record<string, string>>,
  query: string,
  limit: number,
): { hits: PresetSearchHit[]; partial: boolean } {
  const phrase = query.toLowerCase();
  const words = [...new Set(wordsOf(query))];
  const found: Array<{ hit: PresetSearchHit; score: number; rank: number }> =
    [];

  for (const preset of presets) {
    const title = preset.title.toLowerCase();
    const author = (preset.author ?? '').toLowerCase();
    const tags = (preset.tags ?? []).join(' ').toLowerCase();
    const look = describeLook(descriptions[preset.id], preset.sensoryProfile);
    const lookWords = new Set(
      look
        ? [
            ...wordsOf(look),
            ...LOOK_WORDS.filter(([term]) => look.includes(term)).flatMap(
              ([, more]) => more.split(' '),
            ),
          ]
        : [],
    );

    const whole = title.includes(phrase)
      ? 'title'
      : author.includes(phrase)
        ? 'author'
        : tags.includes(phrase)
          ? 'tags'
          : null;
    let matched = 0;
    let match: PresetSearchHit['match'] | null = whole;
    for (const word of words) {
      const where = title.includes(word)
        ? 'title'
        : author.includes(word)
          ? 'author'
          : tags.includes(word)
            ? 'tags'
            : lookWords.has(word)
              ? 'look'
              : null;
      if (!where) continue;
      matched += 1;
      match ??= where;
    }
    if (!match) continue;

    found.push({
      hit: {
        id: preset.id,
        title: preset.title,
        author: preset.author,
        match,
        ...(look ? { look } : {}),
        playsOnScreen: playsOnScreen(preset.sensoryProfile),
      },
      score: whole ? words.length : matched,
      rank: preset.curatedRank ?? Number.POSITIVE_INFINITY,
    });
  }

  const best = found.reduce((most, { score }) => Math.max(most, score), 0);
  return {
    hits: found
      .filter(({ score }) => score === best)
      .sort(
        (a, b) =>
          Number(b.hit.playsOnScreen) - Number(a.hit.playsOnScreen) ||
          a.rank - b.rank,
      )
      .slice(0, limit)
      .map(({ hit }) => hit),
    partial: best < words.length,
  };
}
