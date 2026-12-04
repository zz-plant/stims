import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  buildFlashRatingsFeed,
  buildFromRepository,
  contentSha256,
  FEED_PATH,
  matchKey,
} from '../../scripts/generate-flash-ratings-feed.ts';

/**
 * The flash-ratings feed is what other players read to decide whether to warn
 * on a preset. Its one rule that must never break is that an unmeasured
 * preset is absent, not listed as calm: a player that defaulted a listed
 * preset to "fine" would otherwise skip the warning on content nobody has
 * checked.
 */

const profile = (level: 'none' | 'low' | 'medium' | 'high', peak: number) => ({
  flashRiskLevel: level,
  maxTransitionsPerSecondEstimate: peak,
  meanLuminance: 0.2,
  measuredAt: '2026-10-13T00:00:00.000Z',
});

const catalog = {
  presets: [
    {
      id: 'calm',
      title: 'Author - Calm',
      file: '/milkdrop-presets/butterchurn/calm.milk',
      sensoryProfile: profile('none', 0),
    },
    {
      id: 'unmeasured',
      title: 'Author - Never Measured',
      file: '/milkdrop-presets/butterchurn/unmeasured.milk',
    },
    {
      id: 'strobe',
      title: 'Author - Strobe',
      file: '/milkdrop-presets/libraries/projectm-cream-of-the-crop/strobe.milk',
      sensoryProfile: {
        ...profile('high', 12),
        maxLuminanceDelta: 0.6,
        measuredAt: '2026-10-27T00:00:00.000Z',
      },
    },
  ],
};

const readSource = (file: string) => `[preset00]\nfRating=3\nzoom=1 ${file}\n`;

describe('buildFlashRatingsFeed', () => {
  const feed = buildFlashRatingsFeed(catalog, readSource);

  test('leaves unmeasured presets out and says what absence means', () => {
    expect(feed.presets.map((p) => p.id)).not.toContain('unmeasured');
    expect(feed.absentMeans).toBe('unknown');
    expect(feed.coverage).toEqual({
      catalogPresets: 3,
      rated: 2,
      byRating: { high: 1, medium: 0, low: 0, none: 1 },
    });
  });

  test('lists the riskiest presets first and flags the WCAG limit', () => {
    const [first, second] = feed.presets;
    expect(first?.id).toBe('strobe');
    expect(first?.rating).toBe('high');
    expect(first?.overWcagLimit).toBe(true);
    expect(first?.peakFlashesPerSecond).toBe(12);
    expect(first?.maxLuminanceDelta).toBe(0.6);
    expect(first?.source).toBe('projectm-cream-of-the-crop');
    expect(second?.overWcagLimit).toBe(false);
    expect(second?.label).toBe('No flashing measured');
  });

  test('dates the feed by its newest measurement, not the clock', () => {
    expect(feed.updated).toBe('2026-10-27T00:00:00.000Z');
    expect(buildFlashRatingsFeed(catalog, readSource)).toEqual(feed);
  });
});

describe('matchKey', () => {
  test('matches a player file name to the preset name', () => {
    expect(matchKey('presets/Flexi -  Mindblob [Shiny Mix].MILK')).toBe(
      matchKey('Flexi - Mindblob [shiny mix]'),
    );
  });

  test('keeps the prefixes packs use to tell presets apart', () => {
    expect(matchKey('_Geiss - Spiral')).not.toBe(matchKey('Geiss - Spiral'));
  });
});

describe('contentSha256', () => {
  test('ignores line endings, indentation, blank lines and fRating', () => {
    const a = '[preset00]\nfRating=2.000000\nzoom=1.01\n';
    const b = '[preset00]\r\n  fRating=5.000000\r\n\r\nzoom=1.01  \r\n';
    expect(contentSha256(a)).toBe(contentSha256(b));
  });

  test('changes when the preset changes', () => {
    expect(contentSha256('zoom=1.01')).not.toBe(contentSha256('zoom=1.02'));
  });
});

describe('published feed', () => {
  test('matches what the catalog produces', () => {
    // Fails when a flash audit is merged into catalog.json without
    // regenerating the feed: run `bun run generate:flash-ratings`.
    expect(readFileSync(FEED_PATH, 'utf8')).toBe(buildFromRepository());
  });
});
