/**
 * StageLink: one Durable Object per link between a Stims tab and the AI its
 * visitor invited. Exported by scripts/sync-room-worker.ts, so it deploys
 * with the watch-party rooms (`wrangler deploy --config wrangler.sync.jsonc`).
 *
 * The tab opens a WebSocket and is told a code. The visitor gives the code to
 * their AI, whose first call trades it for a longer key; the code is dead
 * from then on. Every later call carries the key, is passed to the tab, and
 * waits for the tab's answer.
 *
 * Two doors:
 *   - public, for the tab: `GET /api/stages/ws` and, after a dropped
 *     connection, `GET /api/stages/:code/ws?resume=`;
 *   - private, for the hosted MCP endpoint: `POST /connect` and
 *     `POST /perform` on STAGE_LINK_HOST. The site Worker reaches them over a
 *     service binding. No public address has that host name, so a code cannot
 *     be guessed at from outside except through /mcp and its limits.
 *
 * Nothing is kept once a link ends: the object deletes its own storage.
 */
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  type EndReason,
  type FromTab,
  LINK_LIMITS,
  normalizeCode,
  RateWindow,
  STAGE_LINK_VERSION,
  type ToTab,
} from '../src/js/core/stage-link/protocol.ts';

export const STAGE_LINK_HOST = 'stage-link.internal';

/** Pages that may open a link. Another site has no use for one, and this
 * keeps it from spending ours. */
const ALLOWED_ORIGIN =
  /^(https:\/\/toil\.fyi|https:\/\/([a-z0-9-]+-)?stims\.kanavj\.workers\.dev|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

/** The site closed the page or the visitor pressed Disconnect. Anything else
 * is a lost connection, which may come back. */
const DELIBERATE_CLOSE = [1000, 1001];
const REPLACED_CLOSE = 4001;

export type LinkFailure =
  /** Wrong, used, expired or ended. Never says which: a guesser learns
   * nothing, and the remedy is the same. */
  | 'gone'
  /** The link stands but the tab has lost its connection. */
  | 'tab-away'
  | 'no-answer'
  | 'busy'
  | 'too-fast'
  | 'too-large';

export type LinkResult =
  | { ok: true; stage: string }
  /** The tab's own words, unchecked. `parseStageReply` is what reads them. */
  | { ok: true; reply: unknown }
  | { ok: false; failure: LinkFailure; retryAfterSeconds?: number };

interface LinkRecord {
  code: string;
  resumeKey: string;
  /** Null until an AI has used the code. */
  secret: string | null;
  codeExpiresAt: number;
  endsAt: number;
  lastCommandAt: number;
  /** When the tab's connection dropped; null while it is up. */
  lostAt: number | null;
}

export function randomToken(length: number): string {
  // Bytes past the last whole multiple of the alphabet are thrown away, so
  // every letter is equally likely.
  const usable = 256 - (256 % CODE_ALPHABET.length);
  let out = '';
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < usable && out.length < length) {
        out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      }
    }
  }
  return out;
}

/** When this link has to end, and why, if nothing else happens. */
export function linkDeadline(record: LinkRecord): {
  at: number;
  reason: EndReason;
} {
  // An unused code lasts its ten minutes even if the tab drops out: on a
  // phone, handing the code over means leaving the browser.
  if (!record.secret) {
    return { at: record.codeExpiresAt, reason: 'code-expired' };
  }
  const deadline: { at: number; reason: EndReason } = {
    at: Math.min(record.endsAt, record.lastCommandAt + LINK_LIMITS.idleMs),
    reason: 'timed-out',
  };
  if (record.lostAt !== null) {
    const giveUpAt = record.lostAt + LINK_LIMITS.resumeMs;
    if (giveUpAt < deadline.at) return { at: giveUpAt, reason: 'stopped' };
  }
  return deadline;
}

const answer = (result: LinkResult) => Response.json(result);
const failed = (failure: LinkFailure, retryAfterSeconds?: number) =>
  answer({
    ok: false,
    failure,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  });

export class StageLink {
  private readonly pending = new Map<
    string,
    (result: { reply: unknown } | LinkFailure) => void
  >();
  private readonly rate = new RateWindow(LINK_LIMITS.commandsPerMinute, 60_000);

  constructor(private readonly state: DurableObjectState) {
    // Answered without waking the object, so an idle link costs nothing.
    this.state.setWebSocketAutoResponse?.(
      new WebSocketRequestResponsePair('ping', 'pong'),
    );
  }

  private read(): Promise<LinkRecord | undefined> {
    return this.state.storage.get<LinkRecord>('link');
  }

  private async write(record: LinkRecord): Promise<void> {
    await this.state.storage.put('link', record);
    await this.state.storage.setAlarm(linkDeadline(record).at);
  }

