// The hosted MCP endpoint: https://toil.fyi/mcp, served by the site Worker
// through functions/mcp.ts. Streamable HTTP only, stateless, no sign-in.
//
// It exposes the read-only tool set from mcp-shared.ts (documentation and the
// preset catalog), and the screen_* tools from mcp-screen-tools.ts, which play
// music and visuals in a tab whose visitor handed over a code. Nothing here
// calls a model or starts a browser. The limits below bound what a caller can
// cost: a small request body, a per-visitor request budget, a cached catalog,
// and a small cap on open subscription streams. What a caller can do to a tab
// is bounded by the tab (src/js/core/stage-link/protocol.ts).

import { createMcpHandler } from '@modelcontextprotocol/server';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker';
import { playsOnScreen, type SearchablePreset } from './mcp-preset-search.ts';
import {
  type PresetFacts,
  registerScreenTools,
  SCREEN_INSTRUCTIONS,
} from './mcp-screen-tools.ts';
import { createMcpServer } from './mcp-shared.ts';
import { type LinkResult, STAGE_LINK_HOST } from './stage-link-room.ts';

export const MCP_PATH = '/mcp';

/** Largest JSON-RPC body accepted. Real tool calls here are under 1 KB. */
export const MAX_REQUEST_BODY_BYTES = 64 * 1024;

/** Requests one visitor may make per window, per Worker isolate. */
export const REQUESTS_PER_WINDOW = 60;
export const RATE_WINDOW_MS = 60_000;

/** Visitors tracked per isolate before the oldest windows are dropped. */
const MAX_TRACKED_VISITORS = 5_000;

/** How long a parsed catalog is reused before it is read again. */
export const CATALOG_CACHE_MS = 5 * 60_000;

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  // Mcp-Method / Mcp-Name are the 2026-07-28 routing headers; the session
  // headers stay for 2025-era clients served by the stateless legacy leg.
  'Access-Control-Allow-Headers':
    'Content-Type,mcp-session-id,Last-Event-ID,mcp-protocol-version,Mcp-Method,Mcp-Name',
  'Access-Control-Expose-Headers': 'mcp-session-id,mcp-protocol-version',
} as const;

const HOSTED_INSTRUCTIONS = [
  'This is the hosted Stims endpoint on toil.fyi. It plays live on a connected Stims page, searches the MilkDrop preset catalog, describes presets, returns launch URLs and reads Stims documentation.',
  SCREEN_INSTRUCTIONS,
  'Open a launch URL from open_preset_url to see and hear a preset in the browser.',
  'The live session tools (start_agent_session and the session_* family) drive a headless browser and are not available here; they need the local server from the repository (`bun run mcp`).',
].join('\n');

/**
 * A fixed-window counter per visitor. It lives in one isolate's memory, so it
 * is a best-effort brake, not a global quota: Cloudflare may run several
 * isolates, and each keeps its own count. That is enough here because every
 * tool is a cheap read or one short message to a tab, and the link to a tab
 * has limits of its own; there is no paid call for a determined caller to
 * reach.
 */
export class VisitorRateLimiter {
  private windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit = REQUESTS_PER_WINDOW,
    private readonly windowMs = RATE_WINDOW_MS,
    private readonly maxVisitors = MAX_TRACKED_VISITORS,
  ) {}

  /** Seconds until the visitor may try again, or 0 when allowed now. */
  take(visitor: string, now = Date.now()): number {
    const current = this.windows.get(visitor);
    if (!current || now - current.start >= this.windowMs) {
      this.windows.delete(visitor);
      this.windows.set(visitor, { start: now, count: 1 });
      this.prune();
      return 0;
    }
    if (current.count >= this.limit) {
      return Math.max(
        1,
        Math.ceil((current.start + this.windowMs - now) / 1000),
      );
    }
    current.count += 1;
    return 0;
  }

  get size() {
    return this.windows.size;
  }

  // Map iteration order is insertion order, and a fresh window is
  // re-inserted, so the first keys are the stalest.
  private prune() {
    while (this.windows.size > this.maxVisitors) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) return;
      this.windows.delete(oldest);
    }
  }
}

type CatalogFetcher = () => Promise<Response>;

/**
 * Wraps a catalog fetcher so its body is read once per CATALOG_CACHE_MS. The
 * catalog is about 2.5 MB; parsing it on every tool call would spend most of
 * a request's CPU budget on the same answer.
 */
