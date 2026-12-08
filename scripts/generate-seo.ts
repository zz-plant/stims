/**
 * Regenerates the site's static SEO surface: sitemaps, robots.txt, OG and icon
 * images, and the preset-meta map.
 *
 * Sitemap chunk 1 holds the hand-written app routes and presets start at chunk
 * 2, 1000 URLs apiece. The preset chunks, preset-meta.json and the /presets/
 * index all come from one catalog table (buildPresetMetaMap), and the site
 * index footer in index.html from functions/shared/site-index.ts, the header
 * of performance/index.html, and the 404 page. Also renders
 * the OG cards via resvg (with the bundled fonts), the icon PNGs via sharp, the
 * hero screenshots, and the generated route pages under public/toys, tags,
 * moods, capabilities, and discover. Idempotent — rerun after catalog changes.
 *
 * `--check` writes nothing: it delegates to check-seo.ts, which compares every
 * generated artifact against a fresh in-memory build and exits non-zero on
 * drift. Use it (or `bun run check:seo`) to verify without touching tracked
 * icons, screenshots, or sitemaps.
 */
import { execFile } from 'node:child_process';
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import sharp from 'sharp';
import {
  AUTHOR_ROUTES,
  DISCOVER_ROUTES,
  semanticRouteHeading,
} from '../functions/discover-slugs.ts';
import {
  indexablePresetIds,
  NOINDEX,
  type PresetMetaEntry,
  type PresetMetaTable,
  presetFileDirIndex,
} from '../functions/shared/preset-meta.ts';
import { presentTitle } from '../functions/shared/preset-title.ts';
import {
  PRESET_INDEX_PATH,
  SITE_INDEX_SECTIONS,
  siteIndexHtml,
} from '../functions/shared/site-index.ts';
import {
  serializeJsonLd,
  websiteNode,
} from '../functions/shared/structured-data.ts';
import { presetTopicMask } from '../src/js/frontend/workspace-helpers.ts';
import {
  LEARN_PAGES,
  learnPagePath,
  renderStaticPage,
  siteHeaderHtml,
} from './generate-learn-pages.ts';
import {
  PRESET_INDEX_OUT_FILE,
  renderPresetIndexPage,
} from './preset-index-page.ts';
import { readBlankLandingIds } from './search-landing-evidence.ts';

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_URL = 'https://toil.fyi';
export const GENERATED_SITEMAP_CHUNK_PATH = 'public/sitemap-1.xml';
export const GENERATED_SITEMAP_INDEX_PATH = 'public/sitemap.xml';
export const PRESET_CATALOG_PATH = 'public/milkdrop-presets/catalog.json';
// The catalog table (~290KB, ~75KB gzipped) carved out of the catalogs so the
// edge can title, index and list presets without parsing the full catalog on
// every cold isolate. Its shape is PresetMetaEntry in
// functions/shared/preset-meta.ts.
export const GENERATED_PRESET_META_PATH = 'public/preset-meta.json';
export const PRESET_PREVIEW_FAILURES_PATH =
  'public/milkdrop-presets/preview-failures.json';
export const PRESET_LIBRARIES_DIR = 'public/milkdrop-presets/libraries';
// Presets start at chunk 2; chunk 1 stays reserved for the hand-written app
// routes so their priorities and lastmods are not buried under 1,791 entries.
export const PRESET_SITEMAP_FIRST_CHUNK = 2;
// Well under the 50,000-URL / 50MB per-file sitemap limit, and small enough
// that a single preset regeneration does not rewrite one enormous file.
export const PRESET_SITEMAP_CHUNK_SIZE = 1000;
export const GENERATED_ROBOTS_PATH = 'public/robots.txt';
export const GENERATED_OG_DEFAULT_PATH = 'public/og/default.svg';
export const GENERATED_OG_MILKDROP_PATH = 'public/og/milkdrop.svg';
export const GENERATED_OG_PERFORMANCE_PATH = 'public/og/performance.svg';
export const GENERATED_OG_DEFAULT_PNG_PATH = 'public/og/default.png';
export const GENERATED_OG_MILKDROP_PNG_PATH = 'public/og/milkdrop.png';
export const GENERATED_OG_PERFORMANCE_PNG_PATH = 'public/og/performance.png';
export const GENERATED_OG_BACKDROP_PNG_PATH = 'public/og/backdrop.png';
// Uploaded by hand in the repo's Settings -> Social preview (GitHub has no API
// for it); generated here so it stays in step with the site's cards.
export const GENERATED_GITHUB_SOCIAL_PREVIEW_PATH =
  'public/og/github-social-preview.png';
export const GENERATED_ICON_FAVICON_SVG_PATH = 'public/icons/favicon.svg';
export const GENERATED_ICON_FAVICON_32_PATH = 'public/icons/favicon-32.png';
export const GENERATED_ICON_192_PATH = 'public/icons/icon-192.png';
export const GENERATED_ICON_512_PATH = 'public/icons/icon-512.png';
export const GENERATED_ICON_FAVICON_ICO_PATH = 'public/icons/favicon.ico';
export const GENERATED_ICON_APPLE_TOUCH_PATH =
  'public/icons/apple-touch-icon.png';
export const GENERATED_ICON_MASK_PATH = 'public/icons/safari-pinned-tab.svg';
export const GENERATED_SCREENSHOT_HERO_WIDE_PATH =
  'public/screenshots/hero-wide.png';
export const GENERATED_SCREENSHOT_HERO_NARROW_PATH =
  'public/screenshots/hero-narrow.png';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const generatedDirs = ['toys', 'tags', 'moods', 'capabilities', 'discover'];
const ogWidth = 1200;
const ogHeight = 630;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type SitemapRouteSpec = {
  path: string;
  imagePath: string;
  imageTitle: string;
  imageCaption: string;
  changefreq: 'weekly' | 'monthly';
  priority: string;
  sourcePaths: string[];
  includeInSitemap: boolean;
};

export type SitemapEntry = {
  loc: string;
  lastmod: string;
  changefreq: SitemapRouteSpec['changefreq'];
  priority: string;
  imageLoc: string;
  imageTitle: string;
  imageCaption: string;
};

type GeneratedFile = {
  relativePath: string;
  contents: string | Uint8Array;
};

