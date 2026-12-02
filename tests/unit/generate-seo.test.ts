import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import {
  isAllowedAuthorSlug,
  isAllowedDiscoverSlug,
} from '../../functions/discover-slugs.ts';
import { NOINDEX } from '../../functions/shared/preset-meta.ts';
import { PRESET_INDEX_PATH } from '../../functions/shared/site-index.ts';
import {
  LEARN_PAGES,
  learnPagePath,
} from '../../scripts/generate-learn-pages.ts';
import {
  buildOgBackdropSvg,
  buildOgSvg,
  buildPresetMetaMap,
  buildPresetSitemapEntries,
  buildSitemapChunk,
  buildSitemapEntries,
  formatPresetCountClaim,
  GITHUB_SOCIAL_PREVIEW_CANVAS,
  getSitemapRouteSpecs,
  layoutOgTiles,
  OG_FRAME_DIR,
  OG_FRAMES,
  renderNotFoundPage,
  renderOgPng,
  withSiteHeader,
} from '../../scripts/generate-seo.ts';

describe('generate-seo sitemap routes', () => {
  test('keeps the compatibility alias out of the sitemap route set', () => {
    const routes = getSitemapRouteSpecs();
    const canonicalPaths = routes
      .filter((route) => route.includeInSitemap)
      .map((route) => route.path);

    expect(canonicalPaths).not.toContain('/milkdrop/');
    expect(canonicalPaths.slice(0, 4)).toEqual([
      '/',
      '/whats-new/',
      '/performance/',
      PRESET_INDEX_PATH,
    ]);
    // Curated /discover/ hubs join the sitemap; every one must be on the
    // middleware allowlist so the sitemap never advertises a slug the edge
    // won't rewrite. /learn/ routes, /whats-new/ and /presets/ must each be a
    // generated static page.
    const learnPaths = new Set(LEARN_PAGES.map(learnPagePath));
    for (const path of canonicalPaths.slice(4)) {
      const allowed = path.startsWith('/learn/')
        ? learnPaths.has(path)
        : path === PRESET_INDEX_PATH
          ? existsSync(join(import.meta.dir, '../../public/presets/index.html'))
          : path.startsWith('/discover/')
            ? isAllowedDiscoverSlug(path.slice('/discover/'.length))
            : path.startsWith('/author/') &&
              isAllowedAuthorSlug(path.slice('/author/'.length));
      expect(allowed).toBe(true);
    }
    expect(
      existsSync(join(import.meta.dir, '../../public/whats-new/index.html')),
    ).toBe(true);
  });

  test('builds sitemap entries for the canonical route with the launch OG image', async () => {
    const entries = await buildSitemapEntries('/tmp/stims-test', {
      resolveLastmod: async () => '2026-04-04',
    });

    expect(entries.slice(0, 3)).toEqual([
      expect.objectContaining({
        loc: 'https://toil.fyi/',
        lastmod: '2026-04-04',
        imageLoc: 'https://toil.fyi/og/milkdrop.png',
        imageTitle: 'MilkDrop Visualizer | Stims',
      }),
      expect.objectContaining({
        loc: 'https://toil.fyi/whats-new/',
        lastmod: '2026-04-04',
        imageLoc: 'https://toil.fyi/og/milkdrop.png',
        imageTitle: "What's new in Stims | Stims",
      }),
      expect.objectContaining({
        loc: 'https://toil.fyi/performance/',
        lastmod: '2026-04-04',
        imageLoc: 'https://toil.fyi/og/performance.png',
        imageTitle: 'Compatibility and Performance | Stims',
      }),
    ]);
    expect(
      entries.some((entry) => entry.loc === 'https://toil.fyi/author/geiss'),
    ).toBe(true);
  });

  test('renders image metadata without listing the redirect alias', () => {
    const xml = buildSitemapChunk([
      {
        loc: 'https://toil.fyi/',
        lastmod: '2026-04-04',
        changefreq: 'weekly',
        priority: '1.0',
        imageLoc: 'https://toil.fyi/og/milkdrop.png',
        imageTitle: 'MilkDrop Visualizer | Stims',
        imageCaption:
          'Play and live-edit MilkDrop presets in your browser, with demo audio, hand-picked presets, and ways to react to your own music.',
      },
      {
        loc: 'https://toil.fyi/performance/',
        lastmod: '2026-04-04',
        changefreq: 'monthly',
        priority: '0.7',
        imageLoc: 'https://toil.fyi/og/performance.png',
        imageTitle: 'Compatibility and Performance | Stims',
        imageCaption:
          'Guide to browser support, lighter visual modes, and what to expect on older devices.',
      },
    ]);

    expect(xml).toContain('<loc>https://toil.fyi/</loc>');
    expect(xml).toContain('<loc>https://toil.fyi/performance/</loc>');
    expect(xml).toContain(
      '<image:loc>https://toil.fyi/og/milkdrop.png</image:loc>',
    );
    expect(xml).toContain(
      '<image:loc>https://toil.fyi/og/performance.png</image:loc>',
    );
    expect(xml).toContain(
      '<image:title>MilkDrop Visualizer | Stims</image:title>',
    );
    expect(xml).toContain(
      '<image:title>Compatibility and Performance | Stims</image:title>',
    );
    expect(xml).not.toContain('https://toil.fyi/milkdrop/');
  });
});

