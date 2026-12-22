# auth.md

This page is for AI agents and the people who run them. Stims (toil.fyi) has no
authentication: no accounts, no OAuth flows, no API keys, and no registration
step. Nothing here answers 401, and there is no OAuth metadata to discover
because there is no authorization server. If a guide told you to sign in to this
site, it is out of date.

## What an agent can use without credentials

- `/llms.txt` — curated site index for agents; `/llms-full.txt` — the full
  document, including every URL flag and the embed protocol.
- `/.well-known/api-catalog` — RFC 9727 linkset of this host's machine-readable
  resources.
- `/openapi.json` — request and response contracts for the HTTP API under
  `/api/*`.
- `/.well-known/agent-skills/index.json` — Agent Skills for driving and
  embedding the visualizer.
- `?agent=true` appended to any page URL keeps rendering while the tab reports
  itself hidden and exposes `window.__stims_agent`.
- `/mcp` — the hosted MCP endpoint (streamable HTTP, read-only tools: docs
  and the preset catalog). Add it to an MCP client by URL; there is no sign-in
  or OAuth step. `/.well-known/mcp/server-card.json` describes it. The full
  server with browser session control runs over stdio from a clone of
  https://github.com/zz-plant/stims (see
  https://github.com/zz-plant/stims/blob/main/docs/MCP_SERVER.md).

## The one token

Deleting a published video link is the only request that takes a credential.
When a person publishes one from the page (**Publish a video link…**),
the response carries a `deleteToken` for that link alone. Sending it as
`Authorization: Bearer <deleteToken>` on `DELETE /api/flipbooks/<id>` removes
the link; any other token gets a 403. It cannot be requested separately, it opens
nothing else, and publishing itself only works from a toil.fyi page.

## Limits

The model-backed routes under `/api/*` are optional and depend on the
deployment's model configuration; playback and editing never need them. Per-IP
rate limits apply to video upload, the model-backed routes and `/mcp`. If a request
fails, the response body explains why; retrying with credentials will not help,
because there is no higher tier than anonymous.