type SeoArtifacts = {
  files: GeneratedFile[];
  sitemapEntries: SitemapEntry[];
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

// ── Social cards ────────────────────────────────────────────────────────
// A link preview is a thumbnail in a feed, competing with photos. The cards
// these replaced were a headline over a drawn oscilloscope line and a VU
// meter — a picture of a developer tool, not of the product — and rendered
// through sharp, which cannot see the bundled fonts, so every one shipped in
// Arial. They now lead with real MilkDrop frames: a wall of them, bleeding off
// the right edge, with the words on a dark ground that fades into it.
//
// The frames are stills of bundled presets, taken from the same preview
// renders the browse grid shows (public/og/frames, one file per preset id).
// Chosen for bright structure on a dark field: they read at thumbnail size
// and leave the headline its contrast.
export const OG_FRAME_DIR = 'public/og/frames';
const FRAME = {
  cosmicDust: 'geiss-cosmic-dust-2-quasistatic-noise-dual-pane-window',
  threeLayers: 'geiss-3-layers-tunnel-mix',
  atomSmasher: 'benski-atom-smasher',
  strangelyDynamic: 'flexi-strangely-dynamic-world',
  babyFlower: 'stahlregen-geiss-old-school-baby-flower-v2-1',
  glowsticks:
    'eo-s-glowsticks-v2-03-music-shifter-edit-b-stahl-s-reactive-rmx-v2i2-feat-flexi-phat',
  polyevolution: 'empr-random-changing-polyevolution',
  eightySix: '86',
  astral: 'flexi-martin-astral-projection',
  starburst: 'eos-starburst-05-phasing',
} as const;
export const OG_FRAMES: readonly string[] = Object.values(FRAME);

const OG_GROUND = '#0f0f0e';
const OG_INK = '#ecece7';
const OG_AMBER = '#ffb21a';
const OG_MARGIN = 64;

// Tiles are 16:9 like the previews. Three columns from x=560, the last one
// bleeding off the card; each column is nudged vertically so the wall reads
// as a stack of screens rather than a spreadsheet. Frames are placed by hand:
// the middle column is the only one seen whole, so it carries the four
// strongest; the left one sits under the fade and the right one is cropped,
// and neither repeats a neighbour.
const TILE_W = 272;
const TILE_H = 153;
const TILE_GAP = 10;
type OgColumn = { x: number; offset: number; frames: readonly string[] };
const TILE_COLUMNS: OgColumn[] = [
  {
    x: 560,
    offset: -58,
    frames: [
      FRAME.cosmicDust,
      FRAME.babyFlower,
      FRAME.astral,
      FRAME.atomSmasher,
      FRAME.starburst,
    ],
  },
  {
    x: 560 + TILE_W + TILE_GAP,
    offset: 24,
    frames: [
      FRAME.strangelyDynamic,
      FRAME.eightySix,
      FRAME.threeLayers,
      FRAME.glowsticks,
    ],
  },
  {
    x: 560 + (TILE_W + TILE_GAP) * 2,
    offset: -96,
    frames: [
      FRAME.polyevolution,
      // Only this column's left 76px shows, so it needs frames that fill to
      // the edge; the starburst is centred and read as a black tile here.
      FRAME.atomSmasher,
      FRAME.cosmicDust,
      FRAME.astral,
      FRAME.babyFlower,
    ],
  },
];

type OgTile = {
  x: number;
  y: number;
  frame: string;
  /** Tile size; the wall's 16:9 TILE_W x TILE_H when left out. */
  width?: number;
  height?: number;
};

export function layoutOgTiles(columns: OgColumn[] = TILE_COLUMNS): OgTile[] {
  const tiles: OgTile[] = [];
  for (const column of columns) {
    for (
      let y = column.offset, row = 0;
      y < ogHeight;
      y += TILE_H + TILE_GAP, row += 1
    ) {
      tiles.push({
        x: column.x,
        y,
        frame: column.frames[row % column.frames.length],
      });
    }
  }
  return tiles;
}

export type OgFrameHref = (frameId: string) => string;

/** The committed SVG points at the frame files beside it in /og/. */
export const relativeOgFrameHref: OgFrameHref = (frameId) =>
  `frames/${encodeURIComponent(frameId)}.jpg`;

function buildOgTileWall(tiles: OgTile[], frameHref: OgFrameHref) {
  return tiles
    .map(
      (
        { x, y, frame, width = TILE_W, height = TILE_H },
        index,
      ) => `<clipPath id="tile-${index}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" /></clipPath>
    <image href="${escapeXml(frameHref(frame))}" x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" clip-path="url(#tile-${index})" />
    <rect x="${x + 0.5}" y="${y + 0.5}" width="${width - 1}" height="${height - 1}" rx="6" fill="none" stroke="rgba(255,255,255,0.1)" />`,
    )
    .join('\n    ');
}

/**
 * The canvas a card is drawn on and the tiles on its right. The site's
 * og:image cards are 1200x630 with the wall bleeding off the edge, faded
 * under the words.
 */
export type OgCanvas = {
  width: number;
  height: number;
  tiles: OgTile[];
  /** Fade the ground over the tiles, for a wall that runs under the words. */
  fadeTiles: boolean;
};

const OG_CARD_CANVAS: OgCanvas = {
  width: ogWidth,
  height: ogHeight,
  tiles: layoutOgTiles(),
  fadeTiles: true,
};

// GitHub's social preview is 2:1 at 1280x640, and Slack, LinkedIn and
// iMessage unfurl it cropped, trimming about 30px off each side. A tile cut
// by the canvas edge reads there as a broken crop, so this card keeps its
// frames in a grid inside the edges, clear of the words: 64px from the sides,
// as the text is, and between the eyebrow's cap height and the footer's
// baseline top to bottom. All six frames differ, so no two neighbours match.
export const GITHUB_SOCIAL_PREVIEW_WIDTH = 1280;
export const GITHUB_SOCIAL_PREVIEW_HEIGHT = 640;
const GITHUB_GRID = {
  columns: 2,
  right: GITHUB_SOCIAL_PREVIEW_WIDTH - OG_MARGIN,
  top: 108,
  bottom: 571,
  tileWidth: 240,
  gap: 14,
  frames: [
    FRAME.strangelyDynamic,
    FRAME.eightySix,
    FRAME.threeLayers,
    FRAME.polyevolution,
    FRAME.glowsticks,
    FRAME.astral,
  ],
};

function layoutGithubSocialPreviewTiles(): OgTile[] {
  const { columns, right, top, bottom, tileWidth, gap, frames } = GITHUB_GRID;
  const rows = Math.ceil(frames.length / columns);
  const tileHeight = Math.round((bottom - top - gap * (rows - 1)) / rows);
  const left = right - columns * tileWidth - (columns - 1) * gap;
  return frames.map((frame, index) => ({
    x: left + (index % columns) * (tileWidth + gap),
    y: top + Math.floor(index / columns) * (tileHeight + gap),
    frame,
    width: tileWidth,
    height: tileHeight,
  }));
}

export const GITHUB_SOCIAL_PREVIEW_CANVAS: OgCanvas = {
  width: GITHUB_SOCIAL_PREVIEW_WIDTH,
  height: GITHUB_SOCIAL_PREVIEW_HEIGHT,
  tiles: layoutGithubSocialPreviewTiles(),
  fadeTiles: false,
};

export const buildOgSvg = ({
  headline,
  headlineSize = 84,
  subline,
  eyebrowLead,
  eyebrow,
  ariaLabel,
  frameHref = relativeOgFrameHref,
  canvas = OG_CARD_CANVAS,
}: {
  /** One entry per line. Two lines at 84px is the design size. */
  headline: string[];
  headlineSize?: number;
  subline: string[];
  /** Coral lead-in of the eyebrow, e.g. the brand. Optional. */
  eyebrowLead?: string;
  eyebrow: string;
  ariaLabel: string;
  frameHref?: OgFrameHref;
  canvas?: OgCanvas;
}) => {
  const { width, height } = canvas;
  // A taller canvas centres the same column of words.
  const dy = (height - ogHeight) / 2;
  const headlineLeading = Math.round(headlineSize * 1.04);
  const eyebrowY = 118 + dy;
  const firstHeadlineY = eyebrowY + 38 + headlineSize * 0.86;
  const lastHeadlineY =
    firstHeadlineY + (headline.length - 1) * headlineLeading;
  const firstSublineY = lastHeadlineY + 70;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(ariaLabel)}">
  <defs>
    <linearGradient id="ground-fade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${OG_GROUND}" />
      <stop offset="0.5" stop-color="${OG_GROUND}" />
      <stop offset="0.64" stop-color="${OG_GROUND}" stop-opacity="0.82" />
      <stop offset="0.8" stop-color="${OG_GROUND}" stop-opacity="0.22" />
      <stop offset="1" stop-color="${OG_GROUND}" stop-opacity="0" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="${OG_GROUND}" />
  <g>
    ${buildOgTileWall(canvas.tiles, frameHref)}
  </g>
  ${canvas.fadeTiles ? `<rect width="1000" height="${height}" fill="url(#ground-fade)" />\n  ` : ''}

  <text x="${OG_MARGIN}" y="${eyebrowY}" font-size="20" font-weight="700" font-family="Atkinson Hyperlegible Mono, monospace" letter-spacing="3">${
    eyebrowLead
      ? `<tspan fill="${OG_AMBER}">${escapeHtml(eyebrowLead.toUpperCase())}</tspan><tspan fill="rgba(236,236,231,0.62)"> · </tspan>`
      : ''
  }<tspan fill="rgba(236,236,231,0.72)">${escapeHtml(eyebrow.toUpperCase())}</tspan></text>
  ${headline
    .map(
      (line, index) =>
        `<text x="${OG_MARGIN - 4}" y="${Math.round(firstHeadlineY + index * headlineLeading)}" font-size="${headlineSize}" font-weight="700" fill="${OG_INK}" font-family="Pathway Extreme Condensed, sans-serif" letter-spacing="-1">${escapeHtml(line)}</text>`,
    )
    .join('\n  ')}
  ${subline
    .map(
      (line, index) =>
        `<text x="${OG_MARGIN}" y="${Math.round(firstSublineY + index * 40)}" font-size="30" font-weight="500" fill="rgba(236,236,231,0.82)" font-family="Pathway Extreme, sans-serif">${escapeHtml(line)}</text>`,
    )
    .join('\n  ')}

  <text x="${OG_MARGIN}" y="${566 + dy}" font-size="24" font-weight="700" fill="${OG_AMBER}" font-family="Atkinson Hyperlegible Mono, monospace" letter-spacing="1">toil.fyi</text>
</svg>`;
};

/**
 * The same wall, full-bleed, blurred and darkened: the backdrop the dynamic
 * preset card (functions/api/og-preset.ts) falls back to when a preset has
 * no preview frame. Blurred past recognition on purpose — it must read as
 * "Stims", never as a picture of the preset named on top of it.
 */
export const buildOgBackdropSvg = ({
  frameHref = relativeOgFrameHref,
}: {
  frameHref?: OgFrameHref;
} = {}) => {
  const columns = [-150, 132, 414, 696, 978].map((x, index) => ({
    x,
    offset: [-40, -120, -10, -90, -60][index],
    // Rotate the frame list per column so no two neighbours match.
    frames: OG_FRAMES.map(
      (_, row) => OG_FRAMES[(index * 3 + row * 4) % OG_FRAMES.length],
    ),
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ogWidth}" height="${ogHeight}" viewBox="0 0 ${ogWidth} ${ogHeight}">
  <defs>
    <filter id="soften" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur stdDeviation="22" />
    </filter>
  </defs>
  <rect width="${ogWidth}" height="${ogHeight}" fill="${OG_GROUND}" />
  <g filter="url(#soften)">
    ${buildOgTileWall(layoutOgTiles(columns), frameHref)}
  </g>
  <rect width="${ogWidth}" height="${ogHeight}" fill="${OG_GROUND}" fill-opacity="0.45" />
</svg>`;
};

