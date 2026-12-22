import { afterEach, describe, expect, mock, test } from 'bun:test';
import { onRequest } from '../../functions/mcp.ts';
import { mcpServerCardProblems } from '../../scripts/check-seo.ts';
import {
  CATALOG_CACHE_MS,
  cachedCatalogFetcher,
  createHostedMcpHandler,
  MAX_REQUEST_BODY_BYTES,
  VisitorRateLimiter,
} from '../../scripts/mcp-http.ts';

function rpc(
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new Request('https://toil.fyi/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

async function readRpc(response: Response) {
  const body = await response.text();
  const event = body.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(event ? event.slice('data: '.length) : body);
}

const catalog = {
  presets: [
    {
      id: 'aurora-test',
      title: 'Aurora Test',
      author: 'Tester',
      tags: ['calm'],
    },
    // The live catalog has presets with no author; search must not throw.
    { id: 'nameless', title: 'Nameless', tags: ['aurora'] },
  ],
};

describe('hosted MCP endpoint on the site Worker', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('serves the read-only tools and none of the browser session tools', async () => {
    const response = await onRequest({ request: rpc('tools/list') });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const { result } = await readRpc(response);
    const names = result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain('search_presets');
    expect(names).toContain('read_doc_section');
    expect(names.some((name: string) => name.startsWith('session_'))).toBe(
      false,
    );
    expect(names).not.toContain('start_agent_session');
    expect(names).not.toContain('run_quality_gate');
  });

  test('reuses the catalog within the cache window', async () => {
    const source = mock(async () => new Response(JSON.stringify(catalog)));
    const handle = createHostedMcpHandler({ fetchCatalog: source });

    for (let i = 0; i < 2; i += 1) {
      const { result } = await readRpc(
        await handle(
          rpc('tools/call', {
            name: 'search_presets',
            arguments: { query: 'aurora' },
          }),
        ),
      );
      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain('Aurora Test');
      expect(result.content[0].text).toContain('Nameless');
    }
    expect(source).toHaveBeenCalledTimes(1);
  });

  test('passes the ASSETS binding from the Pages context', async () => {
    globalThis.fetch = mock(async () => {
      throw new Error('the hosted endpoint must not fetch toil.fyi itself');
    }) as unknown as typeof fetch;
    const assets = {
      fetch: mock(async (request: Request) => {
        expect(new URL(request.url).pathname).toBe(
          '/milkdrop-presets/catalog.json',
        );
        return new Response(JSON.stringify(catalog));
      }),
    };
    const call = () =>
      onRequest({
        request: rpc('tools/call', {
          name: 'get_preset_info',
          arguments: { presetId: 'aurora-test' },
        }),
        env: { ASSETS: assets },
      });

    for (let i = 0; i < 2; i += 1) {
      const { result } = await readRpc(await call());
      expect(result.content[0].text).toContain('Aurora Test');
    }
    expect(assets.fetch).toHaveBeenCalledTimes(1);
  });

  test('introduces itself with the version its server card publishes', async () => {
    const card = await Bun.file(
      new URL('../../public/.well-known/mcp/server-card.json', import.meta.url),
    ).json();
    expect(mcpServerCardProblems(card)).toEqual([]);

    // The card's own remote is the URL a client would open next.
    const response = await onRequest({
      request: new Request(
        card.remotes[0].url,
        rpc('initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test', version: '0' },
        }),
      ),
    });
    const { result } = await readRpc(response);
    expect(result.serverInfo.version).toBe(card.version);
  });

  test('server card check rejects the pre-SEP-2127 shape and long descriptions', () => {
    expect(
      mcpServerCardProblems({
        name: 'Stims (toil.fyi)',
        description: 'x'.repeat(101),
      }),
    ).toHaveLength(5);
  });

  test('answers a CORS preflight without touching the limiter', async () => {
    const limiter = new VisitorRateLimiter(1);
    const handle = createHostedMcpHandler({ limiter });
    for (let i = 0; i < 3; i += 1) {
      const response = await handle(
        new Request('https://toil.fyi/mcp', { method: 'OPTIONS' }),
      );
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-headers')).toContain(
        'mcp-protocol-version',
      );
    }
    expect(limiter.size).toBe(0);
  });

  test('refuses a body over the size limit before parsing it', async () => {
    const handle = createHostedMcpHandler();
    const big = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1);
    const response = await handle(
      new Request('https://toil.fyi/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': String(big.length),
        },
        body: big,
      }),
    );
    expect(response.status).toBe(413);
  });

  test('limits each visitor and leaves other visitors alone', async () => {
    const handle = createHostedMcpHandler({
      limiter: new VisitorRateLimiter(2),
    });
    const from = (ip: string) =>
      handle(rpc('tools/list', {}, { 'cf-connecting-ip': ip }));

    expect((await from('203.0.113.1')).status).toBe(200);
    expect((await from('203.0.113.1')).status).toBe(200);
    const limited = await from('203.0.113.1');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.headers.get('access-control-allow-origin')).toBe('*');
    expect((await readRpc(limited)).error.message).toContain(
      'Too many requests',
    );

    expect((await from('203.0.113.2')).status).toBe(200);
  });
});

describe('VisitorRateLimiter', () => {
  test('opens a new window once the old one has passed', () => {
    const limiter = new VisitorRateLimiter(1, 1_000);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 500)).toBe(1);
    expect(limiter.take('a', 1_000)).toBe(0);
  });

  test('forgets the stalest visitors past its cap', () => {
    const limiter = new VisitorRateLimiter(1, 60_000, 3);
    for (const visitor of ['a', 'b', 'c', 'd']) limiter.take(visitor, 0);
    expect(limiter.size).toBe(3);
    // 'a' was dropped, so it starts a fresh window instead of being limited.
    expect(limiter.take('a', 1)).toBe(0);
  });
});

describe('cachedCatalogFetcher', () => {
  test('rereads the catalog after the cache window', async () => {
    let now = 0;
    const source = mock(async () => new Response('{"presets":[]}'));
    const fetchCatalog = cachedCatalogFetcher(
      source,
      CATALOG_CACHE_MS,
      () => now,
    );
    await fetchCatalog();
    await fetchCatalog();
    expect(source).toHaveBeenCalledTimes(1);
    now = CATALOG_CACHE_MS;
    await fetchCatalog();
    expect(source).toHaveBeenCalledTimes(2);
  });

  test('does not cache a failed read', async () => {
    const source = mock(async () => new Response('nope', { status: 500 }));
    const fetchCatalog = cachedCatalogFetcher(source);
    expect((await fetchCatalog()).ok).toBe(false);
    expect((await fetchCatalog()).ok).toBe(false);
    expect(source).toHaveBeenCalledTimes(2);
  });
});
