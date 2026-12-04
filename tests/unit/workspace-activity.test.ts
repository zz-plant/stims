import { describe, expect, test } from 'bun:test';
import type { PresetCatalogEntry } from '../../src/js/frontend/contracts.ts';
import {
  buildStarterPresets,
  formatPresetSupportLabel,
  formatPresetSupportNote,
  mapRuntimeCatalogEntry,
  mergeCatalogActivity,
  pickFavoritePresets,
  pickRecentPresets,
} from '../../src/js/frontend/workspace-helpers.ts';
import type { MilkdropCatalogEntry } from '../../src/js/milkdrop/types.ts';

function createEntry(
  id: string,
  title: string,
  overrides: Partial<PresetCatalogEntry> = {},
): PresetCatalogEntry {
  return {
    id,
    title,
    author: 'Stims',
    tags: [],
    ...overrides,
  };
}

describe('workspace activity helpers', () => {
  test('merges favorite and recent metadata onto the base catalog', () => {
    const merged = mergeCatalogActivity(
      [
        createEntry('signal-bloom', 'Signal Bloom'),
        createEntry('night-drive', 'Night Drive'),
      ],
      [
        createEntry('signal-bloom', 'Signal Bloom', {
          isFavorite: true,
          historyIndex: 0,
          lastOpenedAt: 30,
        }),
        createEntry('custom-echo', 'Custom Echo', {
          isFavorite: true,
          lastOpenedAt: 10,
        }),
      ],
    );

    expect(merged).toEqual([
      expect.objectContaining({
        id: 'signal-bloom',
        isFavorite: true,
        historyIndex: 0,
        lastOpenedAt: 30,
      }),
      expect.objectContaining({
        id: 'night-drive',
      }),
      expect.objectContaining({
        id: 'custom-echo',
        isFavorite: true,
      }),
    ]);
  });

  test('sorts recent presets by history position first', () => {
    const recent = pickRecentPresets([
      createEntry('negative', 'Negative', {
        historyIndex: -1,
        lastOpenedAt: 99,
      }),
      createEntry('third', 'Third', { historyIndex: 2, lastOpenedAt: 20 }),
      createEntry('first', 'First', { historyIndex: 0, lastOpenedAt: 10 }),
      createEntry('second', 'Second', { historyIndex: 1, lastOpenedAt: 30 }),
      createEntry('ignored', 'Ignored'),
    ]);

    expect(recent.map((entry) => entry.id)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });

  test('sorts favorite presets by recency and fallback title order', () => {
    const favorites = pickFavoritePresets([
      createEntry('gamma', 'Gamma', { isFavorite: true, lastOpenedAt: 20 }),
      createEntry('beta', 'Beta', { isFavorite: true, lastOpenedAt: 20 }),
      createEntry('alpha', 'Alpha', { isFavorite: true, lastOpenedAt: 40 }),
      createEntry('plain', 'Plain'),
    ]);

    expect(favorites.map((entry) => entry.id)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
  });

  test('prefers measured and runtime-only WebGPU messaging over optimistic fidelity copy', () => {
    const runtimeOnly = createEntry('runtime-only', 'Runtime Only', {
      expectedFidelityClass: 'exact',
      supports: { webgpu: true },
      visualCertification: {
        status: 'uncertified',
        measured: false,
        source: 'inferred',
        fidelityClass: 'partial',
        visualEvidenceTier: 'runtime',
        requiredBackend: 'webgpu',
        actualBackend: null,
        reasons: ['No measured WebGPU reference capture is recorded yet.'],
      },
    });
    const measured = createEntry('measured', 'Measured', {
      expectedFidelityClass: 'near-exact',
      supports: { webgpu: true },
      visualCertification: {
        status: 'certified',
        measured: true,
        source: 'reference-suite',
        fidelityClass: 'near-exact',
        visualEvidenceTier: 'visual',
        requiredBackend: 'webgpu',
        actualBackend: 'webgpu',
        reasons: [],
      },
    });

    expect(formatPresetSupportLabel(runtimeOnly)).toBe('Runtime checked');
    expect(formatPresetSupportNote(runtimeOnly)).toBe(
      'Runs on WebGPU, but measured parity is still pending.',
    );
    expect(formatPresetSupportLabel(measured)).toBe('Measured parity');
    expect(formatPresetSupportNote(measured)).toBe(
      'Measured against the reference render on WebGPU.',
    );
  });

  test('keeps visual certification metadata when mapping runtime catalog entries', () => {
    const runtimeEntry = {
      id: 'noise-pass',
      title: 'Noise Pass',
      author: 'Stims',
      bundledFile: '/milkdrop-presets/noise-pass.milk',
      tags: ['feedback'],
      isFavorite: false,
      historyIndex: 0,
      lastOpenedAt: 12,
      fidelityClass: 'partial',
      supports: {
        webgl: {
          status: 'supported',
          reasons: [],
          evidence: [],
          requiredFeatures: [],
          unsupportedFeatures: [],
        },
        webgpu: {
          status: 'supported',
          reasons: [],
          evidence: [],
          requiredFeatures: [],
          unsupportedFeatures: [],
        },
      },
      visualCertification: {
        status: 'uncertified',
        measured: false,
        source: 'inferred',
        fidelityClass: 'partial',
        visualEvidenceTier: 'runtime',
        requiredBackend: 'webgpu',
        actualBackend: null,
        reasons: ['No measured WebGPU reference capture is recorded yet.'],
      },
    } as unknown as MilkdropCatalogEntry;

    expect(mapRuntimeCatalogEntry(runtimeEntry)).toEqual(
      expect.objectContaining({
        expectedFidelityClass: 'partial',
        visualCertification: runtimeEntry.visualCertification,
        supports: { webgl: true, webgpu: true },
      }),
    );
  });

  test('keeps the base entry when the activity list agrees with it', () => {
    const base = createEntry('signal-bloom', 'Signal Bloom', {
      isFavorite: true,
      historyIndex: 2,
      lastOpenedAt: 40,
    });
    const agreeing = createEntry('signal-bloom', 'Signal Bloom', {
      isFavorite: true,
      historyIndex: 2,
      lastOpenedAt: 40,
    });
    const [kept] = mergeCatalogActivity([base], [agreeing]);
    expect(kept).toBe(base);

    const opened = createEntry('signal-bloom', 'Signal Bloom', {
      isFavorite: true,
      historyIndex: 0,
      lastOpenedAt: 90,
    });
    const [merged] = mergeCatalogActivity([base], [opened]);
    expect(merged).not.toBe(base);
    expect(merged).toEqual({ ...base, historyIndex: 0, lastOpenedAt: 90 });
  });

  test('maps an unchanged runtime entry to the same catalog entry', () => {
    const runtimeEntry = {
      id: 'noise-pass',
      title: 'Noise Pass',
      author: 'Geiss',
      bundledFile: '/milkdrop-presets/noise-pass.milk',
      tags: [],
    } as unknown as MilkdropCatalogEntry;
    const mapped = mapRuntimeCatalogEntry(runtimeEntry);
    expect(mapRuntimeCatalogEntry(runtimeEntry)).toBe(mapped);
    expect(mapped.authorUrl).toBe('http://www.geisswerks.com/milkdrop/');

    // A patched entry is a new object and maps afresh.
    const patched = { ...runtimeEntry, title: 'Noise Pass 2' };
    const remapped = mapRuntimeCatalogEntry(patched);
    expect(remapped).not.toBe(mapped);
    expect(remapped.title).toBe('Noise Pass 2');
  });

  test('starter picks prefer fidelity, then recency, then catalog order', () => {
    const picks = buildStarterPresets([
      createEntry('popular-plain', 'Plain', { tags: ['popular'] }),
      createEntry('popular-exact', 'Exact', {
        tags: ['popular'],
        visualCertification: {
          fidelityClass: 'exact',
        } as PresetCatalogEntry['visualCertification'],
      }),
      createEntry('space-first', 'First', { tags: ['space'] }),
      createEntry('space-recent', 'Recent', {
        tags: ['moody'],
        historyIndex: 1,
      }),
      createEntry('space-older', 'Older', { tags: ['space'], historyIndex: 4 }),
      createEntry('lasers-first', 'Lasers A', { tags: ['lasers'] }),
      createEntry('lasers-second', 'Lasers B', { tags: ['lasers'] }),
      // Tagged for two categories: the first category to pick it keeps it.
      createEntry('classic-and-popular', 'Both', {
        tags: ['popular', 'collection:classic-milkdrop'],
      }),
    ]);
    expect(
      Object.fromEntries(picks.map(({ key, preset }) => [key, preset.id])),
    ).toEqual({
      popular: 'popular-exact',
      classic: 'classic-and-popular',
      lasers: 'lasers-first',
      space: 'space-recent',
    });
  });
});