describe('generate-seo not-found page and site header', () => {
  test('the 404 page stays out of the index and links the four main sections', () => {
    const html = renderNotFoundPage('https://toil.fyi');

    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain('og:url');
    expect(html).toContain('<header class="site-header">');
    const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'));
    const hrefs = [...main.matchAll(/href="([^"]+)"/gu)].map((m) => m[1]);
    expect(hrefs).toEqual(['/', PRESET_INDEX_PATH, '/learn/', '/whats-new/']);
  });

  test('writes the header between the markers and nowhere else', () => {
    const start =
      '<!-- site-header: written by `bun run generate:seo` from scripts/generate-learn-pages.ts -->';
    const end = '<!-- /site-header -->';
    const page = `<body>${start}\nstale\n${end}<main></main></body>`;
    const html = withSiteHeader(page);

    expect(html).not.toContain('stale');
    expect(html).toContain('<nav class="links" aria-label="Site">');
    expect(html.endsWith(`${end}<main></main></body>`)).toBe(true);
    expect(withSiteHeader(html)).toBe(html);
    expect(() => withSiteHeader('<body></body>')).toThrow(/markers/u);
  });
});

describe('generate-seo social cards', () => {
  test('every frame on the card wall exists on disk', () => {
    for (const frame of OG_FRAMES) {
      expect(existsSync(`${OG_FRAME_DIR}/${frame}.jpg`)).toBe(true);
    }
  });

  // Two copies of one frame side by side read as a rendering glitch.
  test('no tile repeats the frame of a neighbour beside or below it', () => {
    const tiles = layoutOgTiles();
    for (const a of tiles) {
      for (const b of tiles) {
        if (a === b || a.frame !== b.frame) continue;
        const adjacent =
          Math.abs(a.x - b.x) <= 300 && Math.abs(a.y - b.y) <= 200;
        expect(adjacent).toBe(false);
      }
    }
  });

  // Unfurlers show this card cropped; a tile cut by the edge reads as broken.
  test('the GitHub social preview keeps every tile inside its edges', () => {
    const { width, height, tiles } = GITHUB_SOCIAL_PREVIEW_CANVAS;
    expect([width, height]).toEqual([1280, 640]);
    expect(new Set(tiles.map((tile) => tile.frame)).size).toBe(tiles.length);
    for (const { x, y, width: w = 0, height: h = 0 } of tiles) {
      expect(x).toBeGreaterThanOrEqual(64);
      expect(x + w).toBeLessThanOrEqual(width - 64);
      expect(y).toBeGreaterThanOrEqual(48);
      expect(y + h).toBeLessThanOrEqual(height - 48);
    }
    const svg = buildOgSvg({
      headline: ['MilkDrop,'],
      subline: ['Open source.'],
      eyebrow: 'Music visualizer',
      ariaLabel: 'MilkDrop',
      canvas: GITHUB_SOCIAL_PREVIEW_CANVAS,
    });
    expect(svg).toContain('viewBox="0 0 1280 640"');
    expect(svg).not.toContain('ground-fade)');
  });

  test('the committed SVG points at the frame files beside it', () => {
    const svg = buildOgSvg({
      headline: ['Your music,', 'visualized.'],
      subline: ['2,600+ MilkDrop visuals'],
      eyebrow: 'MilkDrop visualizer',
      ariaLabel: 'Your music, visualized.',
    });
    expect(svg).toContain('href="frames/');
    expect(svg).not.toContain('data:image');
    expect(svg).toContain('>Your music,<');
    expect(svg).toContain('toil.fyi');
  });

  test('floors the preset count so the card does not overclaim', () => {
    expect(formatPresetCountClaim(2679)).toBe('2,600+');
    expect(formatPresetCountClaim(900)).toBe('900+');
  });

  // WhatsApp and some other scrapers drop preview images much past 300KB.
  test('rendered cards stay small enough for every unfurler', async () => {
    const svg = buildOgBackdropSvg({ frameHref: () => '' });
    const png = await renderOgPng(svg);
    expect(png.length).toBeLessThan(300 * 1024);
    for (const file of ['milkdrop', 'default', 'performance']) {
      expect(statSync(`public/og/${file}.png`).size).toBeLessThan(300 * 1024);
    }
  });
});