let resvgReady: Promise<void> | null = null;
let ogFonts: Promise<Uint8Array[]> | null = null;

async function loadOgFonts(rootDir: string) {
  ogFonts ??= Promise.all(
    [
      'PathwayExtreme-Regular.ttf',
      'PathwayExtreme-Medium.ttf',
      'PathwayExtremeCondensed-Bold.ttf',
      'AtkinsonHyperlegibleMono-Bold.ttf',
    ].map(
      async (name) =>
        new Uint8Array(
          await readFile(path.join(rootDir, 'public/og/fonts', name)),
        ),
    ),
  );
  return ogFonts;
}

/** Frames inlined as data URIs: resvg does not fetch relative hrefs. */
async function loadInlineFrameHref(rootDir: string): Promise<OgFrameHref> {
  const entries = await Promise.all(
    OG_FRAMES.map(async (frame) => {
      const bytes = await readFile(
        path.join(rootDir, OG_FRAME_DIR, `${frame}.jpg`),
      );
      return [frame, `data:image/jpeg;base64,${bytes.toString('base64')}`];
    }),
  );
  const table = new Map(entries as Array<[string, string]>);
  return (frame) => table.get(frame) ?? '';
}

/**
 * Rasterizes a social card with resvg and the bundled static instances of
 * Pathway Extreme and Atkinson Hyperlegible Mono (public/og/fonts, cut from
 * the variable faces the app serves) — the renderer and fonts the dynamic
 * preset card uses at the edge, so the static and dynamic cards set type
 * identically.
 */
export async function renderOgPng(
  svg: string,
  rootDir = repoRoot,
  { width = ogWidth }: { width?: number } = {},
) {
  resvgReady ??= readFile(
    path.join(rootDir, 'node_modules/@resvg/resvg-wasm/index_bg.wasm'),
  ).then((wasm) =>
    initWasm(wasm).catch((error: unknown) => {
      // One wasm instance per process: the edge card (og-preset.ts) may have
      // initialized it first when both are loaded together, as in tests.
      if (!String(error).includes('Already initialized')) throw error;
    }),
  );
  await resvgReady;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    background: OG_GROUND,
    font: {
      fontBuffers: await loadOgFonts(rootDir),
      loadSystemFonts: false,
      defaultFontFamily: 'Pathway Extreme',
      sansSerifFamily: 'Pathway Extreme',
      monospaceFamily: 'Atkinson Hyperlegible Mono',
    },
  });
  let png: Buffer;
  try {
    png = Buffer.from(resvg.render().asPng());
  } finally {
    resvg.free();
  }
  // A truecolor card of real frames is ~1MB, and WhatsApp (among others)
  // silently drops a preview image much past 300KB. A 256-colour palette
  // with dithering is indistinguishable at feed size and lands well under.
  return sharp(png)
    .png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 })
    .toBuffer();
}

/** Presets on offer, floored to the hundred so the card ages gracefully. */
export const formatPresetCountClaim = (count: number) =>
  `${(Math.floor(count / 100) * 100).toLocaleString('en-US')}+`;

// The app mark: one page of the swatchbook the chrome is built as. A strip of
// card on the app's own --bg-color tile, punched with its rivet hole, with
// the gel window lit in the safelight amber, which is the one colour the
// chrome emits. Every feature is >=36/512 so the thinnest one is still
// ~1.1px at a 16px browser tab.
const ICON_TILE = '#0f0f0e';
const ICON_CARD = '#ecece7';
const ICON_GEL = '#ffb21a';

export const buildAppIconSvg =
  () => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="Stims app icon">
  <rect width="512" height="512" rx="112" fill="${ICON_TILE}" />
  <rect x="164" y="64" width="184" height="384" rx="28" fill="${ICON_CARD}" />
  <circle cx="256" cy="122" r="28" fill="${ICON_TILE}" />
  <rect x="200" y="196" width="112" height="208" rx="8" fill="${ICON_GEL}" />
