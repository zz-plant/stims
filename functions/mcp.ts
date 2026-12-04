// POST /mcp — the hosted Stims MCP server (streamable HTTP, no sign-in).
//
// The handler and its limits live in scripts/mcp-http.ts; this file only
// mounts it on the site Worker and hands it the catalog through the ASSETS
// binding, so tool calls read the deployed catalog.json without a network
// round trip back to toil.fyi.

import { createHostedMcpHandler } from '../scripts/mcp-http.ts';

type Assets = { fetch: (request: Request) => Promise<Response> };

interface EventContext {
  request: Request;
  env?: { ASSETS?: Assets };
}

const CATALOG_PATH = '/milkdrop-presets/catalog.json';

type Handler = ReturnType<typeof createHostedMcpHandler>;

// One handler per isolate (per ASSETS binding), so the visitor limiter and
// the catalog cache outlive a single request.
const handlers = new WeakMap<Assets, Handler>();
let withoutAssets: Handler | null = null;

function handlerFor(assets: Assets | undefined, origin: string): Handler {
  if (!assets) {
    withoutAssets ??= createHostedMcpHandler();
    return withoutAssets;
  }
  let handler = handlers.get(assets);
  if (!handler) {
    handler = createHostedMcpHandler({
      fetchCatalog: () =>
        assets.fetch(new Request(new URL(CATALOG_PATH, origin))),
    });
    handlers.set(assets, handler);
  }
  return handler;
}

export async function onRequest(context: EventContext): Promise<Response> {
  const origin = new URL(context.request.url).origin;
  return handlerFor(context.env?.ASSETS, origin)(context.request);
}
