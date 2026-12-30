import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APP_ROOT_SELECTOR,
  NOSCRIPT_FALLBACK_SELECTOR,
  onRequest,
} from '../../functions/_middleware.ts';
import {
  AUTHOR_SLUGS,
  DISCOVER_ROUTES,
  DISCOVER_SLUGS,
  isAllowedAuthorSlug,
  isAllowedDiscoverSlug,
} from '../../functions/discover-slugs.ts';
import {
  __resetPresetMetaForTest,
  NOINDEX,
  type PresetMetaTable,
} from '../../functions/shared/preset-meta.ts';
import { SITE_INDEX_SECTIONS } from '../../functions/shared/site-index.ts';
import { buildEmbedUrl } from '../../src/js/core/embed-snippet.ts';

// The edge middleware is the only thing standing between 1,787 preset URLs
// and a collapsed root canonical — and until now it had zero test coverage,
// so a silent no-op would have shipped unnoticed. Most tests here install a
// recording mock HTMLRewriter: selectors and handlers are captured, then
// invoked against fake elements to assert the values the middleware would
// write. The shipped-shell tests at the end run Bun's real HTMLRewriter over
// index.html, because which elements a selector matches is the behaviour.

type FakeElement = {
  attributes: Map<string, string>;
  innerContent: string | null;
  appended: string[];
  prepended: string[];
  removed: boolean;
  setAttribute: (name: string, value: string) => void;
  setInnerContent: (value: string) => void;
  append: (value: string, options?: { html?: boolean }) => void;
  prepend: (value: string, options?: { html?: boolean }) => void;
  remove: () => void;
};

