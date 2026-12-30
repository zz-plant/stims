/**
 * This tab's end of the link to an AI: opens it, shows its code, hands
 * commands to the performer and sends back what happened.
 *
 * A module-level store, like `sync-session.ts`, so the card on the stage, the
 * Settings row and the palette all speak of the same link. Nothing connects
 * until the visitor presses a button, and nothing is stored: closing the tab
 * ends the link, and so does pressing Disconnect.
 */
import {
  type EndReason,
  type FromTab,
  LINK_LIMITS,
  type StageReply,
  type ToTab,
} from '../../core/stage-link/protocol.ts';
import { readStageLinkBase } from './link-address.ts';
import type { ShowState } from './performer.ts';

export type StageLinkStatus =
  /** No link and no card. */
  | 'closed'
  /** The card explains the feature and offers a code. */
  | 'offer'
  | 'opening'
  /** A code is on screen and nobody has used it. */
  | 'waiting'
  | 'connected'
  | 'ended'
  | 'error';

export interface StageLinkState {
  status: StageLinkStatus;
  code: string | null;
  codeExpiresAt: number | null;
  /** The visitor is holding the AI off. */
  paused: boolean;
  /** The last thing the AI did, for the card. */
  lastAction: string | null;
  /** The planned show that is on, or was last. */
  show: { title: string | null; state: ShowState } | null;
  /** The connection dropped and is being picked up again. */
  reconnecting: boolean;
  endReason: EndReason | 'lost' | null;
}

export interface LinkPerformer {
  begin(): Promise<void>;
  end(): void;
  perform(command: unknown): Promise<StageReply>;
  pauseChanged(): void;
  replayShow(): Promise<void>;
}

const CLOSED: StageLinkState = {
  status: 'closed',
  code: null,
  codeExpiresAt: null,
  paused: false,
  lastAction: null,
  show: null,
  reconnecting: false,
  endReason: null,
};

/** Cloudflare drops a silent connection; the relay answers this without
 * waking up. */
const PING_MS = 45_000;
const RETRY_MS = 2_000;
const ALIVE_WITHIN_MS = 3_000;

let state: StageLinkState = CLOSED;
let socket: WebSocket | null = null;
let performer: LinkPerformer | null = null;
let resume: { code: string; key: string } | null = null;
let droppedAt: number | null = null;
let lastHeardAt = 0;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<() => void>();

function publish(patch: Partial<StageLinkState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeStageLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getStageLinkState(): StageLinkState {
  return state;
}

export const isStageLinkOpen = (): boolean =>
  state.status === 'opening' ||
  state.status === 'waiting' ||
  state.status === 'connected';

/** The bridge component hands over the thing that can play this stage. */
export function setLinkPerformer(next: LinkPerformer | null): void {
  performer = next;
}

export function noteLinkAction(what: string): void {
  publish({ lastAction: what });
}

export function noteLinkShow(show: StageLinkState['show']): void {
  publish({ show });
}

function dropSocket(): void {
  if (pingTimer) clearInterval(pingTimer);
  if (retryTimer) clearTimeout(retryTimer);
  pingTimer = null;
  retryTimer = null;
  const old = socket;
  socket = null;
  if (!old) return;
  try {
    old.close(1000, 'Done');
  } catch {
    // Already closed.
  }
}

function send(message: FromTab): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function finish(
  status: 'ended' | 'closed' | 'error',
  reason?: EndReason,
): void {
  const wasPlaying = isStageLinkOpen();
  dropSocket();
  resume = null;
  droppedAt = null;
  publish({
    ...CLOSED,
    status,
    endReason: status === 'ended' ? (reason ?? 'lost') : null,
  });
  if (wasPlaying) performer?.end();
}

async function answer(id: string, command: unknown): Promise<void> {
  const from = socket;
  const reply = (await performer?.perform(command)) ?? {
    ok: false as const,
    refusal: 'not-ready' as const,
  };
  // The link may have ended, or been replaced, while the command ran.
  if (socket === from) send({ type: 'reply', id, reply });
}

function onMessage(data: unknown): void {
  if (typeof data !== 'string' || data === 'pong') return;
  let message: ToTab;
  try {
    message = JSON.parse(data) as ToTab;
  } catch {
    return;
  }
  switch (message.type) {
    case 'code':
      resume = { code: message.code, key: message.resumeKey };
      publish({
        status: 'waiting',
        code: message.code,
        codeExpiresAt: message.expiresAt,
        reconnecting: false,
      });
      return;
    case 'connected':
      publish({
        status: 'connected',
        code: null,
        codeExpiresAt: null,
        reconnecting: false,
      });
      return;
    case 'command':
      if (state.status === 'connected') {
        void answer(message.id, message.command);
      }
      return;
    case 'ended':
      finish('ended', message.reason);
  }
}

function openSocket(address: string): void {
  const ws = new WebSocket(address);
  socket = ws;
  ws.onmessage = (event) => {
    if (socket !== ws) return;
    lastHeardAt = performance.now();
    onMessage(event.data);
  };
  ws.onopen = () => {
    if (socket !== ws) return;
    droppedAt = null;
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, PING_MS);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    tryAgain();
  };
}

