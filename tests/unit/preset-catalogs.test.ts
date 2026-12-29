import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { relative } from 'node:path';
import { mergeProfiles } from '../../scripts/merge-flash-audit.ts';
import {
  presetCatalogPaths,
  readBrowsablePresets,
  uniquePresets,
} from '../../scripts/preset-catalogs.ts';
import type { PresetSensoryProfile } from '../../src/js/core/sensory-profile.ts';
import {
  mapRuntimeCatalogEntry,
  passesFlashPreference,
} from '../../src/js/frontend/workspace-helpers.ts';
import { loadMergedBundledCatalog } from '../../src/js/milkdrop/catalog-bundled-pipeline.ts';
import { DEFAULT_LIBRARY_MANIFEST_URLS } from '../../src/js/milkdrop/catalog-store-bundled-loader.ts';
import { toBundledCatalogEntryFromManifest } from '../../src/js/milkdrop/catalog-store-projection.ts';

const PUBLIC_DIR = `${import.meta.dir}/../../public`;

type Entry = { id: string; sensoryProfile?: PresetSensoryProfile };

const high: PresetSensoryProfile = {
  flashRiskLevel: 'high',
  maxTransitionsPerSecondEstimate: 9,
  meanLuminance: 0.4,
  measuredAt: '2026-12-25T05:00:00.000Z',
};

describe('the presets the flash audit covers', () => {
  test('reads the same catalog files, in the same order, as the app', () => {
    expect(
      presetCatalogPaths().map((path) => `/${relative(PUBLIC_DIR, path)}`),
    ).toEqual([
      '/milkdrop-presets/catalog.json',
      ...DEFAULT_LIBRARY_MANIFEST_URLS,
    ]);
  });

  test('covers library presets, and each id once', () => {
    const presets = readBrowsablePresets<{ id: string; file: string }>();
    expect(presets.some((p) => p.file.includes('/libraries/'))).toBe(true);
    expect(new Set(presets.map((p) => p.id)).size).toBe(presets.length);
  });

  test('keeps the first entry when two catalogs share an id', () => {
    expect(
      uniquePresets([
        [{ id: 'a', from: 'catalog' }],
        [
          { id: 'a', from: 'library' },
          { id: 'b', from: 'library' },
        ],
      ]),
    ).toEqual([
      { id: 'a', from: 'catalog' },
      { id: 'b', from: 'library' },
    ]);
  });
});

describe('merging ratings into several catalogs', () => {
  test('rates a preset in every catalog that has it, and counts it once', () => {
    const catalogs: Entry[][] = [
      [{ id: 'a' }],
      [{ id: 'a' }, { id: 'b' }],
      [{ id: 'c' }],
    ];
    const result = mergeProfiles(catalogs, new Map([['a', high]]));
    expect(catalogs[0]?.[0]).toEqual({ id: 'a', sensoryProfile: high });
    expect(catalogs[1]?.[0]).toEqual({ id: 'a', sensoryProfile: high });
    expect(catalogs[1]?.[1]).toEqual({ id: 'b' });
    expect(result).toMatchObject({
      changed: 1,
      unchanged: 0,
      dropped: 0,
      dirty: [true, true, false],
    });
  });

  test('drops a rating the audit could not judge again', () => {
    const catalogs: Entry[][] = [[{ id: 'a', sensoryProfile: high }]];
    const result = mergeProfiles(catalogs, new Map(), new Set(['a']));
    expect(catalogs[0]?.[0]).toEqual({ id: 'a' });
    expect(result).toMatchObject({ dropped: 1, dirty: [true] });
  });
});

describe('a rated library preset in the app', () => {
  const fetchSpy = spyOn(globalThis, 'fetch');
  afterEach(() => fetchSpy.mockReset());

  test('is hidden by Reduce flashing like one from catalog.json', async () => {
    const files: Record<string, unknown> = {
      '/catalog.json': { presets: [] },
      '/library.json': {
        certification: 'exploratory',
        presets: [
          { id: 'flashy', title: 'F', file: '/f.milk', sensoryProfile: high },
          { id: 'unrated', title: 'U', file: '/u.milk' },
        ],
      },
    };
    fetchSpy.mockImplementation((async (url: unknown) =>
      Response.json(files[String(url)])) as unknown as typeof fetch);
    const merged = await loadMergedBundledCatalog({
      catalogUrl: '/catalog.json',
      libraryManifestUrls: ['/library.json'],
      useCertificationCorpus: false,
    });
    const shown = merged.map((entry) =>
      mapRuntimeCatalogEntry(toBundledCatalogEntryFromManifest(entry, null, 0)),
    );
    expect(
      shown.filter((e) => passesFlashPreference(e, true)).map((e) => e.id),
    ).toEqual(['unrated']);
    expect(shown.filter((e) => passesFlashPreference(e, false))).toHaveLength(
      2,
    );
  });
});