function createFakeElement(): FakeElement {
  const el: FakeElement = {
    attributes: new Map(),
    innerContent: null,
    appended: [],
    prepended: [],
    removed: false,
    setAttribute(name, value) {
      el.attributes.set(name, value);
    },
    setInnerContent(value) {
      el.innerContent = value;
    },
    append(value) {
      el.appended.push(value);
    },
    prepend(value) {
      el.prepended.push(value);
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

type HandlerRecord = {
  selector: string;
  handler: { element?: (el: FakeElement) => void };
};

let recordedHandlers: HandlerRecord[] = [];
let transformCalls = 0;

class MockHTMLRewriter {
  on(selector: string, handler: HandlerRecord['handler']) {
    recordedHandlers.push({ selector, handler });
    return this;
  }

  transform(response: Response) {
    transformCalls += 1;
    return response;
  }
}

function applyHandlers(selector: string): FakeElement {
  const el = createFakeElement();
  for (const record of recordedHandlers) {
    if (record.selector === selector) {
      record.handler.element?.(el);
    }
  }
  return el;
}

function htmlResponse() {
  return new Response('<html><head></head><body></body></html>', {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'SAMEORIGIN',
    },
  });
}

function makeContext(url: string, presetMeta?: Record<string, unknown>) {
  return {
    request: new Request(url),
    next: () => Promise.resolve(htmlResponse()),
    env: {
      ASSETS: {
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify(presetMeta ?? {}), {
              status: presetMeta ? 200 : 404,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      },
    },
  };
}

/**
 * How the deployed Worker actually behaves: static assets have a file at `/`
 * and nothing at /discover/* or /author/*, and there is no SPA fallback, so
 * `next()` answers 404 with an empty body. Tests using `makeContext` above
 * mock `next()` as always returning the shell (the old Pages behaviour), which
 * is how a live outage of every curated hub page went unnoticed.
 */
function makeWorkerAssetsContext(url: string) {
  const assetsFetched: string[] = [];
  const context = {
    request: new Request(url),
    next: () => Promise.resolve(new Response(null, { status: 404 })),
    env: {
      ASSETS: {
        fetch: (request: Request) => {
          const path = new URL(request.url).pathname;
          assetsFetched.push(path);
          return Promise.resolve(
            path === '/' ? htmlResponse() : new Response(null, { status: 404 }),
          );
        },
      },
    },
  };
  return { context, assetsFetched };
}

const globalWithRewriter = globalThis as { HTMLRewriter?: unknown };
let originalRewriter: unknown;

beforeEach(() => {
  recordedHandlers = [];
  transformCalls = 0;
  originalRewriter = globalWithRewriter.HTMLRewriter;
  globalWithRewriter.HTMLRewriter = MockHTMLRewriter;
  // The preset-meta memo is per-isolate in production; bun shares one
  // process across test files, so each test needs a clean table.
  __resetPresetMetaForTest();
});

afterEach(() => {
  globalWithRewriter.HTMLRewriter = originalRewriter;
});

describe('discover slug allowlist', () => {
  test('accepts curated slugs and rejects arbitrary ones', () => {
    for (const slug of DISCOVER_SLUGS) {
      expect(isAllowedDiscoverSlug(slug)).toBe(true);
    }
    expect(isAllowedDiscoverSlug('totally-made-up-topic')).toBe(false);
    expect(isAllowedDiscoverSlug('')).toBe(false);
  });

  test('accepts only curated author slugs', () => {
    for (const slug of AUTHOR_SLUGS) {
      expect(isAllowedAuthorSlug(slug)).toBe(true);
    }
    expect(isAllowedAuthorSlug('made-up-author')).toBe(false);
  });
});

describe('/discover/<slug> middleware', () => {
  test('rewrites canonical, title, and description for an allowlisted slug', async () => {
    await onRequest(makeContext('https://toil.fyi/discover/fractal'));

    expect(transformCalls).toBe(1);

    const canonical = applyHandlers('link[rel="canonical"]');
    expect(canonical.attributes.get('href')).toBe(
      'https://toil.fyi/discover/fractal',
    );

    const title = applyHandlers('title');
    expect(title.innerContent).toContain('Fractal MilkDrop Presets');

    const description = applyHandlers('meta[name="description"]');
    expect(description.attributes.get('content')?.toLowerCase()).toContain(
      'fractal',
    );

    const head = applyHandlers('head');
    expect(head.appended.join('')).toContain('application/ld+json');
  });

  test('a retired slug redirects permanently to the page that replaced it', async () => {
    const response = await onRequest(
      makeContext('https://toil.fyi/discover/webgpu-showcase?audio=demo'),
    );

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(
      'https://toil.fyi/discover/hall-of-fame?audio=demo',
    );
    expect(transformCalls).toBe(0);
  });

  test('the empty retro hub redirects to the full index', async () => {
    const response = await onRequest(
      makeContext('https://toil.fyi/discover/retro'),
    );

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe('https://toil.fyi/presets/');
  });

  test('writes every preset in the collection into #app, outside <noscript>', async () => {
    const fractalBit =
      1 << DISCOVER_ROUTES.findIndex((r) => r.slug === 'fractal');
    await onRequest(
      makeContext('https://toil.fyi/discover/fractal', {
        'mandel-b': ['Mandel B', 'Geiss', 0, fractalBit],
        'mandel-a': ['Mandel A', '', 0, fractalBit, NOINDEX],
        'tunnel-only': ['Tunnel Only', 'Geiss', 0, 0],
      } satisfies PresetMetaTable),
    );

    const app = applyHandlers(APP_ROOT_SELECTOR).prepended.join('');
    expect(app).toContain(
      '<h2 id="stims-collection-heading">All 2 presets</h2>',
    );
    // A–Z, with the credit on a topic page; a noindex preset is still part
    // of the collection Browse shows, so it is listed too.
    expect(app).toContain(
      '<ul><li><a href="/?preset=mandel-a">Mandel A</a></li><li><a href="/?preset=mandel-b">Mandel B</a> <span>by Geiss</span></li></ul>',
    );
    expect(app).not.toContain('tunnel-only');
    expect(
      applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join(''),
    ).not.toContain('?preset=');
  });

  test('leaves non-allowlisted slugs untouched — no doorway-page generation', async () => {
    const response = await onRequest(
      makeContext('https://toil.fyi/discover/some-random-invented-slug'),
    );

    expect(transformCalls).toBe(0);
    expect(recordedHandlers).toHaveLength(0);
    expect(response.status).toBe(200);
  });
});

describe('curated routes on Worker static assets (no SPA fallback)', () => {
  test.each([
    'https://toil.fyi/discover/fractal',
    'https://toil.fyi/author/geiss',
  ])('%s serves the app shell with 200 and its own metadata', async (url) => {
    const { context, assetsFetched } = makeWorkerAssetsContext(url);
    const response = await onRequest(context);

    expect(response.status).toBe(200);
    // The catalog table for the hub's list, then the shell.
    expect(assetsFetched).toEqual(['/preset-meta.json', '/']);
    expect(transformCalls).toBe(1);
    expect(applyHandlers('link[rel="canonical"]').attributes.get('href')).toBe(
      url,
    );
  });

  test.each([
    'https://toil.fyi/discover/some-random-invented-slug',
    'https://toil.fyi/author/made-up-author',
    'https://toil.fyi/anything-else',
  ])(
    '%s stays a 404 so arbitrary paths cannot become doorway pages',
    async (url) => {
      const { context, assetsFetched } = makeWorkerAssetsContext(url);
      const response = await onRequest(context);

      expect(response.status).toBe(404);
      expect(assetsFetched).not.toContain('/');
      expect(transformCalls).toBe(0);
    },
  );
});

describe('paths with no file on Worker static assets', () => {
  /** The asset layer: /404 is a page, `headers` go on everything else. */
  const missing = (path: string, headers: Record<string, string>) => ({
    request: new Request(`https://toil.fyi${path}`),
    next: () => Promise.resolve(new Response(null, { status: 404, headers })),
    env: {
      ASSETS: {
        fetch: (request: Request) =>
          Promise.resolve(
            new URL(request.url).pathname === '/404'
              ? new Response('Nothing here', {
                  headers: { 'content-type': 'text/html; charset=utf-8' },
                })
              : new Response(null, { status: 404 }),
          ),
      },
    },
  });

  test('a missing hashed file is never kept by a browser', async () => {
    const response = await onRequest(
      missing('/assets/app-12345678.js', {
        'cache-control': 'public, max-age=31536000, immutable',
      }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('anything else missing gets the 404 page, fresh each time', async () => {
    const response = await onRequest(
      missing('/textures/none.png', {
        'cache-control': 'public, max-age=86400',
      }),
    );

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Nothing here');
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=0, must-revalidate',
    );
  });

  test('an answer that explains its own 404 is left as it is', async () => {
    const context = missing('/api/oembed', {});
    context.next = () =>
      Promise.resolve(Response.json({ error: 'gone' }, { status: 404 }));

    const response = await onRequest(context);

    expect(await response.json()).toEqual({ error: 'gone' });
  });
});

describe('the /milkdrop/ alias on Worker static assets', () => {
  // The app's old address. The build puts no file there, so on the deployed
  // Worker `next()` answers 404 with an empty body, which is what old links
  // got until the edge redirected them.
  test.each([
    ['https://toil.fyi/milkdrop/', 'https://toil.fyi/'],
    ['https://toil.fyi/milkdrop', 'https://toil.fyi/'],
    [
      'https://toil.fyi/milkdrop/?preset=eos-glowsticks-v2-03-music&audio=demo',
      'https://toil.fyi/?preset=eos-glowsticks-v2-03-music&audio=demo',
    ],
    ['https://toil.fyi/milkdrop?preset=x', 'https://toil.fyi/?preset=x'],
  ])('%s redirects permanently to %s', async (from, to) => {
    const { context, assetsFetched } = makeWorkerAssetsContext(from);
    const response = await onRequest(context);

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(to);
    expect(assetsFetched).toEqual([]);
    expect(transformCalls).toBe(0);
  });

  test.each([
    'https://toil.fyi/milkdrop/anything-else',
    'https://toil.fyi/milkdropx',
  ])('%s is not the alias and keeps its 404', async (url) => {
    const { context } = makeWorkerAssetsContext(url);
    const response = await onRequest(context);

    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });
});

describe('the /author and /discover parents', () => {
  // Neither has a page of its own; /presets/ lists both groups of hubs.
  test.each([
    ['https://toil.fyi/author', 'https://toil.fyi/presets/#authors'],
    ['https://toil.fyi/author/', 'https://toil.fyi/presets/#authors'],
    ['https://toil.fyi/discover', 'https://toil.fyi/presets/#collections'],
    ['https://toil.fyi/discover/', 'https://toil.fyi/presets/#collections'],
  ])('%s redirects permanently to %s', async (from, to) => {
    const { context, assetsFetched } = makeWorkerAssetsContext(from);
    const response = await onRequest(context);

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(to);
    expect(assetsFetched).toEqual([]);
  });

  test('an unknown hub slug keeps its 404', async () => {
    const { context } = makeWorkerAssetsContext(
      'https://toil.fyi/author/not-a-real-author',
    );
    const response = await onRequest(context);

    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });
});

describe('/author/<slug> middleware', () => {
  test('rewrites a curated author page with person-backed metadata', async () => {
    await onRequest(makeContext('https://toil.fyi/author/geiss'));

    expect(transformCalls).toBe(1);
    expect(applyHandlers('title').innerContent).toContain(
      'Geiss MilkDrop Presets',
    );
    expect(applyHandlers('link[rel="canonical"]').attributes.get('href')).toBe(
      'https://toil.fyi/author/geiss',
    );
    expect(applyHandlers('head').appended.join('')).toContain(
      '"@type":"Person"',
    );
  });

  test('leaves unknown author slugs consolidated onto the root page', async () => {
    const response = await onRequest(
      makeContext('https://toil.fyi/author/made-up-author'),
    );

    expect(transformCalls).toBe(0);
    expect(response.status).toBe(200);
  });
});

/** The JSON-LD graph the middleware appended to <head>, by node type. */
function appendedGraph(): Record<string, Record<string, unknown>> {
  const script = applyHandlers('head')
    .appended.join('')
    .match(/<script type="application\/ld\+json">(.*?)<\/script>/su)?.[1];
  const nodes = JSON.parse(script ?? '{}')['@graph'] as Array<
    Record<string, unknown>
  >;
  return Object.fromEntries(nodes.map((node) => [node['@type'], node]));
}

const crumbUrls = (node: Record<string, unknown> | undefined) =>
  ((node?.itemListElement ?? []) as Array<{ item: string }>).map(
    (crumb) => crumb.item,
  );

describe('structured data the edge writes', () => {
  const META = {
    pair: ['Stahlregen + Geiss - Pair', 'Stahlregen + Geiss', 0, 0b101],
    nobody: ['Nobody', ''],
  };

  test('a preset page credits each hand and crumbs through /presets/', async () => {
    await onRequest(makeContext('https://toil.fyi/?preset=pair', META));

    const graph = appendedGraph();
    const artwork = graph.VisualArtwork as {
      artist: unknown[];
      genre: unknown;
    };
    expect(artwork.artist).toEqual([
      {
        '@type': 'Person',
        name: 'Stahlregen',
        '@id': 'https://toil.fyi/author/stahlregen#person',
        url: 'https://toil.fyi/author/stahlregen',
      },
      {
        '@type': 'Person',
        name: 'Geiss',
        '@id': 'https://toil.fyi/author/geiss#person',
        url: 'https://toil.fyi/author/geiss',
      },
    ]);
    expect(artwork.genre).toEqual(['Audio-Reactive', 'Fractal']);
    expect(crumbUrls(graph.BreadcrumbList)).toEqual([
      'https://toil.fyi/',
      'https://toil.fyi/presets/',
      'https://toil.fyi/?preset=pair',
    ]);
  });

  test('a preset page links its topic hubs and names them in its description', async () => {
    await onRequest(makeContext('https://toil.fyi/?preset=pair', META));

    const crawlerCopy = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join(
      '',
    );
    expect(crawlerCopy).toContain(
      '<a href="/discover/fractal">Fractal MilkDrop Presets</a>',
    );
    expect(crawlerCopy).toContain(
      '<a href="/discover/audio-reactive">Audio-Reactive MilkDrop Presets</a>',
    );
    expect(
      applyHandlers('meta[name="description"]').attributes.get('content'),
    ).toContain('a MilkDrop preset in the Fractal collection.');
  });

  test('a preset with no topics or credit claims neither', async () => {
    await onRequest(makeContext('https://toil.fyi/?preset=nobody', META));

    const artwork = appendedGraph().VisualArtwork;
    expect(artwork).not.toHaveProperty('artist');
    expect(artwork).not.toHaveProperty('genre');
    expect(
      applyHandlers('meta[name="description"]').attributes.get('content'),
    ).toStartWith('Nobody — a MilkDrop preset. It reacts');
    expect(
      applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join(''),
    ).not.toContain('/discover/');
  });

  test('an author page shares its person with the presets that credit them', async () => {
    await onRequest(makeContext('https://toil.fyi/author/geiss', META));

    const graph = appendedGraph();
    const page = graph.CollectionPage as {
      about: { '@id': string };
      isPartOf: { '@id': string };
      mainEntity: { numberOfItems: number; itemListElement: { url: string }[] };
    };
    expect(page.about['@id']).toBe('https://toil.fyi/author/geiss#person');
    expect(page.isPartOf['@id']).toBe('https://toil.fyi/#website');
    expect(page.mainEntity.numberOfItems).toBe(1);
    expect(page.mainEntity.itemListElement[0]?.url).toBe(
      'https://toil.fyi/?preset=pair',
    );
    expect(crumbUrls(graph.BreadcrumbList)).toEqual([
      'https://toil.fyi/',
      'https://toil.fyi/presets/',
      'https://toil.fyi/author/geiss',
    ]);
  });
});

describe('/?preset=<id> middleware', () => {
  test('sets a per-preset canonical and title for a known preset', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=test-preset', {
        'test-preset': ['Test Preset', 'Test Author'],
      }),
    );

    expect(transformCalls).toBe(1);

    const canonical = applyHandlers('link[rel="canonical"]');
    expect(canonical.attributes.get('href')).toBe(
      'https://toil.fyi/?preset=test-preset',
    );

    const title = applyHandlers('title');
    expect(title.innerContent).toContain('Test Preset');
    expect(title.innerContent).toContain('Test Author');

    const ogUrl = applyHandlers('meta[property="og:url"]');
    expect(ogUrl.attributes.get('content')).toBe(
      'https://toil.fyi/?preset=test-preset',
    );

    const ogImage = applyHandlers('meta[property="og:image"]');
    expect(ogImage.attributes.get('content')).toBe(
      'https://toil.fyi/api/og-preset?id=test-preset',
    );

    // og:image:url and og:image:secure_url are the same image struct as
    // og:image. Leaving the static aliases in place would make
    // secure_url-preferring unfurlers (Facebook, LinkedIn) show the generic
    // card, so the middleware must rewrite them, not append duplicates.
    for (const alias of ['og:image:url', 'og:image:secure_url']) {
      const aliasEl = applyHandlers(`meta[property="${alias}"]`);
      expect(aliasEl.attributes.get('content')).toBe(
        'https://toil.fyi/api/og-preset?id=test-preset',
      );
    }

    const twitterImage = applyHandlers('meta[name="twitter:image"]');
    expect(twitterImage.attributes.get('content')).toBe(
      'https://toil.fyi/api/og-preset?id=test-preset',
    );

    // The shell declares its static PNG card's type. The preset card is a
    // JPEG, or that PNG when rendering fails, so a parser trusting either
    // declared type would reject one of the two.
    const ogImageType = applyHandlers('meta[property="og:image:type"]');
    expect(ogImageType.removed).toBe(true);
    expect(ogImageType.attributes.has('content')).toBe(false);

    const head = applyHandlers('head');
    expect(head.appended[0]).not.toContain('og:image:url');
    expect(head.appended[0]).not.toContain('og:image:secure_url');
    expect(head.appended[0]).not.toContain('twitter:player');
    expect(head.appended[0]).not.toContain('property="og:video"');
  });

  test('server-renders an indexable body: image, author link, sibling presets', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=geiss-one', {
        'geiss-one': ['Geiss - One', 'Geiss'],
        'geiss-two': ['Geiss - Two', 'Geiss'],
        'geiss-three': ['Geiss - Three', 'Geiss'],
        'flexi-one': ['Flexi - One', 'Flexi'],
      }),
    );

    const body = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join('');
    // The heading drops the "Geiss - " prefix the byline already carries.
    expect(body).toContain('<h1>One</h1>');
    expect(body).toContain(
      '<p>A MilkDrop preset by <a href="/author/geiss">Geiss</a>.</p>',
    );
    expect(body).toContain(
      '<img src="https://toil.fyi/api/og-preset?id=geiss-one"',
    );
    // Byline links the curated author page, whose route knows the author.
    expect(body).toContain('href="/author/geiss"');
    // Siblings by the same author are linked; other authors' presets are not.
    expect(body).toContain('href="/?preset=geiss-two"');
    expect(body).toContain('href="/?preset=geiss-three"');
    expect(body).not.toContain('flexi-one');
    // ...and the preset never links to itself.
    expect(body).not.toContain('href="/?preset=geiss-one"');
  });

  test('links each hand of a credit chain and lists more by each', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=pair', {
        pair: ['Stahlregen + Geiss - Pair', 'Stahlregen + Geiss'],
        'geiss-one': ['Geiss - One', 'Geiss'],
        'stahlregen-one': ['Stahlregen - One', 'Stahlregen'],
      }),
    );

    const body = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join('');
    expect(body).toContain(
      '<p>A MilkDrop preset by <a href="/author/stahlregen">Stahlregen</a> + <a href="/author/geiss">Geiss</a>.</p>',
    );
    expect(body).toContain(
      '<h2>More presets by Stahlregen</h2><ul><li><a href="/?preset=stahlregen-one">One</a></li></ul>',
    );
    expect(body).toContain(
      '<h2>More presets by Geiss</h2><ul><li><a href="/?preset=geiss-one">One</a></li></ul>',
    );
  });

  test('links the .milk file the catalog table names', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=geiss-one', {
        'geiss-one': ['Geiss - One', 'Geiss', 1],
      } satisfies PresetMetaTable),
    );

    expect(
      applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join(''),
    ).toContain(
      '<p><a href="/milkdrop-presets/butterchurn/geiss-one.milk" download>Download .milk</a></p>',
    );
  });

  test('a nameless preset stays playable but carries noindex', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=11', {
        '11': ['11', '', 1, 0, NOINDEX],
      } satisfies PresetMetaTable),
    );

    expect(applyHandlers('meta[name="robots"]').attributes.get('content')).toBe(
      'noindex,follow',
    );
    expect(applyHandlers('link[rel="canonical"]').attributes.get('href')).toBe(
      'https://toil.fyi/?preset=11',
    );
  });

  test('an indexable preset says index', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=geiss-one', {
        'geiss-one': ['Geiss - One', 'Geiss', 0],
      } satisfies PresetMetaTable),
    );

    expect(applyHandlers('meta[name="robots"]').attributes.get('content')).toBe(
      'index,follow,max-image-preview:large',
    );
  });

  test('a copy of another preset names that one as canonical', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=cotc-geiss-one', {
        'geiss-one': ['Geiss - One', 'Geiss', 1],
        'cotc-geiss-one': ['Geiss - One', 'Geiss', 2, 0, 'geiss-one'],
      } satisfies PresetMetaTable),
    );

    for (const [selector, attribute] of [
      ['link[rel="canonical"]', 'href'],
      ['meta[property="og:url"]', 'content'],
    ] as const) {
      expect(applyHandlers(selector).attributes.get(attribute)).toBe(
        'https://toil.fyi/?preset=geiss-one',
      );
    }
    expect(applyHandlers('meta[name="robots"]').attributes.get('content')).toBe(
      'index,follow,max-image-preview:large',
    );
  });

  test('escapes titles in the server-rendered body', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=xss', {
        xss: ['<script>alert(1)</script>', 'Geiss'],
        sibling: ['"><img src=x onerror=alert(1)>', 'Geiss'],
      }),
    );

    const body = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join('');
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('<img src=x');
    expect(body).toContain('&lt;script&gt;');
  });

  test('withholds a preset measured to land blank from search, and only that', async () => {
    const meta = {
      'geiss-lit': ['Geiss - Lit', 'Geiss'],
      'geiss-blank': ['Geiss - Blank', 'Geiss', undefined, undefined, NOINDEX],
      'geiss-other': ['Geiss - Other', 'Geiss'],
    };

    await onRequest(makeContext('https://toil.fyi/?preset=geiss-blank', meta));
    expect(applyHandlers('meta[name="robots"]').attributes.get('content')).toBe(
      'noindex,follow',
    );
    // The page still works and still links onward.
    const blankBody = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join(
      '',
    );
    expect(blankBody).toContain('href="/?preset=geiss-lit"');

    recordedHandlers = [];
    __resetPresetMetaForTest();
    await onRequest(makeContext('https://toil.fyi/?preset=geiss-lit', meta));
    expect(applyHandlers('meta[name="robots"]').attributes.get('content')).toBe(
      'index,follow,max-image-preview:large',
    );
    // An offered page's crawler copy links onward as normal; the withheld
    // preset is kept out of search by its own robots tag, not by omission
    // from other pages' links.
    const litBody = applyHandlers(NOSCRIPT_FALLBACK_SELECTOR).appended.join('');
    expect(litBody).toContain('href="/?preset=geiss-other"');
  });

  test('leaves unknown preset ids with the default metadata', async () => {
    await onRequest(
      makeContext('https://toil.fyi/?preset=unknown-id', {
        'test-preset': ['Test Preset', 'Test Author'],
      }),
    );

    expect(transformCalls).toBe(0);
    expect(recordedHandlers).toHaveLength(0);
  });
});

