/**
 * Verifies the deployed site's edge is reachable and not gated behind a
 * Cloudflare challenge.
 *
 * Fetches the unfurler-facing routes on the base URL (first argument,
 * default https://toil.fyi) and fails on cf-mitigated challenges,
 * interstitial bodies, or 4xx/5xx. DNS-only failures warn instead of
 * failing unless STRICT_DNS_FAILURES=1.
 *
 * The list is the social-card surface plus one page of each kind the sitemap
 * advertises: a share link is unfurled by a crawler, not a browser, so these
 * are what a challenge or a 404 actually breaks. The sitemap routes are here
 * because every /discover/ and /author/ page 404ed in production, with an
 * empty body, and nothing noticed until an audit curled one. /milkdrop/ used to be here and went
 * stale silently when the app routes changed; that is why this check also
 * asserts on the card endpoints rather than a human-browsed page.
 *
 * It also requests every script and stylesheet the home page loads from
 * /assets/: a page whose bundle is missing still answers 200 and is blank.
 * And it asks for one that does not exist there: a 404 that browsers may keep
 * strands whoever loads the page during a release.
 *
 * scripts/site-release.ts runs the same checks before and after a production
 * deploy, and undoes the deploy when one that passed before it fails after.
 */

const ENDPOINTS = [
  '/',
  // The HTML a share resolves to: title, description, canonical, OG tags.
  '/?preset=rovastar-parallel-universe',
  // The per-preset card itself, and the generic fallback it must not
  // silently become.
  '/api/og-preset?id=rovastar-parallel-universe',
  '/og/milkdrop.png',
  // One of each route kind the sitemap lists. These have no file behind them
  // (the edge middleware serves the shell), so only a request proves them.
  '/discover/audio-reactive',
  '/author/geiss',
  '/learn/play/',
];

/** The home page's scripts and stylesheets, checked as one result. */
const HOME_ASSETS = '/ (scripts and styles)';

/** A hashed file no build makes. */
const MISSING_ASSET = '/assets/no-such-file-00000000.js';

const REQUEST_TIMEOUT_MS = 15_000;

export type EdgeResult = {
  endpoint: string;
  /** `HTTP/1.1 200 OK`, or the request error. */
  detail: string;
  /**
   * Why the check failed, or null when it passed. `http` means the site
   * answered and the answer was wrong; `dns` and `network` mean no answer
   * arrived, which can be this machine's fault as easily as the site's.
   */
  failure: { kind: 'http' | 'dns' | 'network'; reason: string } | null;
};

function requestFailure(endpoint: string, err: unknown): EdgeResult {
  const text = String(err);
  const isDns = /getaddrinfo|ENOTFOUND|DNS/.test(text);
  return {
    endpoint,
    detail: `Request error: ${text}`,
    failure: isDns
      ? { kind: 'dns', reason: 'DNS resolution failed.' }
      : { kind: 'network', reason: 'Request failed.' },
  };
}

async function httpFailure(res: Response): Promise<string | null> {
  if (res.headers.get('cf-mitigated')?.toLowerCase().includes('challenge')) {
    return 'Cloudflare managed challenge is enabled for this endpoint.';
  }
  if (res.status === 403 && (await res.text()).includes('Just a moment')) {
    return 'Received Cloudflare challenge interstitial body.';
  }
  return res.status >= 400 ? `Non-success response (${res.status}).` : null;
}

async function checkEndpoint(
  baseUrl: string,
  endpoint: string,
): Promise<EdgeResult> {
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const reason = await httpFailure(res);
    return {
      endpoint,
      detail: `HTTP/1.1 ${res.status} ${res.statusText}`,
      failure: reason ? { kind: 'http', reason } : null,
    };
  } catch (err: unknown) {
    return requestFailure(endpoint, err);
  }
}

async function checkHomeAssets(baseUrl: string): Promise<EdgeResult> {
  const endpoint = HOME_ASSETS;
  try {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2);
    const html = await (await fetch(`${baseUrl}/`, { signal })).text();
    const assets = [
      ...new Set(
        [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(
          (match) => match[1] as string,
        ),
      ),
    ];
    if (!assets.some((asset) => asset.endsWith('.js'))) {
      return {
        endpoint,
        detail: 'no script found',
        failure: { kind: 'http', reason: 'The home page loads no script.' },
      };
    }
    const broken: string[] = [];
    await Promise.all(
      assets.map(async (asset) => {
        const res = await fetch(`${baseUrl}${asset}`, { signal });
        const type = res.headers.get('content-type') ?? '';
        await res.body?.cancel();
        const expected = asset.endsWith('.js') ? 'javascript' : 'css';
        if (!res.ok || !type.includes(expected)) {
          broken.push(`${asset} (${res.status} ${type || 'no type'})`);
        }
      }),
    );
    return {
      endpoint,
      detail: `${assets.length} files`,
      failure: broken.length
        ? { kind: 'http', reason: `Not served: ${broken.sort().join(', ')}` }
        : null,
    };
  } catch (err: unknown) {
    return requestFailure(endpoint, err);
  }
}

async function checkMissingAsset(baseUrl: string): Promise<EdgeResult> {
  const endpoint = MISSING_ASSET;
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await res.body?.cancel();
    const caching = res.headers.get('cache-control') ?? 'no Cache-Control';
    const kept = res.status === 404 && !caching.includes('no-store');
    return {
      endpoint,
      detail: `HTTP/1.1 ${res.status} ${res.statusText}`,
      failure: kept
        ? {
            kind: 'http',
            reason: `Browsers may keep this 404 (${caching}); it needs no-store.`,
          }
        : null,
    };
  } catch (err: unknown) {
    return requestFailure(endpoint, err);
  }
}

/** Runs every check against `baseUrl` (no trailing slash). */
export async function checkProductionEdge(
  baseUrl: string,
): Promise<EdgeResult[]> {
  return Promise.all([
    ...ENDPOINTS.map((endpoint) => checkEndpoint(baseUrl, endpoint)),
    checkHomeAssets(baseUrl),
    checkMissingAsset(baseUrl),
  ]);
}

if (import.meta.main) {
  const baseUrl = (process.argv[2] || 'https://toil.fyi').replace(/\/$/, '');
  const results = await checkProductionEdge(baseUrl);
  for (const { endpoint, detail, failure } of results) {
    console.log(`[${endpoint}] ${detail}`);
    console.log(failure ? `  ❌ ${failure.reason}` : '  ✅ Reachable.');
  }

  const failures = results.flatMap(({ failure }) => failure ?? []);
  if (failures.length > 0) {
    if (
      failures.every(({ kind }) => kind === 'dns') &&
      process.env.STRICT_DNS_FAILURES !== '1'
    ) {
      console.log('\nProduction edge checks completed with DNS warnings.');
      process.exit(0);
    }
    console.error('\n❌ Production edge checks found failures.');
    process.exit(1);
  }
  console.log('\nAll production edge checks passed.');
}