  private tab(): WebSocket | null {
    return (
      this.state
        .getWebSockets()
        .find((socket) => socket.readyState === WebSocket.OPEN) ?? null
    );
  }

  private send(socket: WebSocket, message: ToTab): boolean {
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private accept(): { client: WebSocket; server: WebSocket } {
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    return { client: pair[0], server: pair[1] };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/open') return this.open(url);
    if (url.pathname === '/resume') return this.resume(url);
    if (request.method === 'POST' && url.pathname === '/connect') {
      return this.connect();
    }
    if (request.method === 'POST' && url.pathname === '/perform') {
      return this.perform(
        (await request.json()) as { secret: string; command: unknown },
      );
    }
    return new Response('Not found', { status: 404 });
  }

  private async open(url: URL): Promise<Response> {
    // Two tabs drew the same code. The Worker draws again.
    if (await this.read()) return new Response('Taken', { status: 409 });
    const now = Date.now();
    const record: LinkRecord = {
      code: url.searchParams.get('code') ?? '',
      resumeKey: randomToken(24),
      secret: null,
      codeExpiresAt: now + LINK_LIMITS.codeLifetimeMs,
      endsAt: now + LINK_LIMITS.sessionMs,
      lastCommandAt: now,
      lostAt: null,
    };
    await this.write(record);
    const { client, server } = this.accept();
    this.send(server, {
      type: 'code',
      code: record.code,
      expiresAt: record.codeExpiresAt,
      resumeKey: record.resumeKey,
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async resume(url: URL): Promise<Response> {
    const record = await this.read();
    if (!record || url.searchParams.get('key') !== record.resumeKey) {
      // Over the socket, because a page cannot read why one was refused and
      // would go on trying.
      const pair = new WebSocketPair();
      pair[1].accept?.();
      this.send(pair[1], { type: 'ended', reason: 'stopped' });
      pair[1].close(1000, 'stopped');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.close(REPLACED_CLOSE, 'Replaced');
      } catch {
        // Already closed.
      }
    }
    record.lostAt = null;
    await this.write(record);
    const { client, server } = this.accept();
    this.send(
      server,
      record.secret
        ? { type: 'connected', endsAt: record.endsAt }
        : {
            type: 'code',
            code: record.code,
            expiresAt: record.codeExpiresAt,
            resumeKey: record.resumeKey,
          },
    );
    return new Response(null, { status: 101, webSocket: client });
  }

  private async connect(): Promise<Response> {
    const record = await this.read();
    const now = Date.now();
    if (!record || record.secret || now >= record.codeExpiresAt) {
      return failed('gone');
    }
    record.secret = randomToken(20);
    record.lastCommandAt = now;
    record.endsAt = now + LINK_LIMITS.sessionMs;
    await this.write(record);
    // A tab that is away hears of it when it comes back.
    const tab = this.tab();
    if (tab) this.send(tab, { type: 'connected', endsAt: record.endsAt });
    return answer({ ok: true, stage: `${record.code}-${record.secret}` });
  }

  private async perform({
    secret,
    command,
  }: {
    secret: string;
    command: unknown;
  }): Promise<Response> {
    const record = await this.read();
    const now = Date.now();
    if (!record?.secret || record.secret !== secret) return failed('gone');
    if (now >= linkDeadline(record).at) return failed('gone');
    if (JSON.stringify(command ?? null).length > LINK_LIMITS.commandBytes) {
      return failed('too-large');
    }
    if (this.pending.size >= LINK_LIMITS.inFlight) return failed('busy');
    const wait = this.rate.take(now);
    if (wait > 0) return failed('too-fast', Math.ceil(wait / 1000));
    const tab = this.tab();
    if (!tab) return failed('tab-away');

    record.lastCommandAt = now;
    await this.write(record);

    const id = crypto.randomUUID();
    const result = await new Promise<{ reply: unknown } | LinkFailure>(
      (resolve) => {
        const timer = setTimeout(
          () => settle('no-answer'),
          LINK_LIMITS.replyMs,
        );
        const settle = (value: { reply: unknown } | LinkFailure) => {
          clearTimeout(timer);
          this.pending.delete(id);
          resolve(value);
        };
        this.pending.set(id, settle);
        if (
          !this.send(tab, {
            type: 'command',
            v: STAGE_LINK_VERSION,
            id,
            command,
          })
        ) {
          settle('tab-away');
        }
      },
    );
    return typeof result === 'string'
      ? failed(result)
      : answer({ ok: true, reply: result.reply });
  }

  async webSocketMessage(_socket: WebSocket, raw: unknown): Promise<void> {
    if (typeof raw !== 'string' || raw.length > LINK_LIMITS.replyBytes) return;
    let message: FromTab;
    try {
      message = JSON.parse(raw) as FromTab;
    } catch {
      return;
    }
    if (message?.type === 'stop') {
      await this.end('stopped');
      return;
    }
    if (message?.type !== 'reply') return;
    // Not read here. The hosted connector rebuilds a reply from its known
    // fields before an AI sees any of it (mcp-screen-tools.ts), and a second
    // copy of that list here would drop every field added since the last
    // time this Worker was released.
    this.pending.get(message.id)?.({ reply: message.reply });
  }

  async webSocketClose(socket: WebSocket, code: number): Promise<void> {
    try {
      // 1005 and 1006 may be received but never sent.
      socket.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    await this.lost(DELIBERATE_CLOSE.includes(code));
  }

  async webSocketError(): Promise<void> {
    await this.lost(false);
  }

  private async lost(deliberate: boolean): Promise<void> {
    // A replaced socket closing after its successor opened.
    if (this.tab()) return;
    for (const settle of [...this.pending.values()]) settle('tab-away');
    if (deliberate) {
      await this.end('stopped');
      return;
    }
    const record = await this.read();
    if (!record || record.lostAt !== null) return;
    record.lostAt = Date.now();
    await this.write(record);
  }

  async alarm(): Promise<void> {
    const record = await this.read();
    if (!record) return;
    const deadline = linkDeadline(record);
    if (Date.now() < deadline.at) {
      await this.state.storage.setAlarm(deadline.at);
      return;
    }
    await this.end(deadline.reason);
  }

  private async end(reason: EndReason): Promise<void> {
    for (const settle of [...this.pending.values()]) settle('gone');
    for (const socket of this.state.getWebSockets()) {
      this.send(socket, { type: 'ended', reason });
      try {
        socket.close(1000, reason);
      } catch {
        // Already closed.
      }
    }
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
  }
}

export interface StageLinkEnv {
  STAGE_LINK?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  STAGE_LINK_LIMITER?: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
}

async function allowed(env: StageLinkEnv, key: string): Promise<boolean> {
  if (!env.STAGE_LINK_LIMITER) return true;
  return (await env.STAGE_LINK_LIMITER.limit({ key })).success;
}

/** Answers the link's routes; null when the request is for something else. */
export async function handleStageLink(
  request: Request,
  env: StageLinkEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const links = env.STAGE_LINK;
  if (!links) return null;
  const room = (code: string) => links.get(links.idFromName(code));

  if (url.hostname === STAGE_LINK_HOST) {
    if (request.method !== 'POST') {
      return new Response('Not found', { status: 404 });
    }
    const body = (await request.json()) as Record<string, unknown>;
    if (url.pathname === '/connect') {
      // Guessing is hopeless at this rate: there are 850 billion codes and
      // each one lives ten minutes.
      if (!(await allowed(env, `connect:${String(body.visitor)}`))) {
        return failed('too-fast', 60);
      }
      const code = normalizeCode(body.code);
      if (!code) return failed('gone');
      return room(code).fetch(
        new Request('https://stage/connect', { method: 'POST' }),
      );
    }
    if (url.pathname === '/perform') {
      const match = /^([a-z2-9]+)-([a-z2-9]+)$/.exec(String(body.stage));
      if (!match || match[1]?.length !== CODE_LENGTH) return failed('gone');
      return room(match[1]).fetch(
        new Request('https://stage/perform', {
          method: 'POST',
          body: JSON.stringify({ secret: match[2], command: body.command }),
        }),
      );
    }
    return new Response('Not found', { status: 404 });
  }

  const resume = /^\/api\/stages\/([a-z2-9]{8})\/ws$/.exec(url.pathname);
  if (url.pathname !== '/api/stages/ws' && !resume) return null;
  if (request.headers.get('Upgrade') !== 'websocket') {
    return new Response('Expected WebSocket', { status: 426 });
  }
  if (!ALLOWED_ORIGIN.test(request.headers.get('Origin') ?? '')) {
    return new Response('Not allowed from here', { status: 403 });
  }
  const visitor = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!(await allowed(env, `open:${visitor}`))) {
    return new Response('Too many', { status: 429 });
  }

  if (resume?.[1]) {
    const target = new URL('https://stage/resume');
    target.searchParams.set('key', url.searchParams.get('resume') ?? '');
    return room(resume[1]).fetch(new Request(target, request));
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = randomToken(CODE_LENGTH);
    const response = await room(code).fetch(
      new Request(`https://stage/open?code=${code}`, request),
    );
    if (response.status !== 409) return response;
  }
  return new Response('Try again', { status: 503 });
}