</svg>`;

// Safari's pinned-tab mask flattens everything to one tint, so the silhouette
// has to survive without colour: the strip is solid, and the rivet hole and
// the gel window are cut out of it.
export const buildMaskIconSvg =
  () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true">
  <path fill="#000000" fill-rule="evenodd" d="M192 64h128a28 28 0 0 1 28 28v328a28 28 0 0 1-28 28H192a28 28 0 0 1-28-28V92a28 28 0 0 1 28-28ZM256 94a28 28 0 1 0 0 56a28 28 0 1 0 0-56ZM208 196a8 8 0 0 0-8 8v192a8 8 0 0 0 8 8h96a8 8 0 0 0 8-8V204a8 8 0 0 0-8-8Z" />
</svg>`;

export const buildManifestScreenshotSvg = ({
  width,
  height,
  title,
  subtitle,
  mode,
}: {
  width: number;
  height: number;
  title: string;
  subtitle: string;
  mode: 'wide' | 'narrow';
}) => {
  const isWide = mode === 'wide';
  const screenX = isWide ? 700 : 88;
  const screenY = isWide ? 88 : 540;
  const screenWidth = isWide ? 492 : 544;
  const screenHeight = isWide ? 512 : 652;
  const copyX = 88;
  const copyTitleY = isWide ? 222 : 210;
  const copySubtitleY = isWide ? 336 : 326;
  const copyBodyY = isWide ? 408 : 404;

  // The swatchbook (DESIGN.md): the landing's black cover sheet on the left,
  // the stage beside it with the dock strip and its band graph, in the
  // print inks and one safelight amber.
  const coverW = isWide ? 604 : width - 112;
  const coverH = isWide ? height - 112 : 420;
  const stripY = screenY + screenHeight - 96;
  const graphX = screenX + 40;
  const graphY = stripY - 92;
  const bandW = Math.round((screenWidth - 80 - 12) / 3);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
  <rect width="${width}" height="${height}" fill="#0a0a09" />
  <rect x="56" y="56" width="${coverW}" height="${coverH}" rx="6" fill="#0f0f0e" />
  <circle cx="80" cy="80" r="7" fill="#0a0a09" stroke="rgba(236,236,231,0.2)" stroke-width="1" />
  <text x="${copyX}" y="130" font-size="28" font-weight="700" fill="#f6f6f2" font-family="Pathway Extreme Condensed, sans-serif">Stims</text>
  <text x="${copyX}" y="${copyTitleY}" font-size="${isWide ? 58 : 58}" font-weight="700" fill="#f6f6f2" font-family="Pathway Extreme Condensed, sans-serif">${escapeHtml(title)}</text>
  <text x="${copyX}" y="${copySubtitleY}" font-size="${isWide ? 26 : 28}" font-weight="500" fill="#ecece7" font-family="Pathway Extreme, sans-serif">${escapeHtml(subtitle)}</text>
  <text x="${copyX}" y="${copyBodyY}" font-size="${isWide ? 24 : 22}" fill="#a3a29c" font-family="Pathway Extreme, sans-serif"><tspan x="${copyX}">Demo audio first, presets ready,</tspan><tspan x="${copyX}" dy="1.4em">and your own music when you want it.</tspan></text>
  <rect x="${screenX}" y="${screenY}" width="${screenWidth}" height="${screenHeight}" rx="6" fill="#000000" stroke="rgba(236,236,231,0.14)" />
  <circle cx="${screenX + screenWidth / 2}" cy="${screenY + 210}" r="${isWide ? 128 : 134}" fill="none" stroke="rgba(236,236,231,0.18)" stroke-width="2" />
  <circle cx="${screenX + screenWidth / 2}" cy="${screenY + 210}" r="${isWide ? 84 : 90}" fill="none" stroke="rgba(236,236,231,0.4)" stroke-width="2" />
  <circle cx="${screenX + screenWidth / 2}" cy="${screenY + 210}" r="30" fill="#ecece7" />
  <rect x="${graphX}" y="${graphY + 24}" width="${bandW}" height="40" fill="#ffb21a" />
  <rect x="${graphX + bandW + 6}" y="${graphY + 44}" width="${bandW}" height="20" fill="rgba(236,236,231,0.3)" />
  <rect x="${graphX + (bandW + 6) * 2}" y="${graphY + 8}" width="${bandW}" height="56" fill="#ffb21a" />
  <text x="${graphX}" y="${graphY + 84}" font-size="14" font-weight="700" fill="#ecece7" font-family="Atkinson Hyperlegible Mono, monospace" letter-spacing="2">BASS</text>
  <text x="${graphX + bandW + 6}" y="${graphY + 84}" font-size="14" font-weight="700" fill="#8f8e88" font-family="Atkinson Hyperlegible Mono, monospace" letter-spacing="2">MID</text>
  <text x="${graphX + (bandW + 6) * 2}" y="${graphY + 84}" font-size="14" font-weight="700" fill="#ecece7" font-family="Atkinson Hyperlegible Mono, monospace" letter-spacing="2">TREBLE</text>
  <rect x="${screenX + 24}" y="${stripY}" width="${screenWidth - 48}" height="64" rx="6" fill="#0f0f0e" />
  <circle cx="${screenX + 46}" cy="${stripY + 32}" r="6" fill="#000000" stroke="rgba(236,236,231,0.2)" stroke-width="1" />
  <text x="${screenX + 68}" y="${stripY + 41}" font-size="24" font-weight="700" fill="#f6f6f2" font-family="Pathway Extreme Condensed, sans-serif">Live stage</text>
</svg>`;
};

async function renderSvgPng(
  svg: string,
  { width, height }: { width: number; height: number },
) {
  return sharp(Buffer.from(svg))
    .resize(width, height, { fit: 'fill' })
    .png()
    .toBuffer();
}

// sharp cannot write .ico, and the format is small enough to emit directly: a
// 6-byte header, one 16-byte directory entry per image, then the payloads.
// PNG-compressed entries (rather than BMP) are understood by every browser
// that still asks for favicon.ico at all.
function encodeIco(images: Array<{ size: number; png: Buffer }>) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    // 256px is encoded as 0 in this field; nothing we emit is that large, but
    // keep the rule so a future size bump does not silently write 256 -> 256.
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // palette colours
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...images.map(({ png }) => png)]);
}

const formatDate = (value: number | Date) =>
  new Date(value).toISOString().slice(0, 10);

async function gitCommandSucceeded(
  rootDir: string,
  args: string[],
): Promise<boolean> {
  try {
    await execFileAsync('git', args, { cwd: rootDir });
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return error.code !== 1;
    }
    return false;
  }
}

async function hasUncommittedChanges(rootDir: string, sourcePaths: string[]) {
  const diffArgs = ['diff', '--quiet', '--', ...sourcePaths];
  const cachedDiffArgs = ['diff', '--cached', '--quiet', '--', ...sourcePaths];
  const worktreeClean = await gitCommandSucceeded(rootDir, diffArgs);
  const stagedClean = await gitCommandSucceeded(rootDir, cachedDiffArgs);
  return !worktreeClean || !stagedClean;
}

async function getGitLastmod(rootDir: string, sourcePaths: string[]) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['log', '-1', '--format=%cs', '--', ...sourcePaths],
      { cwd: rootDir },
    );
    const value = stdout.trim();
    return ISO_DATE_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

async function getFilesystemLastmod(rootDir: string, sourcePaths: string[]) {
  const timestamps = await Promise.all(
    sourcePaths.map(async (relativePath) => {
      const target = path.join(rootDir, relativePath);
      return (await stat(target)).mtimeMs;
    }),
  );

  return formatDate(Math.max(...timestamps));
}

export async function resolveLastmodDate(
  rootDir: string,
  sourcePaths: string[],
) {
  if (!(await hasUncommittedChanges(rootDir, sourcePaths))) {
    const gitLastmod = await getGitLastmod(rootDir, sourcePaths);
    if (gitLastmod) {
      return gitLastmod;
    }
  }

  return getFilesystemLastmod(rootDir, sourcePaths);
}

const MILKDROP_IMAGE_TITLE = 'MilkDrop Visualizer | Stims';

export function getSitemapRouteSpecs(): SitemapRouteSpec[] {
  return [
    {
      path: '/',
      imagePath: '/og/milkdrop.png',
      imageTitle: MILKDROP_IMAGE_TITLE,
      imageCaption:
        'Play and live-edit MilkDrop presets in your browser, with demo audio, hand-picked presets, and ways to react to your own music.',
      changefreq: 'weekly',
      priority: '1.0',
      sourcePaths: ['index.html'],
      includeInSitemap: true,
    },
    {
      path: '/whats-new/',
      imagePath: '/og/milkdrop.png',
      imageTitle: "What's new in Stims | Stims",
      imageCaption:
        'Recent changes to Stims, with screenshots, plus how actively the project is being improved.',
      changefreq: 'weekly',
      priority: '0.7',
      sourcePaths: [
        'CHANGELOG.md',
        'scripts/generate-whats-new.ts',
        'docs/updates',
      ],
      includeInSitemap: true,
    },
    {
      path: '/performance/',
      imagePath: '/og/performance.png',
      imageTitle: 'Compatibility and Performance | Stims',
      imageCaption:
        'Guide to browser support, lighter visual modes, and what to expect on older devices.',
      changefreq: 'monthly',
      priority: '0.7',
      sourcePaths: ['performance/index.html', 'src/css/performance.css'],
      includeInSitemap: true,
    },
    // Every indexable preset, A–Z (scripts/preset-index-page.ts): the page
    // that links each preset the sitemap lists.
    {
      path: PRESET_INDEX_PATH,
      imagePath: '/og/milkdrop.png',
      imageTitle: 'MilkDrop Presets, A–Z | Stims',
      imageCaption:
        'MilkDrop presets on Stims, by collection, by author and A–Z.',
      changefreq: 'weekly',
      priority: '0.8',
      sourcePaths: [
        PRESET_CATALOG_PATH,
        'scripts/preset-index-page.ts',
        'functions/shared/collection-page.ts',
      ],
      includeInSitemap: true,
    },
    {
      path: '/milkdrop/',
      imagePath: '/og/milkdrop.png',
      imageTitle: MILKDROP_IMAGE_TITLE,
      imageCaption:
        'Compatibility alias that immediately redirects to the canonical Stims route.',
      changefreq: 'monthly',
      priority: '0.1',
      sourcePaths: ['milkdrop/index.html'],
      includeInSitemap: false,
    },
    // Static guides rendered by scripts/generate-learn-pages.ts. They are the
    // site's only crawlable prose, so they carry the highest hub priority.
    ...LEARN_PAGES.map((page) => ({
      path: learnPagePath(page),
      imagePath: '/og/milkdrop.png',
      imageTitle: `${page.seoTitle} | Stims`,
      imageCaption: page.description,
      changefreq: 'monthly' as const,
      priority: page.kind === 'track' ? '0.6' : '0.8',
      sourcePaths: [page.source],
      includeInSitemap: true,
    })),
    // Curated /discover/ topic hubs, served by functions/_middleware.ts
    // against the allowlist in functions/discover-slugs.ts. Listing them here
    // gives the preset corpus an internal-linking entry path — without it the
    // hubs were orphaned from every sitemap.
    ...DISCOVER_ROUTES.map((route) => {
      return {
        path: `/discover/${route.slug}`,
        imagePath: '/og/milkdrop.png',
        imageTitle: `${semanticRouteHeading(route)} | Stims`,
        imageCaption: route.description,
        changefreq: 'monthly' as const,
        priority: '0.5',
        sourcePaths: [
          'functions/_middleware.ts',
          'functions/discover-slugs.ts',
        ],
        includeInSitemap: true,
      };
    }),
    ...AUTHOR_ROUTES.map((route) => ({
      path: `/author/${route.slug}`,
      imagePath: '/og/milkdrop.png',
      imageTitle: `${route.label} MilkDrop Presets | Stims`,
      imageCaption: route.description,
      changefreq: 'monthly' as const,
      priority: '0.6',
      sourcePaths: ['functions/_middleware.ts', 'functions/discover-slugs.ts'],
      includeInSitemap: true,
    })),
  ];
}

export async function buildSitemapEntries(
  rootDir = repoRoot,
  {
    baseUrl = DEFAULT_BASE_URL,
    resolveLastmod = (sourcePaths: string[]) =>
      resolveLastmodDate(rootDir, sourcePaths),
  }: {
    baseUrl?: string;
    resolveLastmod?: (sourcePaths: string[]) => Promise<string>;
  } = {},
): Promise<SitemapEntry[]> {
  const specs = getSitemapRouteSpecs().filter(
    (route) => route.includeInSitemap,
  );

  return Promise.all(
    specs.map(async (route) => ({
      loc: new URL(route.path, `${baseUrl}/`).toString(),
      lastmod: await resolveLastmod(route.sourcePaths),
      changefreq: route.changefreq,
      priority: route.priority,
      imageLoc: new URL(route.imagePath, `${baseUrl}/`).toString(),
      imageTitle: route.imageTitle,
      imageCaption: route.imageCaption,
    })),
  );
}

export function buildSitemapChunk(entries: SitemapEntry[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries
  .map(
    (entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>
    <lastmod>${entry.lastmod}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
    <image:image>
      <image:loc>${escapeXml(entry.imageLoc)}</image:loc>
      <image:title>${escapeXml(entry.imageTitle)}</image:title>
      <image:caption>${escapeXml(entry.imageCaption)}</image:caption>
    </image:image>
  </url>`,
  )
  .join('\n')}