function reconnect(): void {
  if (!resume) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const { code, key } = resume;
  openSocket(`${readStageLinkBase()}/api/stages/${code}/ws?resume=${key}`);
}

/**
 * The page came back into view. A phone may have frozen it and dropped the
 * connection without saying so, and a socket can look open for minutes after
 * that, so ask for a sign of life rather than trust it.
 */
export function checkStageLink(): void {
  if (!resume) return;
  if (retryTimer) {
    reconnect();
    return;
  }
  const asked = socket;
  if (asked?.readyState !== WebSocket.OPEN) return;
  const since = lastHeardAt;
  asked.send('ping');
  setTimeout(() => {
    if (socket === asked && lastHeardAt === since) {
      socket = null;
      asked.close();
      publish({ reconnecting: true });
      reconnect();
    }
  }, ALIVE_WITHIN_MS);
}

/** A phone changing networks, or a moment without signal. */
function tryAgain(): void {
  const now = Date.now();
  if (!resume) {
    finish('error');
    return;
  }
  droppedAt ??= now;
  if (now - droppedAt > LINK_LIMITS.resumeMs) {
    finish('ended');
    return;
  }
  publish({ reconnecting: true });
  retryTimer = setTimeout(reconnect, RETRY_MS);
}

/** Shows the card that explains this and offers a code. */
export function offerStageLink(): void {
  if (isStageLinkOpen()) return;
  publish({ ...CLOSED, status: 'offer' });
}

/** From the visitor's press of "Get a code", and only from a press: this is
 * also the tap that lets the browser play sound. */
export async function openStageLink(): Promise<void> {
  if (isStageLinkOpen()) return;
  dropSocket();
  resume = null;
  droppedAt = null;
  publish({ ...CLOSED, status: 'opening' });
  try {
    await performer?.begin();
  } catch (error) {
    console.warn('The stage could not start for a linked AI.', error);
    finish('error');
    return;
  }
  // Cancelled while the stage was starting.
  if (state.status !== 'opening') return;
  openSocket(`${readStageLinkBase()}/api/stages/ws`);
}

/** Disconnect, cancel a waiting code, or put the card away. */
export function closeStageLink(): void {
  send({ type: 'stop' });
  finish('closed');
}

export function setStageLinkPaused(paused: boolean): void {
  if (state.status !== 'connected') return;
  publish({ paused });
  performer?.pauseChanged();
}

/** The last show again, without asking the AI for it. */
export function replayStageShow(): void {
  void performer?.replayShow();
}

export function resetStageLinkForTests(): void {
  dropSocket();
  resume = null;
  droppedAt = null;
  performer = null;
  state = CLOSED;
  listeners.clear();
}
