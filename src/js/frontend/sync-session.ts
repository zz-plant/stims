// Watch-together session transport. Talks to the stims-sync Worker
// (scripts/sync-room-worker.ts): the host broadcasts preset changes over a
// WebSocket and viewers follow along. Module-level store so the settings
// panel UI and the App-level bridge share one connection; React reads it via
// useSyncExternalStore.

import { SyncRoomCreateResponseSchema } from '../core/edge-contracts.ts';

const SYNC_BASE = 'https://stims-sync.kanavj.workers.dev';
const HOST_KEY_STORAGE_PREFIX = 'stims-sync-host-key:';
const RECONNECT_BASE_DELAY_MS = 1000;
// Capped lower than a "give up gracefully" backoff would normally go: for a
// watch-together session, staying in sync IS the feature, so once backoff
// climbs a viewer shouldn't sit more than ~8s between attempts. Schedule:
// 1s, 2s, 4s, 8s, 8s, 8s… (was capped at 15s).
const RECONNECT_MAX_DELAY_MS = 8000;

export type SyncRole = 'host' | 'viewer';

export interface SyncSessionState {
  status: 'idle' | 'connecting' | 'connected' | 'error';
  room: string | null;
  role: SyncRole | null;
  peers: number;
  error: string | null;
}

export interface SyncPresetMessage {
  presetId: string;
  title: string | null;
}

const IDLE_STATE: SyncSessionState = {
  status: 'idle',
  room: null,
  role: null,
  peers: 0,
  error: null,
};

let state: SyncSessionState = IDLE_STATE;
let socket: WebSocket | null = null;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let intentionalClose = false;
// The preset the host last sent (or a viewer last received); used to avoid
// echo loops when the bridge observes the preset change it just applied.
let lastSyncedPresetId: string | null = null;

const stateListeners = new Set<() => void>();
const presetListeners = new Set<(message: SyncPresetMessage) => void>();

function setState(next: Partial<SyncSessionState>): void {
  state = { ...state, ...next };
  for (const listener of stateListeners) {
    listener();
  }
}

export function subscribeSyncSession(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function getSyncSessionState(): SyncSessionState {
  return state;
}

export function onSyncPreset(
  listener: (message: SyncPresetMessage) => void,
): () => void {
  presetListeners.add(listener);
  return () => presetListeners.delete(listener);
}

export function getLastSyncedPresetId(): string | null {
  return lastSyncedPresetId;
}

function storedHostKey(room: string): string | null {
  try {
    return sessionStorage.getItem(`${HOST_KEY_STORAGE_PREFIX}${room}`);
  } catch {
    return null;
  }
}

function connect(room: string, hostKey: string | null): void {
  intentionalClose = false;
  const role: SyncRole = hostKey ? 'host' : 'viewer';
  setState({ status: 'connecting', room, role, error: null });

  const url = new URL(`${SYNC_BASE}/api/rooms/${room}/ws`);
  url.protocol = url.protocol.replace('http', 'ws');
  if (hostKey) url.searchParams.set('key', hostKey);

  const ws = new WebSocket(url.toString());
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectAttempts = 0;
    setState({ status: 'connected' });
  };

  ws.onmessage = (event) => {
    if (socket !== ws) return;
    try {
      const message = JSON.parse(String(event.data)) as {
        type?: string;
        presetId?: string;
        title?: string | null;
        count?: number;
      };
      if (message.type === 'peers' && typeof message.count === 'number') {
        setState({ peers: message.count });
        return;
      }
      if (message.type === 'preset' && typeof message.presetId === 'string') {
        lastSyncedPresetId = message.presetId;
        for (const listener of presetListeners) {
          listener({
            presetId: message.presetId,
            title: message.title ?? null,
          });
        }
      }
    } catch {
      // Malformed frame; ignore.
    }
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (intentionalClose) {
      setState(IDLE_STATE);
      return;
    }
    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempts,
      RECONNECT_MAX_DELAY_MS,
    );
    reconnectAttempts += 1;
    setState({ status: 'connecting' });
    reconnectTimer = setTimeout(() => connect(room, hostKey), delay);
  };
}

