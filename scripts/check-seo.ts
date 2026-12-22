/**
 * Asserts the shipped SEO surface still matches what `generate:seo` would
 * produce.
 *
 * Checks canonical/OG/Twitter/JSON-LD tags and crawlable links in the HTML
 * entry points, the milkdrop alias redirect, robots.txt, the sitemap index and
 * chunk (including image entries), the web manifest's icons and screenshots,
 * the oEmbed and JSON Feed endpoints, the minified preset-meta map, and the
 * generated OG/icon PNG dimensions.
 * Failures exit non-zero and point at `bun run generate:seo`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { DISCOVERY_LINK_HEADER } from '../functions/_middleware.ts';
import { INDEXED_ROBOTS } from '../functions/shared/site-index.ts';
import { buildAgentSkillsIndex } from './generate-agent-skills.ts';
import {
  findStaleLearnFiles,
  LEARN_PAGES,
  learnMarkdownPath,
  learnPageOutFile,
  learnPagePath,
} from './generate-learn-pages.ts';
import {
  buildSeoArtifacts,
  DEFAULT_BASE_URL,
  GENERATED_GITHUB_SOCIAL_PREVIEW_PATH,
  GENERATED_ICON_192_PATH,
  GENERATED_ICON_512_PATH,
  GENERATED_ICON_FAVICON_32_PATH,
  GENERATED_ICON_FAVICON_SVG_PATH,
  GENERATED_OG_BACKDROP_PNG_PATH,
  GENERATED_OG_DEFAULT_PATH,
  GENERATED_OG_DEFAULT_PNG_PATH,
  GENERATED_OG_MILKDROP_PATH,
  GENERATED_OG_MILKDROP_PNG_PATH,
  GENERATED_OG_PERFORMANCE_PATH,
  GENERATED_OG_PERFORMANCE_PNG_PATH,
  GENERATED_PRESET_META_PATH,
  GENERATED_ROBOTS_PATH,
  GENERATED_SCREENSHOT_HERO_NARROW_PATH,
  GENERATED_SCREENSHOT_HERO_WIDE_PATH,
  GENERATED_SITEMAP_CHUNK_PATH,
  GENERATED_SITEMAP_INDEX_PATH,
  NOT_FOUND_OUT_FILE,
  PERFORMANCE_PAGE_PATH,
  SITE_SHELL_PATH,
} from './generate-seo.ts';
import { findStaleWhatsNewFiles } from './generate-whats-new.ts';
import { PRESET_INDEX_OUT_FILE } from './preset-index-page.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const REGENERATE_COMMAND = 'bun run generate:seo';

type CheckResult = {
  name: string;
  passed: boolean;
  details?: string;
};

const requiredInIndexHtml = [
  '<link rel="canonical" href="https://toil.fyi/" />',
  '<meta property="og:title"',
  '<meta property="og:image" content="https://toil.fyi/og/milkdrop.png" />',
  '<meta property="og:image:type" content="image/png" />',
  '<meta name="twitter:card" content="summary_large_image"',
  '<meta name="twitter:image" content="https://toil.fyi/og/milkdrop.png" />',
  '<script type="application/ld+json">',
  // The edge middleware writes each page's crawler copy into this element
  // (NOSCRIPT_FALLBACK_SELECTOR); without the id it silently writes nothing.
  '<noscript id="stims-noscript">',
];

const requiredHomepageCrawlLinks = [
  // The site index footer inside #app (functions/shared/site-index.ts):
  // visible links, which React replaces with the same footer on mount. Its
  // contents are compared whole with the SITE_SHELL_PATH artifact below.
  '<div id="app">',
  '<a href="/presets/">All presets, A–Z</a>',
  '<a href="/performance/">Compatibility and performance</a>',
];

const requiredInPerformanceHtml = [
  '<link rel="canonical" href="https://toil.fyi/performance/" />',
  '<meta property="og:image" content="https://toil.fyi/og/performance.png" />',
  '<meta property="og:image:type" content="image/png" />',
  '<meta name="twitter:image" content="https://toil.fyi/og/performance.png" />',
];

const requiredInMilkdropAliasHtml = [
  '<meta name="robots" content="noindex,follow" />',
  '<link rel="canonical" href="https://toil.fyi/" />',
  'Compatibility alias for old /milkdrop/ links.',
  "const target = new URL('/', window.location.origin);",
  'window.location.replace(target.toString());',
];

const normalizeSitemapXml = (value: string) =>
  value.replace(
    /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g,
    '<lastmod>$DATE</lastmod>',
  );

async function compareGeneratedFile(
  rootDir: string,
  relativePath: string,
  expected: string | Uint8Array,
  results: CheckResult[],
  {
    normalize,
  }: {
    normalize?: (value: string) => string;
  } = {},
) {
  const targetPath = path.join(rootDir, relativePath);
  let passed = false;
  let returnValue: string | Buffer;

  if (typeof expected === 'string') {
    const actual = await fs.readFile(targetPath);
    const actualText = actual.toString('utf8');
    const expectedText = expected;
    passed =
      (normalize ? normalize(actualText) : actualText) ===
      (normalize ? normalize(expectedText) : expectedText);
    returnValue = actualText;
  } else {
    passed = await checkPngValidity(targetPath, expected);
    returnValue = await fs.readFile(targetPath);
  }

  results.push({
    name: `Generated SEO artifact is up to date: ${relativePath}`,
    passed,
    details: relativePath,
  });

  return returnValue;
}

async function checkPngValidity(
  filePath: string,
  expectedBuffer: Uint8Array,
): Promise<boolean> {
  try {
    const [actualMeta, expectedMeta] = await Promise.all([
      sharp(filePath).metadata(),
      sharp(Buffer.from(expectedBuffer)).metadata(),
    ]);

    return (
      actualMeta.format === 'png' &&
      actualMeta.width === expectedMeta.width &&
      actualMeta.height === expectedMeta.height
    );
  } catch {
    return false;
  }
}

export async function runSeoChecks(rootDir = repoRoot) {
  const results: CheckResult[] = [];

  const homepage = await fs.readFile(path.join(rootDir, 'index.html'), 'utf8');
  for (const snippet of requiredInIndexHtml) {
    results.push({
      name: `Homepage contains ${snippet}`,
      passed: homepage.includes(snippet),
      details: 'index.html',
    });
  }
  for (const snippet of requiredHomepageCrawlLinks) {
    results.push({
      name: `Homepage exposes crawlable canonical links: ${snippet}`,
      passed: homepage.includes(snippet),
      details: 'index.html',
    });
  }
  results.push({
    name: 'Homepage does not link to the milkdrop compatibility alias',
    passed: !homepage.includes('href="/milkdrop/"'),
    details: 'index.html',
  });

  const milkdropAlias = await fs.readFile(
    path.join(rootDir, 'milkdrop/index.html'),
    'utf8',
  );
  for (const snippet of requiredInMilkdropAliasHtml) {
    results.push({
      name: `Milkdrop alias is a noindex canonical redirect: ${snippet}`,
      passed: milkdropAlias.includes(snippet),
      details: 'milkdrop/index.html',
    });
  }

  const performancePage = await fs.readFile(
    path.join(rootDir, 'performance/index.html'),
    'utf8',
  );
  for (const snippet of requiredInPerformanceHtml) {
    results.push({
      name: `Performance page contains ${snippet}`,
      passed: performancePage.includes(snippet),
      details: 'performance/index.html',
    });
  }

  const manifestRaw = await fs.readFile(
    path.join(rootDir, 'public/manifest.json'),
    'utf8',
  );
  const manifest = JSON.parse(manifestRaw) as {
    icons?: Array<{ src: string }>;
    screenshots?: Array<{ src: string }>;
    display_override?: string[];
  };

  const { files } = await buildSeoArtifacts(rootDir, {
    baseUrl: DEFAULT_BASE_URL,
  });
  const expectedFiles = new Map(
    files.map((file) => [file.relativePath, file.contents] as const),
  );

  const robots = await compareGeneratedFile(
    rootDir,
    GENERATED_ROBOTS_PATH,
    expectedFiles.get(GENERATED_ROBOTS_PATH) ?? '',
    results,
  );
  const sitemapIndex = await compareGeneratedFile(
    rootDir,
    GENERATED_SITEMAP_INDEX_PATH,
    expectedFiles.get(GENERATED_SITEMAP_INDEX_PATH) ?? '',
    results,
    { normalize: normalizeSitemapXml },
  );
  const sitemapChunk = await compareGeneratedFile(
    rootDir,
    GENERATED_SITEMAP_CHUNK_PATH,
    expectedFiles.get(GENERATED_SITEMAP_CHUNK_PATH) ?? '',
    results,
    { normalize: normalizeSitemapXml },
  );

  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_DEFAULT_PATH,
    expectedFiles.get(GENERATED_OG_DEFAULT_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_DEFAULT_PNG_PATH,
    expectedFiles.get(GENERATED_OG_DEFAULT_PNG_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_MILKDROP_PATH,
    expectedFiles.get(GENERATED_OG_MILKDROP_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_MILKDROP_PNG_PATH,
    expectedFiles.get(GENERATED_OG_MILKDROP_PNG_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_PERFORMANCE_PATH,
    expectedFiles.get(GENERATED_OG_PERFORMANCE_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_PERFORMANCE_PNG_PATH,
    expectedFiles.get(GENERATED_OG_PERFORMANCE_PNG_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_GITHUB_SOCIAL_PREVIEW_PATH,
    expectedFiles.get(GENERATED_GITHUB_SOCIAL_PREVIEW_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_OG_BACKDROP_PNG_PATH,
    expectedFiles.get(GENERATED_OG_BACKDROP_PNG_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_ICON_FAVICON_SVG_PATH,
    expectedFiles.get(GENERATED_ICON_FAVICON_SVG_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_ICON_FAVICON_32_PATH,
    expectedFiles.get(GENERATED_ICON_FAVICON_32_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_ICON_192_PATH,
    expectedFiles.get(GENERATED_ICON_192_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_ICON_512_PATH,
    expectedFiles.get(GENERATED_ICON_512_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_SCREENSHOT_HERO_WIDE_PATH,
    expectedFiles.get(GENERATED_SCREENSHOT_HERO_WIDE_PATH) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    GENERATED_SCREENSHOT_HERO_NARROW_PATH,
    expectedFiles.get(GENERATED_SCREENSHOT_HERO_NARROW_PATH) ?? '',
    results,
  );
  // Byte-compared, not parse-compared: the map ships minified to the edge, and
  // a pretty-printed copy is a 33KB regression that reads as equivalent.
  await compareGeneratedFile(
    rootDir,
    GENERATED_PRESET_META_PATH,
    expectedFiles.get(GENERATED_PRESET_META_PATH) ?? '',
    results,
  );
  // The preset chunks, /presets/ and the shell's site index all come from the
  // catalog table above; a stale one lists presets the others do not.
  for (const [relativePath, contents] of expectedFiles) {
    if (
      /^public\/sitemap-\d+\.xml$/u.test(relativePath) &&
      relativePath !== GENERATED_SITEMAP_CHUNK_PATH
    ) {
      await compareGeneratedFile(rootDir, relativePath, contents, results, {
        normalize: normalizeSitemapXml,
      });
    }
  }
  const committedChunks = (await fs.readdir(path.join(rootDir, 'public')))
    .filter((name) => /^sitemap-\d+\.xml$/u.test(name))
    .map((name) => `public/${name}`);
  const staleChunks = committedChunks.filter(
    (relativePath) => !expectedFiles.has(relativePath),
  );
  results.push({
    name: 'No sitemap chunk outlives the catalog that produced it',
    passed: staleChunks.length === 0,
    details:
      staleChunks.length > 0
        ? `stale: ${staleChunks.join(', ')} — run ${REGENERATE_COMMAND}`
        : undefined,
  });
  await compareGeneratedFile(
    rootDir,
    PRESET_INDEX_OUT_FILE,
    expectedFiles.get(PRESET_INDEX_OUT_FILE) ?? '',
    results,
  );
  await compareGeneratedFile(
    rootDir,
    SITE_SHELL_PATH,
    expectedFiles.get(SITE_SHELL_PATH) ?? '',
    results,
  );
  // The /learn/ header on /performance/, and the 404 page in the same shell.
  for (const relativePath of [PERFORMANCE_PAGE_PATH, NOT_FOUND_OUT_FILE]) {
    await compareGeneratedFile(
      rootDir,
      relativePath,
      expectedFiles.get(relativePath) ?? '',
      results,
    );
  }

  results.push({
    name: 'robots.txt references sitemap index',
    passed: robots.includes(`Sitemap: ${DEFAULT_BASE_URL}/sitemap.xml`),
    details: GENERATED_ROBOTS_PATH,
  });

  results.push({
    name: 'robots.txt declares Content-Signal usage preferences',
    passed:
      (
        String(robots).match(
          /Content-Signal: search=yes, ai-input=yes, ai-train=no/gu,
        ) ?? []
      ).length === 5,
    details: `${GENERATED_ROBOTS_PATH} — one Content-Signal line per crawler group`,
  });

  results.push({
    name: 'Sitemap index contains sitemap-1.xml location',
    passed: sitemapIndex.includes(
      `<loc>${DEFAULT_BASE_URL}/sitemap-1.xml</loc>`,
    ),
    details: GENERATED_SITEMAP_INDEX_PATH,
  });

  results.push({
    name: 'Sitemap chunk includes the canonical home route',
    passed:
      sitemapChunk.includes(`<loc>${DEFAULT_BASE_URL}/</loc>`) &&
      sitemapChunk.includes('<lastmod>'),
    details: GENERATED_SITEMAP_CHUNK_PATH,
  });

  results.push({
    name: 'Sitemap chunk excludes the compatibility alias redirect',
    passed: !sitemapChunk.includes(`<loc>${DEFAULT_BASE_URL}/milkdrop/</loc>`),
    details: GENERATED_SITEMAP_CHUNK_PATH,
  });

  results.push({
    name: 'Sitemap chunk includes image sitemap namespace',
    passed: sitemapChunk.includes(
      'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"',
    ),
    details: GENERATED_SITEMAP_CHUNK_PATH,
  });

  results.push({
    name: 'Sitemap chunk includes canonical OG image metadata for the home route',
    passed:
      sitemapChunk.includes(`<loc>${DEFAULT_BASE_URL}/</loc>`) &&
      sitemapChunk.includes(
        `<image:loc>${DEFAULT_BASE_URL}/og/milkdrop.png</image:loc>`,
      ) &&
      sitemapChunk.includes(
        '<image:title>MilkDrop Visualizer | Stims</image:title>',
      ),
    details: GENERATED_SITEMAP_CHUNK_PATH,
  });

  results.push({
    name: 'Sitemap chunk includes dedicated performance OG image metadata',
    passed:
      sitemapChunk.includes(`<loc>${DEFAULT_BASE_URL}/performance/</loc>`) &&
      sitemapChunk.includes(
        `<image:loc>${DEFAULT_BASE_URL}/og/performance.png</image:loc>`,
      ) &&
      sitemapChunk.includes(
        '<image:title>Compatibility and Performance | Stims</image:title>',
      ),
    details: GENERATED_SITEMAP_CHUNK_PATH,
  });

  results.push({
    name: 'Manifest references generated icon assets',
    passed:
      manifest.icons?.some((icon) => icon.src === '/icons/icon-192.png') ===
        true &&
      manifest.icons?.some((icon) => icon.src === '/icons/icon-512.png') ===
        true,
    details: 'public/manifest.json',
  });

  results.push({
    name: 'Manifest references generated screenshot assets',
    passed:
      manifest.screenshots?.some(
        (screenshot) => screenshot.src === '/screenshots/hero-wide.png',
      ) === true &&
      manifest.screenshots?.some(
        (screenshot) => screenshot.src === '/screenshots/hero-narrow.png',
      ) === true,
    details: 'public/manifest.json',
  });

  // Window Controls Overlay is not a declaration you can make alone. The
  // browser picks the first supported mode in `display_override`, so listing
  // it hands an installed desktop window a layout with no title bar — and
  // unless the app reserves `env(titlebar-area-*)` and marks something
  // `-webkit-app-region: drag`, the content renders under the window controls
  // and the window cannot be moved at all. It shipped listed and unbuilt
  // once; this fails the build rather than the user's window.
  const wcoDeclared =
    manifest.display_override?.includes('window-controls-overlay') === true;
  const cssFiles = await fs.readdir(path.join(rootDir, 'src/css'));
  const cssSources = await Promise.all(
    cssFiles
      .filter((file) => file.endsWith('.css'))
      .map((file) => fs.readFile(path.join(rootDir, 'src/css', file), 'utf8')),
  );
  const wcoSupported =
    cssSources.some((css) => css.includes('titlebar-area')) &&
    cssSources.some((css) => css.includes('app-region'));
  results.push({
    name: wcoDeclared
      ? 'Manifest declares window-controls-overlay and the CSS supports it'
      : 'Manifest does not declare window-controls-overlay it cannot support',
    passed: !wcoDeclared || wcoSupported,
    details: 'public/manifest.json + src/css',
  });

  const oembedExists = await fs
    .stat(path.join(rootDir, 'functions/api/oembed.ts'))
    .then(() => true)
    .catch(() => false);
  results.push({
    name: 'oEmbed 1.0 provider endpoint exists',
    passed: oembedExists,
    details: 'functions/api/oembed.ts',
  });

  const feedExists = await fs
    .stat(path.join(rootDir, 'functions/api/feed.ts'))
    .then(() => true)
    .catch(() => false);
  results.push({
    name: 'JSON Feed 1.1 endpoint exists',
    passed: feedExists,
    details: 'functions/api/feed.ts',
  });

  await pushLearnPageChecks(rootDir, String(sitemapChunk), results);
  await pushWhatsNewChecks(rootDir, String(sitemapChunk), results);
  await pushAgentDiscoveryChecks(rootDir, results);

  return results;
}

/**
 * The /learn/ guides are the site's only crawlable prose. A stale page, a
 * missing canonical, a second H1, unparseable JSON-LD, a page absent from the
 * sitemap, or an internal link to a /learn/ URL that does not exist would each
 * quietly cost search visibility, so each is checked here.
 */