</urlset>
`;
}

// lastmod is a YYYY-MM-DD string, so lexicographic order is time order.
const latestLastmod = (entries: SitemapEntry[]) =>
  entries
    .map((entry) => entry.lastmod)
    .sort()
    .at(-1) ?? formatDate(new Date());

export function buildSitemapIndex(
  entries: SitemapEntry[],
  baseUrl = DEFAULT_BASE_URL,
  presetChunks: SitemapEntry[][] = [],
) {
  const chunks = [
    { name: 'sitemap-1.xml', lastmod: latestLastmod(entries) },
    ...presetChunks.map((chunk, index) => ({
      name: `sitemap-${PRESET_SITEMAP_FIRST_CHUNK + index}.xml`,
      lastmod: latestLastmod(chunk),
    })),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${chunks
  .map(
    (chunk) => `  <sitemap>
    <loc>${baseUrl}/${chunk.name}</loc>
    <lastmod>${chunk.lastmod}</lastmod>
  </sitemap>`,
  )
  .join('\n')}
</sitemapindex>
`;
}

type PresetCatalogEntry = {
  id: string;
  title: string;
  author?: string;
  file?: string;
  tags?: string[];
};

// 121 catalog entries carry the literal author "Unknown". Crediting a preset
// "by Unknown" reads worse than not crediting it at all.
const isNamedAuthor = (author?: string) =>
  Boolean(author) && author !== 'Unknown';

/** The root catalog's presets, once each (15 ids ship twice). */
export async function readUniqueCatalogPresets(rootDir = repoRoot) {
  const seen = new Set<string>();
  const catalogRaw = await readFile(
    path.join(rootDir, PRESET_CATALOG_PATH),
    'utf8',
  );
  const catalog = JSON.parse(catalogRaw) as {
    presets?: PresetCatalogEntry[];
  };
  return (catalog.presets ?? []).filter((preset) => {
    if (seen.has(preset.id)) return false;
    seen.add(preset.id);
    return true;
  });
}

