// POST /mcp — the hosted Stims MCP server (streamable HTTP, no sign-in).
//
// The handler and its limits live in scripts/mcp-http.ts; this file only
// mounts it on the site Worker and hands it the catalog through the ASSETS
// binding, so tool calls read the deployed catalog.json without a network
// round trip back to toil.fyi. STAGE_LINK is the stims-sync Worker, which
// holds the connection to a tab an AI has been let into.

import {
  createHostedMcpHandler,
  type StageLinkBinding,
} from '../scripts/mcp-http.ts';

type Assets = { fetch: (request: Request) => Promise<Response> };

interface EventContext {
  request: Request;
  env?: { ASSETS?: Assets; STAGE_LINK?: StageLinkBinding };
}

const CATALOG_PATH = '/milkdrop-presets/catalog.json';
const DESCRIPTIONS_PATH = '/milkdrop-presets/preset-descriptions.json';

type Handler = ReturnType<typeof createHostedMcpHandler>;

// One handler per isolate (per ASSETS binding), so the visitor limiter and
// the catalog cache outlive a single request.
const handlers = new WeakMap<Assets, Handler>();
let withoutAssets: Handler | null = null;

function handlerFor(
  assets: Assets | undefined,
  stageLink: StageLinkBinding | undefined,
  origin: string,
): Handler {
  if (!assets) {
    withoutAssets ??= createHostedMcpHandler();
    return withoutAssets;
  }
  let handler = handlers.get(assets);
  if (!handler) {
    handler = createHostedMcpHandler({
      fetchCatalog: () =>
        assets.fetch(new Request(new URL(CATALOG_PATH, origin))),
      fetchDescriptions: () =>
        assets.fetch(new Request(new URL(DESCRIPTIONS_PATH, origin))),
      stageLink,
    });
    handlers.set(assets, handler);
  }
  return handler;
}

export async function onRequest(context: EventContext): Promise<Response> {
  const origin = new URL(context.request.url).origin;
  return handlerFor(
    context.env?.ASSETS,
    context.env?.STAGE_LINK,
    origin,
  )(context.request);
}