describe('search-landing curation', () => {
  /** A repo root holding a three-preset catalog and landing evidence. */
  function fixtureRoot(evidence: Record<string, Record<string, unknown>>) {
    const root = mkdtempSync(path.join(tmpdir(), 'stims-seo-'));
    mkdirSync(path.join(root, 'public/milkdrop-presets/previews'), {
      recursive: true,
    });
    mkdirSync(path.join(root, 'src/data'), { recursive: true });
    writeFileSync(
      path.join(root, 'public/milkdrop-presets/catalog.json'),
      JSON.stringify({
        generatedAt: '2026-10-07',
        presets: [
          { id: 'lit', title: 'Geiss - Lit', author: 'Geiss' },
          { id: 'blank-on-webgpu', title: 'Geiss - Dark', author: 'Geiss' },
          { id: 'never-shown', title: 'Geiss - Gone', author: 'Geiss' },
          { id: 'dark-on-phones', title: 'Geiss - Wide', author: 'Geiss' },
          { id: 'unmeasured', title: 'Geiss - New', author: 'Geiss' },
        ],
      }),
    );
    writeFileSync(
      path.join(root, 'src/data/search-landing-evidence.json'),
      JSON.stringify({
        measuredAt: '2026-10-07',
        method: '',
        presets: evidence,
      }),
    );
    return root;
  }

  test('keeps presets that land blank out of the sitemap and flags them noindex', async () => {
    const root = fixtureRoot({
      lit: { webgpu: 0.31, webgl: 0.2 },
      'blank-on-webgpu': { webgpu: 0.001, webgl: 0.4 },
      'never-shown': { webgpu: 'timeout' },
      // Lit at 1280x720, black on a phone held upright.
      'dark-on-phones': { webgpu: 0.3, 'webgl@390x844': 0 },
    });
    try {
      const entries = await buildPresetSitemapEntries(root);
      expect(entries.map((entry) => entry.loc)).toEqual([
        'https://toil.fyi/?preset=lit',
        'https://toil.fyi/?preset=unmeasured',
      ]);

      const meta = await buildPresetMetaMap(root);
      expect(meta.lit).toEqual(['Geiss - Lit', 'Geiss']);
      expect(meta.unmeasured).toEqual(['Geiss - New', 'Geiss']);
      expect(meta['blank-on-webgpu']).toEqual([
        'Geiss - Dark',
        'Geiss',
        -1,
        0,
        NOINDEX,
      ]);
      expect(meta['never-shown']).toEqual([
        'Geiss - Gone',
        'Geiss',
        -1,
        0,
        NOINDEX,
      ]);
      expect(meta['dark-on-phones']).toEqual([
        'Geiss - Wide',
        'Geiss',
        -1,
        0,
        NOINDEX,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