export async function startHostSession(): Promise<string> {
  leaveSyncSession();
  const response = await fetch(`${SYNC_BASE}/api/rooms`, { method: 'POST' });
  if (!response.ok) {
    setState({
      status: 'error',
      error: 'Could not start a watch party. Try again in a moment.',
    });
    throw new Error(`Room creation failed: ${response.status}`);
  }
  const parsed = SyncRoomCreateResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    setState({
      status: 'error',
      error: 'Could not start a watch party. Try again in a moment.',
    });
    throw new Error('Room creation returned an unexpected response body');
  }
  const { room, hostKey } = parsed.data;
  try {
    sessionStorage.setItem(`${HOST_KEY_STORAGE_PREFIX}${room}`, hostKey);
  } catch {
    // Session storage unavailable; the session still works until reload.
  }
  connect(room, hostKey);
  return room;
}

// Joins as viewer, or resumes as host when this tab created the room.
export function joinSyncRoom(room: string): void {
  if (state.room === room && state.status !== 'idle') return;
  leaveSyncSession();
  connect(room, storedHostKey(room));
}

export function leaveSyncSession(): void {
  intentionalClose = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  lastSyncedPresetId = null;
  if (socket) {
    const ws = socket;
    socket = null;
    try {
      ws.close(1000, 'Left session');
    } catch {
      // Already closed.
    }
  }
  setState(IDLE_STATE);
}

export function sendSyncPreset(presetId: string, title: string | null): void {
  if (state.role !== 'host' || socket?.readyState !== WebSocket.OPEN) return;
  lastSyncedPresetId = presetId;
  socket.send(JSON.stringify({ type: 'preset', presetId, title }));
}

export function syncShareUrl(room: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('sync', room);
  return url.toString();
}

// The ?sync param keeps the address bar shareable and lets this tab resume
// as host after a reload. replaceState (not the route system) because the
// sync room is transport state, not a route the panel system owns.
export function setSyncUrlParam(room: string | null): void {
  const url = new URL(window.location.href);
  if (room === null) {
    url.searchParams.delete('sync');
  } else {
    url.searchParams.set('sync', room);
  }
  window.history.replaceState(window.history.state, '', url.toString());
}

/**
 * One action for menus and the command palette: create a room (unless this
 * tab already hosts one), put the invite link on the clipboard, and report
 * what happened through `announce`. The clipboard write after the room fetch
 * can lose transient user activation in stricter browsers, so a copy failure
 * still reports a live session — the ?sync link sits in the address bar.
 */
/**
 * The room this tab hosts, creating one if it does not have it yet. Shared by
 * the watch-party action and the external-display path, which both need "a
 * URL another browser can follow this one from" and must not each invent
 * their own room.
 *
 * `alreadyHosting` lets callers word their own message differently for a
 * fresh session versus a reused one.
 */
export async function ensureHostRoom(): Promise<{
  room: string;
  url: string;
  alreadyHosting: boolean;
} | null> {
  const current = state.role === 'host' ? state.room : null;
  if (current) {
    return { room: current, url: syncShareUrl(current), alreadyHosting: true };
  }
  try {
    const room = await startHostSession();
    setSyncUrlParam(room);
    return { room, url: syncShareUrl(room), alreadyHosting: false };
  } catch {
    return null;
  }
}

export async function startOrCopyWatchParty(
  announce: (message: string) => void,
): Promise<void> {
  const hosted = await ensureHostRoom();
  if (!hosted) {
    announce('Could not start a watch party.');
    return;
  }
  const { room, alreadyHosting: wasHosting } = hosted;
  try {
    await navigator.clipboard.writeText(syncShareUrl(room));
    announce(
      wasHosting
        ? 'Watch party link copied.'
        : 'Watch party started and link copied.',
    );
  } catch {
    announce('Watch party is live. Copy the link from the address bar.');
  }
}
