// Edge middleware for preset routes.
//
// Eight jobs:
//   1. `/preset/<id>` used to 404 with an empty body even though this file
//      already parsed that shape. It now redirects to the canonical query form.
//   2. `/?preset=<id>` gets real per-preset <title>, description, canonical,
//      og:url and OG image. Before, canonical and og:url stayed pinned to the
//      site root, so every preset told crawlers it was the same page and every
//      social share collapsed onto `/`. A preset the catalog table marks
//      noindex, or as a copy of another, says so in its robots or canonical.
//   3. Curated `/discover/<slug>` and `/author/<slug>` routes get the app
//      shell plus their own metadata (there is no file behind those paths),
//      and every preset in their collection as links inside #app.
//   4. A retired `/discover/<slug>` redirects to the page that replaced it,
//      and the bare `/author` and `/discover` parents redirect to /presets/.
//   5. `/learn*` requests negotiate between the static HTML pages and their
//      generated markdown siblings: `Accept: text/markdown` answers with the
//      .md asset, everything else with HTML.
//   6. HTML responses carry a Link header naming the site's machine-readable
//      surfaces (llms.txt, sitemap, OpenAPI, api-catalog, MCP card, skills
//      index), and /learn pages name their markdown alternate.
//   7. A request on www.toil.fyi, or with AI-chat citation characters left on
//      the end of its path or query, redirects to the clean toil.fyi URL.
//   8. A file missing from /assets/ answers 404 with `no-store`. Files that
//      exist there never reach this Worker (wrangler.site.jsonc).

import {
  resolveSemanticRoute,
  retiredDiscoverTarget,
  semanticRouteHeading,
} from './discover-slugs.ts';
import { canonicalUrlRedirect } from './shared/canonical-url.ts';
import {
  buildHubCollectionContent,
  collectionSectionHtml,
} from './shared/collection-page.ts';
import {
  appendVideoMetadata,
  renderVideoSharePage,
} from './shared/flipbook-page.ts';
import {
  type FlipbookEnv,
  loadPresetFlipbook,
} from './shared/flipbook-store.ts';
import {
  type LearnPage,
  learnMarkdownPath,
  learnRequestTarget,
} from './shared/learn-pages.ts';
import { loadPresetMeta, presetIndexing } from './shared/preset-meta.ts';
import {
  buildPresetPageContent,
  CREDIT_SEPARATOR,
  PRESET_DOWNLOAD_LABEL,
  PRESET_TOPICS_HEADING,
  presetPageDescription,
  presetPageHref,
} from './shared/preset-page.ts';
import { INDEXED_ROBOTS, PRESET_INDEX_PATH } from './shared/site-index.ts';
import {
  breadcrumbList,
  MILKDROP_ENTITY,
  personNode,
  presetItemList,
  serializeJsonLd,
  websiteNode,
} from './shared/structured-data.ts';

/**
 * The one <noscript> that carries page content for crawlers that run no
 * JavaScript: the body's fallback in index.html. A bare `noscript` selector
 * also matched the stylesheet fallback in <head> and any other <noscript> the
 * build adds, so every page shipped its heading several times over.
 */
export const NOSCRIPT_FALLBACK_SELECTOR = 'noscript#stims-noscript';

/**
 * The React root. Content the edge writes here is real DOM in the raw HTML,
 * not <noscript>; React replaces it on mount with the same content, rendered
 * by the workspace (CollectionPageDetails, SiteIndexFooter).
 */
export const APP_ROOT_SELECTOR = 'div#app';

interface EventContext {
  request: Request;
  next: () => Promise<Response>;
  env?: FlipbookEnv & {
    ASSETS?: { fetch: (request: Request) => Promise<Response> };
  };
}