describe('embedded player framing', () => {
  test('allows external framing only for an explicit embed request', async () => {
    const embedded = await onRequest(
      makeContext('https://toil.fyi/?preset=test-preset&embed=true', {
        'test-preset': ['Test Preset', 'Test Author'],
      }),
    );
    const ordinary = await onRequest(makeContext('https://toil.fyi/'));

    expect(embedded.headers.get('x-frame-options')).toBeNull();
    expect(embedded.headers.get('content-security-policy')).toContain(
      'frame-ancestors *',
    );
    expect(ordinary.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  });

  test('the address in the workspace’s embed code is one it lets a page frame', async () => {
    // The snippet is built in the client and the framing rule lives here;
    // a renamed or reordered flag on either side would hand visitors an
    // iframe production refuses to fill.
    const embedded = await onRequest(
      makeContext(buildEmbedUrl('https://toil.fyi', 'test-preset'), {
        'test-preset': ['Test Preset', 'Test Author'],
      }),
    );

    expect(embedded.headers.get('x-frame-options')).toBeNull();
    expect(embedded.headers.get('content-security-policy')).toContain(
      'frame-ancestors *',
    );
  });
});

describe('shipped shell (real HTMLRewriter)', () => {
  // The index.html every page is served from. It holds more than one
  // <noscript> (the stylesheet fallback in <head>, the JavaScript-required
  // notice in <body>), and a bare `noscript` selector wrote the page's
  // heading into each of them.
  const shell = readFileSync(join(import.meta.dir, '../../index.html'), 'utf8');

  function shellContext(url: string, presetMeta?: Record<string, unknown>) {
    return {
      request: new Request(url),
      next: () =>
        Promise.resolve(
          new Response(shell, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
        ),
      env: {
        ASSETS: {
          fetch: (request: Request) =>
            Promise.resolve(
              new URL(request.url).pathname === '/preset-meta.json' &&
                presetMeta
                ? new Response(JSON.stringify(presetMeta), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                  })
                : new Response(null, { status: 404 }),
            ),
        },
      },
    };
  }

  beforeEach(() => {
    globalWithRewriter.HTMLRewriter = originalRewriter;
  });

  test.each(['/?preset=geiss-one', '/author/geiss', '/discover/fractal'])(
    '%s writes its heading once, into the body fallback',
    async (path) => {
      expect(typeof globalWithRewriter.HTMLRewriter).toBe('function');
      const response = await onRequest(
        shellContext(`https://toil.fyi${path}`, {
          'geiss-one': ['Geiss - One', 'Geiss'],
          'geiss-two': ['Geiss - Two', 'Geiss'],
        }),
      );
      const html = await response.text();

      expect(html.match(/<h1[\s>]/g) ?? []).toHaveLength(1);
      const fallbackStart = html.indexOf('<noscript id="stims-noscript">');
      expect(fallbackStart).toBeGreaterThan(html.indexOf('<body'));
      const fallback = html.slice(
        fallbackStart,
        html.indexOf('</noscript>', fallbackStart),
      );
      expect(fallback).toContain('<h1>');
    },
  );

  /** The markup inside <div id="app">, which React replaces on mount. */
  function appRoot(html: string): string {
    const start = html.indexOf('<div id="app">');
    const end = html.indexOf('<noscript id="stims-noscript">');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return html.slice(start, end);
  }

  test.each(['/', '/?preset=geiss-one', '/author/geiss', '/discover/fractal'])(
    '%s links /presets/ and every hub in its raw HTML, outside <noscript>',
    async (path) => {
      const response = await onRequest(
        shellContext(`https://toil.fyi${path}`, {
          'geiss-one': ['Geiss - One', 'Geiss'],
        }),
      );
      const app = appRoot(await response.text());
      for (const section of SITE_INDEX_SECTIONS) {
        for (const link of section.links) {
          expect(app).toContain(`<a href="${link.href}">`);
        }
      }
    },
  );

  test('an author page lists its presets inside #app, ahead of the site index', async () => {
    const response = await onRequest(
      shellContext('https://toil.fyi/author/geiss', {
        'geiss-two': ['Geiss - Two', 'Geiss'],
        'stahlregen-geiss': ['Stahlregen + Geiss - Pair', 'Stahlregen + Geiss'],
        'flexi-one': ['Flexi - One', 'Flexi'],
      } satisfies PresetMetaTable),
    );
    const app = appRoot(await response.text());
    const links = [...app.matchAll(/href="(\/\?preset=[^"]+)"/gu)].map(
      (match) => match[1],
    );
    // Every preset crediting Geiss, chains included, A–Z by title.
    expect(links).toEqual(['/?preset=stahlregen-geiss', '/?preset=geiss-two']);
    expect(app.indexOf('stims-collection')).toBeLessThan(
      app.indexOf('<footer'),
    );
  });
});