export function cachedCatalogFetcher(
  fetchCatalog: CatalogFetcher,
  ttlMs = CATALOG_CACHE_MS,
  clock: () => number = Date.now,
): CatalogFetcher {
  let cached: { text: string; at: number } | null = null;
  let pending: Promise<string | null> | null = null;

  return async () => {
    if (cached && clock() - cached.at < ttlMs) {
      return new Response(cached.text, {
        headers: { 'content-type': 'application/json' },
      });
    }
    pending ??= (async () => {
      try {
        const response = await fetchCatalog();
        if (!response.ok) return null;
        const text = await response.text();
        cached = { text, at: clock() };
        return text;
      } catch {
        return null;
      } finally {
        pending = null;
      }
    })();
    const text = await pending;
    if (text === null) {
      return new Response('catalog unavailable', { status: 502 });
    }
    return new Response(text, {
      headers: { 'content-type': 'application/json' },
    });
  };
}

/** What the playing tools ask about a preset, read once per
 * CATALOG_CACHE_MS. */
function cachedPresetFacts(
  fetchCatalog: CatalogFetcher | undefined,
  clock: () => number = Date.now,
) {
  let cached: { facts: Map<string, PresetFacts>; at: number } | null = null;
  return async (id: string): Promise<PresetFacts | null | undefined> => {
    if (!cached || clock() - cached.at >= CATALOG_CACHE_MS) {
      const response = await fetchCatalog?.();
      if (!response?.ok) return undefined;
      const { presets } = (await response.json()) as {
        presets: SearchablePreset[];
      };
      cached = {
        facts: new Map(
          presets.map(({ id, title, sensoryProfile }) => [
            id,
            { title, playsOnScreen: playsOnScreen(sensoryProfile) },
          ]),
        ),
        at: clock(),
      };
    }
    return cached.facts.get(id) ?? null;
  };
}

/** The part of a service binding this uses. */
export type StageLinkBinding = {
  fetch: (request: Request) => Promise<Response>;
};

export type HostedMcpOptions = {
  /** Reads catalog.json; the site passes its ASSETS binding. */
  fetchCatalog?: CatalogFetcher;
  /** Reads preset-descriptions.json the same way. */
  fetchDescriptions?: CatalogFetcher;
  /** The stims-sync Worker. Without it the screen_* tools say they are off. */
  stageLink?: StageLinkBinding;
  limiter?: VisitorRateLimiter;
};

const validator = new CfWorkerJsonSchemaValidator();

function withCors(response: Response, extra: Record<string, string> = {}) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries({ ...corsHeaders, ...extra })) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function tooManyRequests(retryAfterSeconds: number) {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32000,
        message: `Too many requests. Try again in ${retryAfterSeconds} seconds.`,
      },
    }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        'content-type': 'application/json',
        'retry-after': String(retryAfterSeconds),
        'cache-control': 'no-store',
      },
    },
  );
}

/**
 * Builds the fetch handler for the hosted endpoint. One instance per isolate:
 * the limiter and the catalog cache live as long as it does.
 */
export function createHostedMcpHandler(options: HostedMcpOptions = {}) {
  const limiter = options.limiter ?? new VisitorRateLimiter();
  const fetchCatalog = options.fetchCatalog
    ? cachedCatalogFetcher(options.fetchCatalog)
    : undefined;
  const fetchDescriptions = options.fetchDescriptions
    ? cachedCatalogFetcher(options.fetchDescriptions)
    : undefined;
  const presetFacts = cachedPresetFacts(fetchCatalog);
  const callStageLink = async (
    path: string,
    body: Record<string, unknown>,
  ): Promise<LinkResult | null> => {
    if (!options.stageLink) return null;
    try {
      const response = await options.stageLink.fetch(
        new Request(`https://${STAGE_LINK_HOST}${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      );
      return response.ok ? ((await response.json()) as LinkResult) : null;
    } catch {
      return null;
    }
  };

  // One fresh McpServer per HTTP request: the 2026-07-28 transport is
  // stateless by design (no session affinity, so any isolate can answer), and
  // 2025-era clients fall through to the SDK's stateless legacy leg with the
  // same factory.
  const handler = createMcpHandler(
    ({ requestInfo }) => {
      const server = createMcpServer({
        jsonSchemaValidator: validator,
        instructions: HOSTED_INSTRUCTIONS,
        fetchCatalog,
        fetchDescriptions,
      });
      registerScreenTools(server, {
        call: callStageLink,
        presetFacts,
        visitor: requestInfo?.headers.get('cf-connecting-ip') ?? 'unknown',
      });
      return server;
    },
    {
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      // No tool emits progress or subscribes to anything, so 'auto' answers
      // every call with one JSON body; this caps any listen streams anyway.
      maxSubscriptions: 16,
    },
  );

  return async function handleMcpRequest(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const declaredLength = Number(request.headers.get('content-length'));
    if (declaredLength > MAX_REQUEST_BODY_BYTES) {
      return withCors(new Response('Request body too large.', { status: 413 }));
    }

    const visitor = request.headers.get('cf-connecting-ip') || 'unknown';
    const retryAfter = limiter.take(visitor);
    if (retryAfter > 0) return tooManyRequests(retryAfter);

    const response = await handler.fetch(request);
    return withCors(response, { 'cache-control': 'no-store' });
  };
}