function escapeAttribute(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isEmbedRequest(url: URL) {
  return ['embedded', 'preview', 'embed', 'chromeless'].some(
    (key) => url.searchParams.get(key) === 'true',
  );
}

function allowExternalFraming(response: Response, enabled: boolean) {
  if (!enabled) return response;

  const headers = new Headers(response.headers);
  headers.delete('x-frame-options');

  const directives = (headers.get('content-security-policy') ?? '')
    .split(';')
    .map((directive) => directive.trim())
    .filter(
      (directive) =>
        directive.length > 0 &&
        !directive.toLowerCase().startsWith('frame-ancestors '),
    );
  directives.push('frame-ancestors *');
  headers.set('content-security-policy', directives.join('; '));

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Site-wide machine-readable surfaces, advertised on every response the worker
 * renders as HTML (and on the /learn markdown endpoints) so an agent that
 * never parses HTML can still find them. Relations are IANA-registered except
 * the three the discovery specs themselves define: `api-catalog` (RFC 9727),
 * `mcp` and `agent-skills` (their respective drafts).
 */
const DISCOVERY_LINK_HEADER = [
  '</llms.txt>; rel="describedby"; type="text/plain"; title="Site index for LLMs"',
  '</sitemap.xml>; rel="sitemap"; type="application/xml"',
  '</openapi.json>; rel="service-desc"; type="application/json"',
  '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
  '</.well-known/mcp/server-card.json>; rel="mcp"; type="application/json"',
  '</.well-known/agent-skills/index.json>; rel="agent-skills"; type="application/json"',
].join(', ');

export { DISCOVERY_LINK_HEADER };

function isHtml(response: Response) {
  return response.headers.get('content-type')?.includes('text/html') ?? false;
}

/** Quote-safe text for a Link header `title=` parameter. */
const linkTitle = (value: string) => value.replace(/["\\]/gu, '');

/** Append the discovery Link header to an HTML response; pass others through. */
function withDiscoveryLinks(response: Response): Response {
  if (!isHtml(response)) return response;
  const headers = new Headers(response.headers);
  headers.append('link', DISCOVERY_LINK_HEADER);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * /learn/ pages exist twice: as static HTML and as markdown siblings the
 * build writes next to them. An explicit `Accept: text/markdown` gets the
 * markdown (RFC 9110 negotiation, `Content-Location` pointing at the .md
 * URL); everything else gets HTML. Both carry `Vary: Accept` so caches do
 * not mix representations, and the Link header names the other representation
 * plus the site's machine-readable surfaces. Unknown /learn* paths keep their
 * asset-layer answer (usually 404).
 */
async function handleLearnRequest(context: EventContext): Promise<Response> {
  const { request, next } = context;
  const url = new URL(request.url);
  const target = learnRequestTarget(url.pathname);
  if (!target) return next();

  const wantsMarkdown =
    target.kind === 'markdown' ||
    ((request.headers.get('accept') ?? '').includes('text/markdown') &&
      Boolean(context.env?.ASSETS));
  if (wantsMarkdown) {
    return serveLearnMarkdown(
      context,
      target.page,
      url,
      target.kind === 'markdown',
    );
  }

  const response = await next();
  if (!isHtml(response)) return response;
  const headers = new Headers(response.headers);
  headers.append('vary', 'Accept');
  headers.append(
    'link',
    `${DISCOVERY_LINK_HEADER}, </${learnMarkdownPath(target.page).replace(/^\//u, '')}>; rel="alternate"; type="text/markdown"; title="${linkTitle(target.page.seoTitle)}"`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * /whats-new/ has one HTML page and one markdown sibling, generated by
 * scripts/generate-whats-new.ts. Same negotiation as /learn/: an explicit
 * `Accept: text/markdown` (or the `.md` URL) gets the markdown, everything
 * else the HTML, both with `Vary: Accept` and the alternate link.
 */
async function handleWhatsNewRequest(context: EventContext): Promise<Response> {
  const { request, next } = context;
  const url = new URL(request.url);
  const directMarkdown = url.pathname === '/whats-new.md';
  const wantsMarkdown =
    directMarkdown ||
    ((request.headers.get('accept') ?? '').includes('text/markdown') &&
      Boolean(context.env?.ASSETS));
  if (wantsMarkdown) {
    const asset = await context.env?.ASSETS?.fetch(
      new Request(new URL('/whats-new.md', url.origin)),
    );
    if (!asset?.ok) return context.next();
    const headers = new Headers(asset.headers);
    headers.set('content-type', 'text/markdown; charset=utf-8');
    if (!directMarkdown) {
      headers.set(
        'content-location',
        new URL('/whats-new.md', url.origin).toString(),
      );
    }
    headers.append('vary', 'Accept');
    headers.append('link', DISCOVERY_LINK_HEADER);
    return new Response(asset.body, {
      status: asset.status,
      statusText: asset.statusText,
      headers,
    });
  }

  const response = await next();
  if (!isHtml(response)) return response;
  const headers = new Headers(response.headers);
  headers.append('vary', 'Accept');
  headers.append(
    'link',
    `${DISCOVERY_LINK_HEADER}, </whats-new.md>; rel="alternate"; type="text/markdown"; title="What's new in Stims — Markdown source"`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Serve a learn page's markdown sibling from the asset store. */
async function serveLearnMarkdown(
  context: EventContext,
  page: LearnPage,
  url: URL,
  directRequest: boolean,
): Promise<Response> {
  const asset = await context.env?.ASSETS?.fetch(
    new Request(new URL(learnMarkdownPath(page), url.origin)),
  );
  if (!asset?.ok) return context.next();
  const headers = new Headers(asset.headers);
  headers.set('content-type', 'text/markdown; charset=utf-8');
  if (!directRequest) {
    headers.set(
      'content-location',
      new URL(learnMarkdownPath(page), url.origin).toString(),
    );
  }
  headers.append('vary', 'Accept');
  headers.append('link', DISCOVERY_LINK_HEADER);
  return new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
}

/**
 * A file missing from /assets/. public/_headers gives every answer under that
 * path a year of caching, a 404 included, and a browser that asked for a
 * hashed file while a release was going out kept it: the page stayed on
 * "Still loading" on every later visit.
 */
async function handleAssetRequest(context: EventContext): Promise<Response> {
  const response = await context.next();
  if (response.status !== 404) return response;
  return new Response(null, {
    status: 404,
    headers: { 'cache-control': 'no-store' },
  });
}

/**
 * The asset layer answers a path with no file with an empty 404
 * (`not_found_handling` in wrangler.site.jsonc). Give it the site's 404 page.
 * A 404 that already says what it holds, such as the API's, is left alone.
 * The page's own Cache-Control goes with it, since the path's may keep a file
 * for a day.
 */
async function withNotFoundPage(
  context: EventContext,
  response: Response,
): Promise<Response> {
  if (response.status !== 404 || response.headers.has('content-type')) {
    return response;
  }
  const page = await context.env?.ASSETS?.fetch(
    new Request(new URL('/404', context.request.url)),
  );
  if (!page?.ok) return response;
  const headers = new Headers(response.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  return withDiscoveryLinks(
    new Response(page.body, { status: 404, statusText: 'Not Found', headers }),
  );
}

export async function onRequest(context: EventContext): Promise<Response> {
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/assets/')) return handleAssetRequest(context);
  return withNotFoundPage(context, await route(context, url));
}

async function route(context: EventContext, url: URL): Promise<Response> {
  const tidy = canonicalUrlRedirect(context.request.method, url);
  if (tidy) return tidy;
  if (url.pathname.startsWith('/s/')) {
    return withDiscoveryLinks(
      await renderVideoSharePage(context, url.pathname.slice(3)),
    );
  }
  if (
    url.pathname === '/learn' ||
    url.pathname === '/learn.md' ||
    url.pathname.startsWith('/learn/')
  ) {
    return handleLearnRequest(context);
  }
  if (
    url.pathname === '/whats-new' ||
    url.pathname === '/whats-new/' ||
    url.pathname === '/whats-new.md'
  ) {
    return handleWhatsNewRequest(context);
  }
  const response = await rewritePresetPage(context);
  if (url.pathname !== '/' || !context.env) return withDiscoveryLinks(response);
  const preset =
    url.searchParams.get('preset') ?? context.env.HOMEPAGE_VIDEO_PRESET;
  if (!preset) return withDiscoveryLinks(response);
  const clip = await loadPresetFlipbook(context.env, preset);
  return withDiscoveryLinks(
    clip ? appendVideoMetadata(response, clip, url.origin) : response,
  );
}

/** Hub parent paths and the /presets/ section that lists their hubs. */
const HUB_PARENT_TARGETS: Record<string, string> = {
  '/author': `${PRESET_INDEX_PATH}#authors`,
  '/discover': `${PRESET_INDEX_PATH}#collections`,
};

async function rewritePresetPage(context: EventContext): Promise<Response> {
  const { request, next } = context;
  const url = new URL(request.url);
  const embedRequest = isEmbedRequest(url);

  // Immediately skip middleware for static assets or API routes
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/vendor/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/milkdrop-presets/') ||
    url.pathname.startsWith('/api/')
  ) {
    return next();
  }

  // `/preset/<id>` is a real inbound shape (it was linked and parsed here) but
  // the site only serves the app at `/`. Redirect instead of 404ing, and keep
  // a single canonical URL form for crawlers.
  if (url.pathname.startsWith('/preset/')) {
    const pathPresetId = url.pathname.slice('/preset/'.length).split('/')[0];
    if (pathPresetId) {
      let decodedPresetId: string;
      try {
        decodedPresetId = decodeURIComponent(pathPresetId);
      } catch {
        return new Response('Malformed preset id.', { status: 400 });
      }
      const target = new URL('/', url.origin);
      target.searchParams.set('preset', decodedPresetId);
      return Response.redirect(target.toString(), 301);
    }
  }

  // `/milkdrop/` was the app's address before `/`, and old links still carry
  // it. The build puts no file there: milkdrop/index.html redirects on the
  // dev server but is not a build input, so the deployed alias answered 404
  // with an empty body. The query holds the preset and audio choice; the
  // browser carries a fragment (a shared draft) across the redirect itself.
  if (url.pathname === '/milkdrop' || url.pathname === '/milkdrop/') {
    const target = new URL('/', url.origin);
    target.search = url.search;
    return Response.redirect(target.toString(), 301);
  }

  // `/author` and `/discover` are the parents of the hub pages but have no
  // page of their own. /presets/ already lists both groups of hubs.
  const hubParentTarget = HUB_PARENT_TARGETS[url.pathname.replace(/\/$/u, '')];
  if (hubParentTarget) {
    return Response.redirect(
      new URL(hubParentTarget, url.origin).toString(),
      301,
    );
  }

  const retiredTarget = retiredDiscoverTarget(url.pathname);
  if (retiredTarget) {
    const target = new URL(retiredTarget, url.origin);
    target.search = url.search;
    return Response.redirect(target.toString(), 301);
  }

  // Curated semantic topic and author pages. Unknown slugs fall through to
  // the root-canonical shell so arbitrary paths cannot mint doorway pages.
  const semanticRoute = resolveSemanticRoute(url.pathname);
  if (semanticRoute) {
    const isAuthor = semanticRoute.kind === 'author';
    const heading = semanticRouteHeading(semanticRoute);
    const fullTitle = `${heading} — Stims`;
    const description = semanticRoute.description;
    const canonical = new URL(url.pathname, url.origin).toString();
    const oembedUrl = new URL(
      `/api/oembed?url=${encodeURIComponent(canonical)}`,
      url.origin,
    ).toString();

    // The catalog table (memoized per isolate) and the shell, in parallel.
    const [presetMeta, shellResponse] = await Promise.all([
      loadPresetMeta(context.env?.ASSETS, url.origin),
      next(),
    ]);
    const collection = presetMeta
      ? buildHubCollectionContent(presetMeta, semanticRoute)
      : null;

    let response = shellResponse;
    // Worker static assets, unlike the Pages project this site ran on, do not
    // fall back to index.html for unknown paths, so a curated route such as
    // /discover/fractal has no file and `next()` answers 404 with an empty
    // body. These routes are real pages rendered by the app shell (the client
    // parses the path), so serve the shell for them. Unknown slugs never reach
    // this branch and keep their 404, which is what stops arbitrary paths
    // from becoming doorway pages.
    if (response.status === 404 && context.env?.ASSETS) {
      response = await context.env.ASSETS.fetch(
        new Request(new URL('/', url.origin)),
      );
    }
    if (
      response.status !== 200 ||
      !response.headers.get('content-type')?.includes('text/html')
    ) {
      return response;
    }
    if (typeof HTMLRewriter === 'undefined') return response;

    const setContent = (value: string) => ({
      element(el: { setAttribute: (name: string, value: string) => void }) {
        el.setAttribute('content', value);
      },
    });

    const jsonLd = serializeJsonLd({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          '@id': `${canonical}#page`,
          name: fullTitle,
          description,
          url: canonical,
          inLanguage: 'en',
          about: isAuthor
            ? personNode(url.origin, semanticRoute.label, url.pathname)
            : MILKDROP_ENTITY,
          isPartOf: websiteNode(url.origin),
          ...(collection && collection.count > 0
            ? {
                mainEntity: presetItemList(
                  url.origin,
                  collection.groups.flatMap((group) => group.presets),
                ),
              }
            : {}),
        },
        breadcrumbList([
          { name: 'Stims', url: `${url.origin}/` },
          { name: 'Presets', url: `${url.origin}/presets/` },
          { name: heading, url: canonical },
        ]),
      ],
    });

    const rewritten = new HTMLRewriter()
      .on('title', {
        element(el) {
          el.setInnerContent(fullTitle);
        },
      })
      .on('link[rel="canonical"]', {
        element(el) {
          el.setAttribute('href', canonical);
        },
      })
      .on('meta[name="description"]', setContent(description))
      .on('meta[property="og:title"]', setContent(fullTitle))
      .on('meta[property="og:description"]', setContent(description))
      .on('meta[property="og:url"]', setContent(canonical))
      .on('meta[name="twitter:title"]', setContent(fullTitle))
      .on('meta[name="twitter:description"]', setContent(description))
      .on('head', {
        element(el) {
          el.append(
            `<link rel="alternate" type="application/json+oembed" href="${escapeAttribute(oembedUrl)}" title="${escapeAttribute(fullTitle)}" /><script type="application/ld+json">${jsonLd}</script>`,
            { html: true },
          );
        },
      })
      .on(NOSCRIPT_FALLBACK_SELECTOR, {
        element(el) {
          el.append(
            `<h1>${escapeAttribute(heading)}</h1><p>${escapeAttribute(description)}</p>`,
            { html: true },
          );
        },
      })
      // The collection itself, as links a crawler reads from the raw HTML.
      // Before, the only list was Browse's, rendered client-side and
      // virtualized, so the raw HTML of every hub held no preset link.
      .on(APP_ROOT_SELECTOR, {
        element(el) {
          if (collection && collection.count > 0) {
            el.prepend(collectionSectionHtml(collection), { html: true });
          }
        },
      })
      .transform(response);
    return allowExternalFraming(rewritten, embedRequest);
  }

  const presetId = url.searchParams.get('preset');

  // Fetch standard static response first
  const response = await next();

  // If no preset specified or non-200 or non-HTML response, return original response
  if (
    !presetId ||
    response.status !== 200 ||
    !response.headers.get('content-type')?.includes('text/html')
  ) {
    return allowExternalFraming(response, embedRequest);
  }

  if (typeof HTMLRewriter === 'undefined') {
    return allowExternalFraming(response, embedRequest);
  }

  const presetMeta = await loadPresetMeta(context.env?.ASSETS, url.origin);
  const page = presetMeta ? buildPresetPageContent(presetMeta, presetId) : null;

  // Unknown ids are left with the site's default metadata. Generating a unique
  // title and canonical for arbitrary `?preset=` values would turn the query
  // string into unbounded crawlable space full of near-duplicate pages.
  if (!page) {
    return allowExternalFraming(response, embedRequest);
  }

  // preset-meta titles carry the author as a prefix ("Rovastar - Parallel
  // Universe"); the page model strips it so the byline does not print the
  // name twice.
  const { title, author } = page;
  const authorCredit = author ? ` by ${author}` : '';
  const fullTitle = `${title}${authorCredit} — MilkDrop Preset on Stims`;
  const description = presetPageDescription(page);

  // Crawlers require absolute image URLs; /api/og-preset rasterizes the
  // per-preset card to PNG via resvg-wasm (SVG is refused by every major
  // unfurler) and falls back to the static card if rendering fails. The index
  // shell ships og:image:url and og:image:secure_url aliases pointed at the
  // static card; per the OG spec those are the same image struct as og:image,
  // so they must be rewritten too — parsers that prefer secure_url (Facebook,
  // LinkedIn) would otherwise show the generic card for every preset.
  const imageUrl = new URL(
    `/api/og-preset?id=${encodeURIComponent(presetId)}`,
    url.origin,
  ).toString();
  const imageAlt = `Social card for the ${title} preset on Stims`;

  // The URL this page should be indexed and shared as. Must match the form
  // emitted into the sitemap, or the two disagree about what the page is. A
  // copy of another preset (same name, same credit) names that one.
  const indexing = presetIndexing(presetMeta?.[presetId] ?? ['', '']);
  const canonical = new URL(
    presetPageHref(indexing.kind === 'canonical' ? indexing.id : presetId),
    url.origin,
  ).toString();

  const oembedUrl = new URL(
    `/api/oembed?url=${encodeURIComponent(canonical)}`,
    url.origin,
  ).toString();

  const setContent = (value: string) => ({
    element(el: { setAttribute: (name: string, value: string) => void }) {
      el.setAttribute('content', value);
    },
  });

  // Inject preset-specific JSON-LD structured data for search engine rich snippets
  const jsonLd = serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'VisualArtwork',
        '@id': `${canonical}#preset`,
        name: title,
        description,
        artform: 'Music visualization',
        artMedium: 'MilkDrop preset',
        // One person per hand in the chain: "Stahlregen + Geiss" is two
        // authors, and each with a page shares its @id with that page.
        ...(page.credits.length > 0
          ? {
              artist: page.credits.map((credit) =>
                personNode(url.origin, credit.name, credit.href),
              ),
            }
          : {}),
        ...(page.topics.length > 0
          ? { genre: page.topics.map((topic) => topic.label) }
          : {}),
        ...(page.download
          ? {
              encoding: {
                '@type': 'MediaObject',
                contentUrl: new URL(page.download, url.origin).toString(),
                encodingFormat: 'text/plain',
              },
            }
          : {}),
        image: imageUrl,
        url: canonical,
        isPartOf: websiteNode(url.origin),
      },
      breadcrumbList([
        { name: 'Stims', url: `${url.origin}/` },
        { name: 'Presets', url: `${url.origin}/presets/` },
        { name: title, url: canonical },
      ]),
    ],
  });

  const speculationRulesJson = JSON.stringify({
    prefetch: [
      {
        source: 'list',
        urls: [
          '/milkdrop-presets/catalog.json',
          `/milkdrop-presets/previews/${encodeURIComponent(presetId)}.png`,
        ],
      },
    ],
  });

  // What a crawler that reads only the HTML sees for this preset: the same
  // heading, byline, topic hubs and sibling presets the workspace renders
  // below the stage (PresetPageDetails.tsx), plus the preview card and a link
  // into the app.
  const linkHtml = (href: string, text: string) =>
    `<a href="${escapeAttribute(href)}">${escapeAttribute(text)}</a>`;
  const byline = page.credits.length
    ? `A MilkDrop preset by ${page.credits
        .map((credit) =>
          credit.href
            ? linkHtml(credit.href, credit.name)
            : escapeAttribute(credit.name),
        )
        .join(escapeAttribute(CREDIT_SEPARATOR))}.`
    : 'A MilkDrop preset.';
  const relatedSection = page.related
    .map(
      (group) =>
        `<h2>More presets by ${escapeAttribute(group.author)}</h2><ul>${group.presets
          .map((related) => `<li>${linkHtml(related.href, related.title)}</li>`)
          .join('')}</ul>`,
    )
    .join('');
  const download = page.download
    ? `<p><a href="${escapeAttribute(page.download)}" download>${escapeAttribute(PRESET_DOWNLOAD_LABEL)}</a></p>`
    : '';
  const topicsSection = page.topics.length
    ? `<h2>${escapeAttribute(PRESET_TOPICS_HEADING)}</h2><ul>${page.topics
        .map((topic) => `<li>${linkHtml(topic.href, topic.heading)}</li>`)
        .join('')}</ul>`
    : '';
  const presetBodyHtml = `<h1>${escapeAttribute(title)}</h1><p>${byline}</p>${download}<p><img src="${escapeAttribute(imageUrl)}" alt="${escapeAttribute(imageAlt)}" width="1200" height="630"></p>${topicsSection}${relatedSection}`;

  const rewritten = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(fullTitle);
      },
    })
    .on('link[rel="canonical"]', {
      element(el) {
        el.setAttribute('href', canonical);
      },
    })
    .on('meta[name="description"]', setContent(description))
    // Nameless presets ("11") and the projectM test fixtures stay playable
    // and listed, but out of the index (see buildPresetMetaMap).
    .on(
      'meta[name="robots"]',
      setContent(
        indexing.kind === 'noindex' ? 'noindex,follow' : INDEXED_ROBOTS,
      ),
    )
    .on('meta[property="og:title"]', setContent(fullTitle))
    .on('meta[property="og:description"]', setContent(description))
    .on('meta[property="og:url"]', setContent(canonical))
    .on('meta[property="og:image"]', setContent(imageUrl))
    .on('meta[property="og:image:url"]', setContent(imageUrl))
    .on('meta[property="og:image:secure_url"]', setContent(imageUrl))
    // The shell's value describes its static PNG card. /api/og-preset answers
    // with a JPEG, or with that PNG when rendering fails, so no single type
    // is true of the URL; without the tag, unfurlers read the bytes.
    .on('meta[property="og:image:type"]', {
      element(el: { remove: () => void }) {
        el.remove();
      },
    })
    .on('meta[property="og:image:alt"]', setContent(imageAlt))
    .on('meta[name="twitter:card"]', setContent('summary_large_image'))
    .on('meta[name="twitter:title"]', setContent(fullTitle))
    .on('meta[name="twitter:description"]', setContent(description))
    .on('meta[name="twitter:image"]', setContent(imageUrl))
    .on('meta[name="twitter:image:alt"]', setContent(imageAlt))
    .on('head', {
      element(el) {
        el.append(
          `<link rel="alternate" type="application/json+oembed" href="${escapeAttribute(oembedUrl)}" title="${escapeAttribute(fullTitle)}" /><script type="application/ld+json">${jsonLd}</script><script type="speculationrules">${speculationRulesJson}</script>`,
          {
            html: true,
          },
        );
      },
    })
    // A crawler that renders no JavaScript otherwise sees 212 characters of
    // "JavaScript is required". Crawlers that do render JavaScript skip
    // <noscript> and read the copy the workspace renders instead.
    .on(NOSCRIPT_FALLBACK_SELECTOR, {
      element(el) {
        el.append(presetBodyHtml, { html: true });
      },
    })
    .transform(response);
  return allowExternalFraming(rewritten, embedRequest);
}