async function pushLearnPageChecks(
  rootDir: string,
  sitemapChunk: string,
  results: CheckResult[],
) {
  const stale = findStaleLearnFiles();
  results.push({
    name: 'Learn pages match generate:learn output',
    passed: stale.length === 0,
    details:
      stale.length > 0
        ? `stale: ${stale.join(', ')} — run bun run generate:learn`
        : `${LEARN_PAGES.length} pages`,
  });

  const knownPaths = new Set(LEARN_PAGES.map(learnPagePath));
  for (const page of LEARN_PAGES) {
    const file = learnPageOutFile(page);
    const html = await fs
      .readFile(path.join(rootDir, file), 'utf8')
      .catch(() => '');
    const url = `${DEFAULT_BASE_URL}${learnPagePath(page)}`;
    const jsonLd = html.match(
      /<script type="application\/ld\+json">\n([\s\S]*?)\n<\/script>/u,
    )?.[1];
    let jsonLdOk = false;
    try {
      jsonLdOk = Boolean(jsonLd && JSON.parse(jsonLd)['@graph']?.length >= 2);
    } catch {
      jsonLdOk = false;
    }
    const brokenLinks = [...html.matchAll(/href="(\/learn\/[^"#]*)/gu)]
      .map((match) => match[1] as string)
      .filter((href) => !knownPaths.has(href));
    const problems = [
      html.includes(`<link rel="canonical" href="${url}" />`)
        ? null
        : 'canonical',
      (html.match(/<h1[ >]/gu) ?? []).length === 1 ? null : 'exactly one h1',
      /<title>[^<]+ \| Stims<\/title>/u.test(html) ? null : 'title',
      html.includes('<meta name="description" content="')
        ? null
        : 'description',
      html.includes(`<meta name="robots" content="${INDEXED_ROBOTS}" />`)
        ? null
        : 'robots',
      jsonLdOk ? null : 'json-ld',
      sitemapChunk.includes(`<loc>${url}</loc>`) ? null : 'sitemap entry',
      html.includes(
        `<link rel="alternate" type="text/markdown" href="${DEFAULT_BASE_URL}${learnMarkdownPath(page)}"`,
      )
        ? null
        : 'markdown alternate link',
      brokenLinks.length === 0
        ? null
        : `broken links ${brokenLinks.join(', ')}`,
    ].filter((problem): problem is string => problem !== null);
    results.push({
      name: `Learn page ${learnPagePath(page)} is indexable and well-formed`,
      passed: problems.length === 0,
      details: problems.length > 0 ? problems.join('; ') : file,
    });
  }
}

/**
 * The surfaces agents discover without reading HTML: the Agent Skills index,
 * the MCP server card, the no-authentication statement, and the Link header
 * block that public/_headers stamps on the preset index pages (the only HTML
 * that skips the worker, so its discovery links cannot come from middleware).
 */
/**
 * The /whats-new/ page is generated from CHANGELOG.md and docs/updates/*.md.
 * A stale page would show old screenshots and an activity strip that no
 * longer matches the changelog, so it is checked like the learn pages.
 */
async function pushWhatsNewChecks(
  rootDir: string,
  sitemapChunk: string,
  results: CheckResult[],
) {
  const stale = findStaleWhatsNewFiles(rootDir);
  results.push({
    name: "What's new page matches generate:whats-new output",
    passed: stale.length === 0,
    details:
      stale.length > 0
        ? `stale: ${stale.join(', ')} — run bun run generate:whats-new`
        : 'current',
  });

  const file = 'public/whats-new/index.html';
  const html = await fs
    .readFile(path.join(rootDir, file), 'utf8')
    .catch(() => '');
  const url = `${DEFAULT_BASE_URL}/whats-new/`;
  const problems = [
    html.includes(`<link rel="canonical" href="${url}" />`)
      ? null
      : 'canonical',
    (html.match(/<h1[ >]/gu) ?? []).length === 1 ? null : 'exactly one h1',
    /<title>[^<]+ \| Stims<\/title>/u.test(html) ? null : 'title',
    html.includes('<meta name="description" content="') ? null : 'description',
    html.includes(`<meta name="robots" content="${INDEXED_ROBOTS}" />`)
      ? null
      : 'robots',
    sitemapChunk.includes(`<loc>${url}</loc>`) ? null : 'sitemap entry',
    html.includes(
      `<link rel="alternate" type="text/markdown" href="${DEFAULT_BASE_URL}/whats-new.md"`,
    )
      ? null
      : 'markdown alternate link',
  ].filter((problem): problem is string => problem !== null);
  results.push({
    name: "What's new page is indexable and well-formed",
    passed: problems.length === 0,
    details: problems.length > 0 ? problems.join('; ') : file,
  });
}

const MCP_SERVER_CARD_SCHEMA =
  'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';

/**
 * What stops a card from being a valid SEP-2127 MCP Server Card for
 * https://toil.fyi/mcp. The limits are the extension schema's: a card that
 * breaks one is read as "not a server card" and the endpoint goes unfound.
 */
export function mcpServerCardProblems(card: {
  $schema?: unknown;
  name?: unknown;
  version?: unknown;
  description?: unknown;
  remotes?: unknown;
}): string[] {
  const problems: string[] = [];
  if (card.$schema !== MCP_SERVER_CARD_SCHEMA) {
    problems.push(`$schema must be ${MCP_SERVER_CARD_SCHEMA}`);
  }
  if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u.test(String(card.name ?? ''))) {
    problems.push('name must be reverse-DNS with one slash');
  }
  if (typeof card.version !== 'string' || !/^\d/u.test(card.version)) {
    problems.push('version is missing');
  }
  const description =
    typeof card.description === 'string' ? card.description : '';
  if (description.length < 1 || description.length > 100) {
    problems.push(`description must be 1-100 characters`);
  }
  const remotes = Array.isArray(card.remotes) ? card.remotes : [];
  if (
    remotes.length !== 1 ||
    remotes[0]?.type !== 'streamable-http' ||
    remotes[0]?.url !== 'https://toil.fyi/mcp'
  ) {
    problems.push('remotes must be the hosted endpoint, https://toil.fyi/mcp');
  }
  return problems;
}

async function pushAgentDiscoveryChecks(
  rootDir: string,
  results: CheckResult[],
) {
  let skillsIndex: string | null = null;
  try {
    skillsIndex = buildAgentSkillsIndex();
  } catch (error) {
    results.push({
      name: 'Agent Skills index matches generate:agent-skills',
      passed: false,
      details: String(error),
    });
  }
  if (skillsIndex !== null) {
    const shipped = await fs
      .readFile(
        path.join(rootDir, 'public/.well-known/agent-skills/index.json'),
        'utf8',
      )
      .catch(() => null);
    results.push({
      name: 'Agent Skills index matches generate:agent-skills',
      passed: shipped === skillsIndex,
      details:
        shipped === skillsIndex
          ? 'index.json'
          : 'stale — run bun run generate:agent-skills',
    });
  }

  const serverCardPath = 'public/.well-known/mcp/server-card.json';
  const serverCardIssues = await fs
    .readFile(path.join(rootDir, serverCardPath), 'utf8')
    .then((text) => mcpServerCardProblems(JSON.parse(text)))
    .catch((error) => [String(error)]);
  results.push({
    name: 'MCP server card describes the hosted endpoint (SEP-2127)',
    passed: serverCardIssues.length === 0,
    details:
      serverCardIssues.length > 0
        ? `${serverCardPath}: ${serverCardIssues.join('; ')}`
        : serverCardPath,
  });

  const authMd = await fs
    .readFile(path.join(rootDir, 'public/auth.md'), 'utf8')
    .catch(() => '');
  results.push({
    name: 'auth.md states that there is no authentication, and the one token',
    passed:
      /has no\s+authentication/u.test(authMd) &&
      authMd.includes('DELETE /api/flipbooks/<id>'),
    details: 'public/auth.md',
  });

  const headersText = await fs
    .readFile(path.join(rootDir, 'public/_headers'), 'utf8')
    .catch(() => '');
  const presetsSection =
    headersText.split(/^\/presets\/\*\n/mu)[1]?.split(/\n(?=\S)/mu)[0] ?? '';
  const headerLink = /^ {2}Link: (.+)$/mu.exec(presetsSection)?.[1]?.trim();
  results.push({
    name: '_headers preset Link block matches the middleware discovery links',
    passed: headerLink === DISCOVERY_LINK_HEADER,
    details:
      'public/_headers — the /presets/ page skips the worker, so their Link header is stamped here',
  });
}

async function main() {
  const results = await runSeoChecks();
  const failures = results.filter((result) => !result.passed);

  for (const result of results) {
    const icon = result.passed ? '✅' : '❌';
    const suffix = result.details ? ` (${result.details})` : '';
    console.log(`${icon} ${result.name}${suffix}`);
  }

  if (failures.length > 0) {
    console.error(`Regenerate SEO artifacts with: ${REGENERATE_COMMAND}`);
    process.exitCode = 1;
    throw new Error(`SEO checks failed: ${failures.length} issue(s) detected.`);
  }
}

const argvPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (argvPath && import.meta.url === pathToFileURL(argvPath).href) {
  await main();
}
