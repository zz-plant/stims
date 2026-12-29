import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import {
  createBundledCatalogLoader,
  resetSharedBundledCatalogCache,
} from '../../src/js/milkdrop/catalog-store-bundled-loader.ts';
import { replaceProperty } from '../test-helpers.ts';

const originalFetch = globalThis.fetch;
let restoreLocation = () => {};

// The bundled catalog is cached across loader instances so that the several
// stores a session builds do not each refetch it. Tests install a fresh fetch
// mock per case and must not inherit a previous case's cached catalog.
beforeEach(() => {
  resetSharedBundledCatalogCache();
});

afterEach(() => {
  resetSharedBundledCatalogCache();
  mock.restore();
  globalThis.fetch = originalFetch;
  restoreLocation();
  restoreLocation = () => {};
});

test('bundled catalog loader appends certification-only presets when the certification corpus is requested', async () => {
  restoreLocation = replaceProperty(
    window,
    'location',
    new URL('http://localhost/milkdrop/?corpus=certification'),
  );

  const fetchMock = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/milkdrop-presets/catalog.json')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            presets: [
              {
                id: 'rovastar-parallel-universe',
                title: 'Rovastar - Parallel Universe',
                file: '/milkdrop-presets/rovastar-parallel-universe.milk',
              },
            ],
          }),
        ),
      );
    }

    if (
      url.endsWith(
        '/milkdrop-presets/libraries/projectm-cream-of-the-crop/catalog.json',
      )
    ) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            presets: [
              {
                id: '250-wavecode',
                title: '250 Wavecode',
                file: '/milkdrop-presets/libraries/projectm-cream-of-the-crop/250-wavecode.milk',
                tags: ['collection:vendored-projectm'],
                order: 1000,
                certification: 'exploratory',
                corpusTier: 'exploratory',
              },
            ],
          }),
        ),
      );
    }

    if (url.endsWith('/src/data/milkdrop-parity/certification-corpus.json')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            presets: [
              {
                id: 'rovastar-parallel-universe',
                title: 'Rovastar - Parallel Universe',
                file: 'rovastar-parallel-universe.milk',
                fixtureRoot: 'public/milkdrop-presets',
                sourceFamily: 'bundled',
                strata: ['feedback'],
              },
              {
                id: '100-square',
                title: '100 Square',
                file: '100-square.milk',
                fixtureRoot:
                  'tests/fixtures/milkdrop/projectm-upstream/presets/tests',
                sourceFamily: 'projectm-fixture',
                strata: ['geometry'],
              },
            ],
          }),
        ),
      );
    }

    return Promise.reject(new Error(`Unexpected fetch ${url}`));
  });

  globalThis.fetch = fetchMock as unknown as typeof fetch;

  const loader = createBundledCatalogLoader({
    catalogUrl: '/milkdrop-presets/catalog.json',
  });
  const entries = await loader.getBundledCatalog();

  expect(entries.map((entry) => entry.id)).toEqual([
    'rovastar-parallel-universe',
    '250-wavecode',
    '100-square',
  ]);
  expect(entries[1]).toMatchObject({
    id: '250-wavecode',
    file: '/milkdrop-presets/libraries/projectm-cream-of-the-crop/250-wavecode.milk',
    certification: 'exploratory',
    corpusTier: 'exploratory',
  });
  expect(entries[2]).toMatchObject({
    id: '100-square',
    file: '/tests/fixtures/milkdrop/projectm-upstream/presets/tests/100-square.milk',
    certification: 'certified',
    corpusTier: 'certified',
  });
});

test('bundled catalog loader stays on the shipped catalog when no certification corpus is requested', async () => {
  restoreLocation = replaceProperty(
    window,
    'location',
    new URL('http://localhost/milkdrop/'),
  );

  const fetchMock = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/milkdrop-presets/catalog.json')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            presets: [
              {
                id: 'rovastar-parallel-universe',
                title: 'Rovastar - Parallel Universe',
                file: '/milkdrop-presets/rovastar-parallel-universe.milk',
              },
            ],
          }),
        ),
      );
    }

    return Promise.reject(new Error(`Unexpected fetch ${url}`));
  });

  globalThis.fetch = fetchMock as unknown as typeof fetch;

  const loader = createBundledCatalogLoader({
    catalogUrl: '/milkdrop-presets/catalog.json',
    libraryManifestUrls: [],
  });
  const entries = await loader.getBundledCatalog();

  expect(entries.map((entry) => entry.id)).toEqual([
    'rovastar-parallel-universe',
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('bundled catalog loader falls back silently when supplemental library manifests are absent', async () => {
  const warn = console.warn;
  const warnMock = mock(() => {});
  console.warn = warnMock as unknown as typeof console.warn;

  try {
    const fetchMock = mock((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/milkdrop-presets/catalog.json')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              presets: [
                {
                  id: 'rovastar-parallel-universe',
                  title: 'Rovastar - Parallel Universe',
                  file: '/milkdrop-presets/rovastar-parallel-universe.milk',
                },
              ],
            }),
          ),
        );
      }

      return Promise.resolve(new Response('', { status: 404 }));
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const loader = createBundledCatalogLoader({
      catalogUrl: '/milkdrop-presets/catalog.json',
    });
    const entries = await loader.getBundledCatalog();

    expect(entries.map((entry) => entry.id)).toEqual([
      'rovastar-parallel-universe',
    ]);
    expect(warnMock).not.toHaveBeenCalled();
  } finally {
    console.warn = warn;
  }
});