/**
 * The tag on the vendored projectM test presets ("000 Empty", "001 Line"):
 * fixtures for the engine, not presets anyone searches for.
 */
const PROJECTM_FIXTURE_TAG = 'projectm-fixture';

/**
 * A title with no letter in it, such as "11" or "124", is the preset's file
 * name, not a name. 53 presets have one, and no catalog field (author, tags,
 * description) names them either: the generated descriptions read "dominant
 * monochrome orange, smooth gradients, moderate motion" for five of the eight
 * in the root catalog. Their pages stay playable and stay in Browse and on
 * hub lists, but carry noindex and stay out of the sitemap and /presets/,
 * because a page titled "11 — MilkDrop Preset on Stims" answers no search.
 */
export const isNamelessPresetTitle = (title: string) => !/\p{L}/u.test(title);

const nameKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();

/**
 * One sitemap entry per indexable preset in the catalog table.
 *
 * These pages already exist and already serve per-preset titles, descriptions,
 * and OG cards. The `?preset=` query form is used rather than a `/preset/<id>`
 * path because the query form is what the app actually serves; the path form
 * is a redirect. The entries come from the same table as the related links,
 * the hub lists and /presets/, so a preset is in the sitemap exactly when
 * /presets/ links it.
 */
export async function buildPresetSitemapEntries(
  rootDir = repoRoot,
  {
    baseUrl = DEFAULT_BASE_URL,
    lastmod,
    presetMeta,
  }: { baseUrl?: string; lastmod?: string; presetMeta?: PresetMetaTable } = {},
): Promise<SitemapEntry[]> {
  const table = presetMeta ?? (await buildPresetMetaMap(rootDir));
  const catalogRaw = await readFile(
    path.join(rootDir, PRESET_CATALOG_PATH),
    'utf8',
  );
  const catalog = JSON.parse(catalogRaw) as { generatedAt?: string };

  const generatedAt =
    lastmod ??
    (catalog.generatedAt && ISO_DATE_PATTERN.test(catalog.generatedAt)
      ? catalog.generatedAt
      : await resolveLastmodDate(rootDir, [PRESET_CATALOG_PATH]));

  // Only advertise an image when the preview actually shipped; a sitemap that
  // points at missing images is worse than one with no image block at all.
  // The shipped set is decided by the *tracked* preview-failures report that
  // generate:thumbnails maintains — not by scanning the local previews
  // directory, which is gitignored and only exists on machines that ran
  // generate:previews. Reading the directory made the artifact depend on the
  // machine that generated it: CI and fresh checkouts produced
  // api/og-preset URLs while a previews-equipped checkout produced preview
  // URLs, so check:seo failed on one of the two depending on what was
  // committed. The failures report is generated, tracked, and identical
  // everywhere, so the committed sitemap now matches every environment.
  const failuresRaw = await readFile(
    path.join(rootDir, PRESET_PREVIEW_FAILURES_PATH),
    'utf8',
  ).catch(() => '[]');
  const failedPreviews = new Set(
    (JSON.parse(failuresRaw) as Array<{ presetId: string }>).map(
      (entry) => entry.presetId,
    ),
  );

  return indexablePresetIds(table).map((id) => {
    const [title, author] = table[id] as PresetMetaEntry;
    const credit = author ? ` by ${author}` : '';
    return {
      loc: `${baseUrl}/?preset=${encodeURIComponent(id)}`,
      lastmod: generatedAt,
      changefreq: 'monthly' as const,
      priority: '0.6',
      imageLoc: failedPreviews.has(id)
        ? `${baseUrl}/api/og-preset?id=${encodeURIComponent(id)}`
        : `${baseUrl}/milkdrop-presets/previews/${id}.png`,
      imageTitle: `${title} | Stims`,
      imageCaption: `${title}${credit}, a MilkDrop preset running live in the browser on Stims.`,
    };
  });
}

/**
 * The catalog table (functions/shared/preset-meta.ts): every bundled preset,
 * the root catalog first and then each library, first entry wins.
 *
 * Each entry records its title and author, where its .milk file is served,
 * which topic hubs list it (by Browse's own filter, presetTopicMask), and
 * whether its page is indexed: fixtures and nameless presets carry noindex,
 * and a preset with the same name and credit as an earlier indexable one
 * names that one as canonical. 72 library presets repeat a root preset that
 * way: the same preset, re-encoded with a version header.
 */
export async function buildPresetMetaMap(
  rootDir = repoRoot,
): Promise<PresetMetaTable> {
  // Root catalog plus the bundled libraries, discovered by directory the same
  // way generate-thumbnails does. The libraries are ~a third of the browsable
  // catalog, and reading only the root left 932 presets — the whole
  // cream-of-the-crop set among them — with no title or author here. Sharing
  // one of those produced a card that guessed both from the slug, crediting
  // "ORB - Fire and Fumes 2" to an author named "Cotc".
  const libraryDir = path.join(rootDir, PRESET_LIBRARIES_DIR);
  const libraryCatalogs = (
    await readdir(libraryDir, { withFileTypes: true }).catch(() => [])
  )
    .filter((entry) => entry.isDirectory())
    // Sorted, because readdir returns filesystem order: macOS hands back the
    // libraries in one order and Linux ext4 in another, which shuffled the
    // insertion order of this map and so the bytes of preset-meta.json. The
    // key set was identical either way, so nothing was wrong with the data --
    // but the file could not be byte-compared against a regeneration until the
    // order was pinned, which is what check:seo now does.
    .map((entry) => entry.name)
    .sort()
    .map((name) => path.join(libraryDir, name, 'catalog.json'));

  const blankLandings = readBlankLandingIds(rootDir);
  const primaryByName = new Map<string, string>();
  const meta: PresetMetaTable = {};
  for (const catalogPath of [
    path.join(rootDir, PRESET_CATALOG_PATH),
    ...libraryCatalogs,
  ]) {
    const raw = await readFile(catalogPath, 'utf8').catch(() => null);
    if (!raw) continue;
    const catalog = JSON.parse(raw) as { presets?: PresetCatalogEntry[] };
    for (const preset of catalog.presets ?? []) {
      // First catalog wins, matching the runtime's own precedence.
      if (meta[preset.id]) continue;
      const author = isNamedAuthor(preset.author) ? (preset.author ?? '') : '';
      const fileDir = presetFileDirIndex(preset.file, preset.id);
      if (preset.file && fileDir === undefined) {
        throw new Error(
          `${preset.id}: ${preset.file} is not in a directory PRESET_FILE_DIRS lists (functions/shared/preset-meta.ts)`,
        );
      }
      const topics = presetTopicMask(preset);
      let indexing = '';
      if (blankLandings.has(preset.id)) {
        indexing = NOINDEX;
      } else if (
        preset.tags?.includes(PROJECTM_FIXTURE_TAG) ||
        isNamelessPresetTitle(preset.title)
      ) {
        indexing = NOINDEX;
      } else {
        const key = `${nameKey(presentTitle(preset.title, author || undefined))}|${nameKey(author)}`;
        const primary = primaryByName.get(key);
        if (primary) indexing = primary;
        else primaryByName.set(key, preset.id);
      }
      const entry: PresetMetaEntry = [preset.title, author];
      // Positional fields, each written only when it or a later one is set.
      if (fileDir !== undefined || topics || indexing)
        entry.push(fileDir ?? -1);
      if (topics || indexing) entry.push(topics);
      if (indexing) entry.push(indexing);
      meta[preset.id] = entry;
    }
  }
  return meta;
}

