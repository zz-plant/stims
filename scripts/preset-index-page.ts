/**
 * Renders /presets/, the index of every indexable preset, for generate-seo.
 *
 * Search engines reached most preset pages only through the sitemap: hub
 * pages listed their presets client-side, and 72 sitemap presets had no link
 * from anywhere. This page links each indexable preset once in its A–Z
 * list, and every hub with its count, from static HTML in the /learn/ shell.
 * It reads the same catalog table as the sitemap, so the two list the same
 * presets.
 */
import {
  AUTHOR_ROUTES,
  DISCOVER_ROUTES,
  type SemanticDiscoveryRoute,
} from '../functions/discover-slugs.ts';
import {
  buildPresetIndexContent,
  collectionListHtml,
  collectionPresetIds,
} from '../functions/shared/collection-page.ts';
import {
  indexablePresetIds,
  type PresetMetaTable,
} from '../functions/shared/preset-meta.ts';
import { PRESET_INDEX_PATH } from '../functions/shared/site-index.ts';
import {
  breadcrumbList,
  MILKDROP_ENTITY,
  serializeJsonLd,
  websiteNode,
} from '../functions/shared/structured-data.ts';
import { renderStaticPage } from './generate-learn-pages.ts';

export const PRESET_INDEX_OUT_FILE = 'public/presets/index.html';

const formatCount = (count: number) =>
  String(count).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');

const escapeHtml = (value: string) =>
  value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');

const EXTRA_STYLE = `
.hub-list{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px 20px}
.hub-list span,.preset-list li span{color:var(--muted)}
.preset-list ul{list-style:none;margin:0;padding:0;columns:16rem;column-gap:28px}
.preset-list li{break-inside:avoid;max-width:none;overflow-wrap:anywhere}
.preset-list nav ul{columns:auto;display:flex;flex-wrap:wrap;gap:2px 14px;margin:0 0 .5em}
.preset-list h3{border-bottom:1px solid var(--line);padding-bottom:.2em}
`
  .replace(/\s*\n\s*/gu, '')
  .trim();

export function renderPresetIndexPage(
  table: PresetMetaTable,
  baseUrl: string,
): string {
  const ids = indexablePresetIds(table);
  const content = buildPresetIndexContent(table, ids);
  const count = formatCount(content.count);
  const url = `${baseUrl}${PRESET_INDEX_PATH}`;
  // Search Console, Dec 2026: this page drew the site's most impressions
  // (753 in 3 months, average position 8.8) at a 5.6% click rate, 2.8% for
  // "milkdrop presets". The title now leads with the count and that it is
  // free to play online, the things a searcher compares results on.
  const title = `MilkDrop Presets: ${count} Free to Play Online | Stims`;
  const description = `${count} MilkDrop presets on Stims, by collection, by author and A–Z. Each one plays in your browser, and its page links the .milk file.`;
  // People reach this page searching "milkdrop presets" and "best milkdrop
  // presets". A newcomer gets a short list to start from and what to do with
  // a .milk file before the full A–Z. Only indexable picks: the others are
  // copies whose canonical page is listed under another id.
  const indexable = new Set(ids);
  const hallOfFame = DISCOVER_ROUTES.find(
    (route) => route.slug === 'hall-of-fame',
  );
  const picks = buildPresetIndexContent(
    table,
    hallOfFame
      ? collectionPresetIds(table, hallOfFame).filter((id) => indexable.has(id))
      : [],
  );

  const hubList = (routes: readonly SemanticDiscoveryRoute[], base: string) =>
    `<ul class="hub-list">${routes
      .map(
        (route) =>
          `<li><a href="${base}${route.slug}">${escapeHtml(route.label)}</a> <span>${formatCount(collectionPresetIds(table, route).length)}</span></li>`,
      )
      .join('')}</ul>`;

  const jsonLd = serializeJsonLd(
    {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          '@id': `${url}#page`,
          name: 'MilkDrop presets',
          description,
          url,
          inLanguage: 'en',
          about: MILKDROP_ENTITY,
          isPartOf: websiteNode(baseUrl),
          mainEntity: { '@type': 'ItemList', numberOfItems: content.count },
        },
        breadcrumbList([
          { name: 'Stims', url: `${baseUrl}/` },
          { name: 'Presets', url },
        ]),
      ],
    },
    2,
  );

  return renderStaticPage({
    title,
    description,
    url,
    ogType: 'website',
    jsonLd,
    extraStyle: EXTRA_STYLE,
    main: [
      '<h1>MilkDrop presets</h1>',
      `<p>Browse ${count} presets by collection, by author, or A–Z.</p>`,
      '<p>Each one plays live in your browser and reacts to any song, your microphone, or audio from another tab. Its page links the .milk file.</p>',
      ...(picks.count > 0
        ? [
            '<h2 id="start">Start with these</h2>',
            '<p>Hand-picked favorites from the <a href="/discover/hall-of-fame">Hall of Fame</a>.</p>',
            `<div class="preset-list">${collectionListHtml(picks)}</div>`,
          ]
        : []),
      '<h2 id="collections">Collections</h2>',
      hubList(DISCOVER_ROUTES, '/discover/'),
      '<h2 id="authors">Authors</h2>',
      hubList(AUTHOR_ROUTES, '/author/'),
      '<h2 id="milk-files">Playing a .milk file</h2>',
      '<p>A MilkDrop preset is a small text file ending in .milk: equations that decide how the picture moves with the music.</p>',
      '<ul>',
      '<li><strong>In Stims:</strong> drop a .milk file anywhere on <a href="/">toil.fyi</a>, or import .milk files or a .zip pack from Browse. Imported presets open in the editor.</li>',
      "<li><strong>In MilkDrop 2 for Winamp:</strong> copy the file into the plugin's presets folder.</li>",
      "<li><strong>In players built on projectM:</strong> add it to the player's presets folder.</li>",
      '</ul>',
      "<p>Stims plays MilkDrop 2 presets. MilkDrop 3's .milk2 files and its extra variables are not supported.</p>",
      '<p>More on <a href="/learn/milkdrop-online/">playing and editing presets in your browser</a>, and <a href="/learn/milkdrop-vs-butterchurn-projectm/">how Stims compares with Butterchurn and projectM</a>.</p>',
      '<h2 id="a-z">A–Z</h2>',
      `<div class="preset-list">${collectionListHtml(content)}</div>`,
    ].join('\n'),
  });
}