describe('canonical URL redirects', () => {
  test('www.toil.fyi redirects permanently to toil.fyi, keeping path and query', async () => {
    const response = await onRequest(
      makeContext('https://www.toil.fyi/discover/tunnel?audio=demo'),
    );

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(
      'https://toil.fyi/discover/tunnel?audio=demo',
    );
    expect(transformCalls).toBe(0);
  });

  test.each([
    [
      'https://toil.fyi/author/loadus%EE%85%8D%EE%A2%9E%EE%A2%B6',
      'https://toil.fyi/author/loadus',
    ],
    [
      'https://www.toil.fyi/discover/tunnel%EE%85%8D%EE%A2%9E%EE%A2%B6',
      'https://toil.fyi/discover/tunnel',
    ],
    ['https://toil.fyi/%EE%85%8D%EE%A2%9E%EE%A2%B6', 'https://toil.fyi/'],
    [
      'https://toil.fyi/?preset=aderrasi-party-mutant%EF%A3%BF',
      'https://toil.fyi/?preset=aderrasi-party-mutant',
    ],
  ])('strips AI-chat citation characters from %s', async (from, to) => {
    const response = await onRequest(makeContext(from));

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(to);
  });

  test('leaves clean URLs, other hosts and non-GET requests alone', async () => {
    const clean = await onRequest(
      makeContext('https://toil.fyi/discover/tunnel'),
    );
    expect(clean.status).not.toBe(301);

    const preview = await onRequest(
      makeContext('https://stims.example.workers.dev/discover/tunnel'),
    );
    expect(preview.status).not.toBe(301);

    const post = await onRequest({
      ...makeContext('https://www.toil.fyi/api/telemetry'),
      request: new Request('https://www.toil.fyi/api/telemetry', {
        method: 'POST',
        body: '{}',
      }),
    });
    expect(post.status).not.toBe(301);
  });

  test('keeps a non-Private-Use character at the end of a path', async () => {
    const response = await onRequest(
      makeContext('https://toil.fyi/author/caf%C3%A9'),
    );
    expect(response.status).not.toBe(301);
  });
});