export const chunkSitemapEntries = (
  entries: SitemapEntry[],
  size = PRESET_SITEMAP_CHUNK_SIZE,
) =>
  Array.from({ length: Math.ceil(entries.length / size) }, (_, index) =>
    entries.slice(index * size, (index + 1) * size),
  );

export function buildRobotsTxt(baseUrl = DEFAULT_BASE_URL) {
  // Content-Signal (contentsignals.org) declares, per crawler group, how
  // automated systems may use the content: search indexing (search), grounding
  // AI answers on fetched pages (ai-input), and model training (ai-train).
  // Signals are advisory — they are not enforced the way Allow/Disallow is —
  // so every group that names a bot repeats them. Policy matches the default
  // of Cloudflare's managed robots.txt: search and AI answers welcome,
  // training not declared as allowed.
  const contentSignal = 'Content-Signal: search=yes, ai-input=yes, ai-train=no';
  return [
    'User-agent: *',
    'Allow: /',
    contentSignal,
    '',
    'User-agent: GPTBot',
    'Allow: /',
    contentSignal,
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    contentSignal,
    '',
    'User-agent: ClaudeBot',
    'Allow: /',
    contentSignal,
    '',
    'User-agent: Google-Extended',
    'Allow: /',
    contentSignal,
    '',
    `Sitemap: ${baseUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

/** The app shell, whose site index footer this script keeps current. */
export const SITE_SHELL_PATH = 'index.html';
const SITE_INDEX_START =
  '<!-- site-index: written by `bun run generate:seo` from functions/shared/site-index.ts -->';
const SITE_INDEX_END = '<!-- /site-index -->';

/** /performance/, built by Vite, whose header this script keeps current. */
export const PERFORMANCE_PAGE_PATH = 'performance/index.html';
const SITE_HEADER_START =
  '<!-- site-header: written by `bun run generate:seo` from scripts/generate-learn-pages.ts -->';
const SITE_HEADER_END = '<!-- /site-header -->';

/** The page the asset layer answers with, status 404, for unknown paths. */
export const NOT_FOUND_OUT_FILE = 'public/404.html';

function replaceBetweenMarkers(
  html: string,
  file: string,
  [startMarker, endMarker]: [string, string],
  where: string,
  contents: string,
): string {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker);
  if (start === -1 || end < start) {
    throw new Error(
      `${file} has no generated-block markers: put ${startMarker} and ${endMarker} ${where}`,
    );
  }
  return `${html.slice(0, start + startMarker.length)}
${contents}
${html.slice(end)}`;
}

/**
 * The shell with its site index footer brought up to date. The footer sits
 * inside #app, so the raw HTML of every shell page links /presets/ and every
 * hub, and React replaces it on mount with SiteIndexFooter, which renders the
 * same sections.
 */
export function withSiteIndex(html: string): string {
  return replaceBetweenMarkers(
    html,
    SITE_SHELL_PATH,
    [SITE_INDEX_START, SITE_INDEX_END],
    'inside <div id="app">',
    siteIndexHtml(),
  );
}

/**
 * /performance/ with the header the /learn/ pages carry. The nav links to it
 * as Compatibility, so without the header a reader who followed that link had
 * no way back to the other guides.
 */
export function withSiteHeader(html: string): string {
  return replaceBetweenMarkers(
    html,
    PERFORMANCE_PAGE_PATH,
    [SITE_HEADER_START, SITE_HEADER_END],
    'at the top of <body>',
    siteHeaderHtml(),
  );
}

/**
 * The not-found page: the site header, the four places a lost visitor most
 * likely wanted, and the site index footer. The asset layer serves it with
 * status 404 (`not_found_handling` in wrangler.site.jsonc). The links carry
 * the footer's own labels, so the page names each place the way the site does.
 */
const NOT_FOUND_LINK_HREFS = ['/', PRESET_INDEX_PATH, '/learn/', '/whats-new/'];

export function renderNotFoundPage(baseUrl: string): string {
  const footerLinks = SITE_INDEX_SECTIONS.flatMap((section) => section.links);
  const links = NOT_FOUND_LINK_HREFS.map((href) => {
    const link = footerLinks.find((candidate) => candidate.href === href);
    if (!link) throw new Error(`the site index footer has no link to ${href}`);
    return link;
  });
  return renderStaticPage({
    title: 'Page not found | Stims',
    description: 'There is no Stims page at this address.',
    url: null,
    ogType: 'website',
    jsonLd: serializeJsonLd({
      '@context': 'https://schema.org',
      '@graph': [websiteNode(baseUrl)],
    }),
    main: `<h1>Page not found</h1>
<p>There is no page at this address.</p>
<ul>
${links.map(({ href, label }) => `<li><a href="${href}">${label}</a></li>`).join('\n')}
</ul>`,
  });
}

export async function buildSeoArtifacts(
  rootDir = repoRoot,
  { baseUrl = DEFAULT_BASE_URL }: { baseUrl?: string } = {},
): Promise<SeoArtifacts> {
  const sitemapEntries = await buildSitemapEntries(rootDir, { baseUrl });
  const presetMeta = await buildPresetMetaMap(rootDir);
  const presetChunks = chunkSitemapEntries(
    await buildPresetSitemapEntries(rootDir, { baseUrl, presetMeta }),
  );
  const presetCount = formatPresetCountClaim(Object.keys(presetMeta).length);
  const homeSubline = [
    `${presetCount} MilkDrop visuals that react`,
    'to your music. Free, in your browser.',
  ];
  const defaultOgCard = {
    headline: ['Stims'],
    headlineSize: 128,
    subline: homeSubline,
    eyebrow: 'Browser music visualizer',
    ariaLabel: `Stims: ${presetCount} MilkDrop visuals that react to your music, free in your browser`,
  };
  const milkdropOgCard = {
    headline: ['Your music,', 'visualized.'],
    subline: homeSubline,
    eyebrowLead: 'Stims',
    eyebrow: 'MilkDrop visualizer',
    ariaLabel: `Your music, visualized. ${presetCount} MilkDrop visuals that react to your music, free in your browser.`,
  };
  const performanceOgCard = {
    headline: ['Will it run', 'on your machine?'],
    headlineSize: 72,
    subline: [
      'Browser support, automatic quality,',
      'and what to change for smooth visuals.',
    ],
    eyebrowLead: 'Stims',
    eyebrow: 'Performance guide',
    ariaLabel:
      'Will Stims run on your machine? Browser support, automatic quality, and what to change.',
  };
  const githubSocialCard = {
    headline: ['MilkDrop,', 'in your browser.'],
    headlineSize: 80,
    subline: [
      `Play and live-edit ${presetCount} original presets`,
      'against any audio. Open source.',
    ],
    eyebrowLead: 'Stims',
    eyebrow: 'Music visualizer',
    ariaLabel: `Stims: MilkDrop in your browser. Play and live-edit ${presetCount} original presets against any audio.`,
  };
  const inlineFrames = await loadInlineFrameHref(rootDir);
  const defaultOgSvg = buildOgSvg(defaultOgCard);
  const milkdropOgSvg = buildOgSvg(milkdropOgCard);
  const performanceOgSvg = buildOgSvg(performanceOgCard);
  const iconSvg = buildAppIconSvg();
  const maskIconSvg = buildMaskIconSvg();
  // Only consumed by the .ico below; nothing links a standalone 16px PNG.
  const icon16Png = await renderSvgPng(iconSvg, { width: 16, height: 16 });
  const icon32Png = await renderSvgPng(iconSvg, { width: 32, height: 32 });
  const heroWideSvg = buildManifestScreenshotSvg({
    width: 1280,
    height: 720,
    title: 'MilkDrop Visualizer',
    subtitle: 'MilkDrop presets, reacting to your audio',
    mode: 'wide',
  });
  const heroNarrowSvg = buildManifestScreenshotSvg({
    width: 720,
    height: 1280,
    title: 'MilkDrop Visualizer',
    subtitle: 'MilkDrop presets on your phone',
    mode: 'narrow',
  });

  return {
    sitemapEntries,
    files: [
      {
        relativePath: GENERATED_OG_DEFAULT_PATH,
        contents: defaultOgSvg,
      },
      {
        relativePath: GENERATED_OG_DEFAULT_PNG_PATH,
        contents: await renderOgPng(
          buildOgSvg({ ...defaultOgCard, frameHref: inlineFrames }),
          rootDir,
        ),
      },
      {
        relativePath: GENERATED_OG_MILKDROP_PATH,
        contents: milkdropOgSvg,
      },
      {
        relativePath: GENERATED_OG_MILKDROP_PNG_PATH,
        contents: await renderOgPng(
          buildOgSvg({ ...milkdropOgCard, frameHref: inlineFrames }),
          rootDir,
        ),
      },
      {
        relativePath: GENERATED_OG_PERFORMANCE_PATH,
        contents: performanceOgSvg,
      },
      {
        relativePath: GENERATED_OG_PERFORMANCE_PNG_PATH,
        contents: await renderOgPng(
          buildOgSvg({ ...performanceOgCard, frameHref: inlineFrames }),
          rootDir,
        ),
      },
      {
        relativePath: GENERATED_GITHUB_SOCIAL_PREVIEW_PATH,
        contents: await renderOgPng(
          buildOgSvg({
            ...githubSocialCard,
            frameHref: inlineFrames,
            canvas: GITHUB_SOCIAL_PREVIEW_CANVAS,
          }),
          rootDir,
          { width: GITHUB_SOCIAL_PREVIEW_WIDTH },
        ),
      },
      {
        relativePath: GENERATED_OG_BACKDROP_PNG_PATH,
        // Half size: it is blurred, and the edge upscales it under the card.
        contents: await renderOgPng(
          buildOgBackdropSvg({ frameHref: inlineFrames }),
          rootDir,
          { width: ogWidth / 2 },
        ),
      },
      {
        relativePath: GENERATED_ICON_FAVICON_SVG_PATH,
        contents: iconSvg,
      },
      {
        relativePath: GENERATED_ICON_FAVICON_32_PATH,
        contents: icon32Png,
      },
      {
        relativePath: GENERATED_ICON_FAVICON_ICO_PATH,
        contents: encodeIco([
          { size: 16, png: icon16Png },
          { size: 32, png: icon32Png },
        ]),
      },
      {
        relativePath: GENERATED_ICON_APPLE_TOUCH_PATH,
        contents: await renderSvgPng(iconSvg, { width: 180, height: 180 }),
      },
      {
        relativePath: GENERATED_ICON_MASK_PATH,
        contents: maskIconSvg,
      },
      {
        relativePath: GENERATED_ICON_192_PATH,
        contents: await renderSvgPng(iconSvg, { width: 192, height: 192 }),
      },
      {
        relativePath: GENERATED_ICON_512_PATH,
        contents: await renderSvgPng(iconSvg, { width: 512, height: 512 }),
      },
      {
        relativePath: GENERATED_SCREENSHOT_HERO_WIDE_PATH,
        contents: await renderOgPng(heroWideSvg, repoRoot, { width: 1280 }),
      },
      {
        relativePath: GENERATED_SCREENSHOT_HERO_NARROW_PATH,
        contents: await renderOgPng(heroNarrowSvg, repoRoot, { width: 720 }),
      },
      {
        relativePath: GENERATED_SITEMAP_CHUNK_PATH,
        contents: buildSitemapChunk(sitemapEntries),
      },
      ...presetChunks.map((chunk, index) => ({
        relativePath: `public/sitemap-${PRESET_SITEMAP_FIRST_CHUNK + index}.xml`,
        contents: buildSitemapChunk(chunk),
      })),
      {
        relativePath: GENERATED_SITEMAP_INDEX_PATH,
        contents: buildSitemapIndex(sitemapEntries, baseUrl, presetChunks),
      },
      {
        relativePath: GENERATED_PRESET_META_PATH,
        // Minified on purpose: nobody reads this by hand and the edge serves it
        // on every preset route, so the ~33KB over a pretty-printed copy is
        // real. biome.json exempts it (and the rest of the generated JSON under
        // public/) from the formatter so the two cannot fight over the shape.
        contents: JSON.stringify(presetMeta),
      },
      {
        relativePath: GENERATED_ROBOTS_PATH,
        contents: buildRobotsTxt(baseUrl),
      },
      {
        relativePath: PRESET_INDEX_OUT_FILE,
        contents: renderPresetIndexPage(presetMeta, baseUrl),
      },
      {
        relativePath: SITE_SHELL_PATH,
        contents: withSiteIndex(
          await readFile(path.join(rootDir, SITE_SHELL_PATH), 'utf8'),
        ),
      },
      {
        relativePath: PERFORMANCE_PAGE_PATH,
        contents: withSiteHeader(
          await readFile(path.join(rootDir, PERFORMANCE_PAGE_PATH), 'utf8'),
        ),
      },
      {
        relativePath: NOT_FOUND_OUT_FILE,
        contents: renderNotFoundPage(baseUrl),
      },
    ],
  };
}

export async function generateSeo(
  rootDir = repoRoot,
  { baseUrl = DEFAULT_BASE_URL }: { baseUrl?: string } = {},
) {
  const publicDir = path.join(rootDir, 'public');

  for (const dir of generatedDirs) {
    await rm(path.join(publicDir, dir), { recursive: true, force: true });
  }

  // Drop stale preset chunks so a shrinking catalog cannot leave orphaned
  // sitemap files that the index no longer references but the host still serves.
  for (const name of await readdir(publicDir).catch(() => [])) {
    const chunkIndex = /^sitemap-(\d+)\.xml$/u.exec(name)?.[1];
    if (chunkIndex && Number(chunkIndex) >= PRESET_SITEMAP_FIRST_CHUNK) {
      await rm(path.join(publicDir, name), { force: true });
    }
  }

  const { files } = await buildSeoArtifacts(rootDir, { baseUrl });
  await Promise.all(
    Array.from(
      new Set(files.map(({ relativePath }) => path.dirname(relativePath))),
    ).map((relativeDir) =>
      mkdir(path.join(rootDir, relativeDir), { recursive: true }),
    ),
  );
  await Promise.all(
    files.map(({ relativePath, contents }) =>
      writeFile(path.join(rootDir, relativePath), contents),
    ),
  );
}

async function main() {
  if (process.argv.includes('--check')) {
    const checkScript = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'check-seo.ts',
    );
    const proc = Bun.spawn([process.execPath, 'run', checkScript], {
      stdout: 'inherit',
      stderr: 'inherit',
    });
    process.exitCode = await proc.exited;
    return;
  }
  await generateSeo();
}

const argvPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (argvPath && import.meta.url === pathToFileURL(argvPath).href) {
  await main();
}
