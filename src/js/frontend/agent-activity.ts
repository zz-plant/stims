/**
 * When something other than the person at the keyboard is driving Stims — an
 * in-browser WebMCP agent, the local MCP server, an embedding page or the dev
 * live channel — this store records it so the stage can show who is acting,
 * let the visitor pause or take back control, and ask before a destructive
 * command runs.
 *
 * A plain external store (no React) so `agent-state.ts` can call it without
 * importing UI, and `AgentControlBanner` can subscribe to it.
 */
import { useSyncExternalStore } from 'react';
import type { CommandSource } from './command-registry.ts';

/**
 * Sources that are not the visitor pressing a control. The default 'agent'
 * source is the page's own automation API (ctl, e2e tests, the owner's
 * scripts), which is not an outside agent, so it stays out of this list.
 */
export type ExternalAgentSource = 'bridge' | 'embed' | 'webmcp' | 'mcp';

export type AgentConfirmationRequest = {
  actionId: string;
  label: string;
  source: ExternalAgentSource;
};

export type AgentActivityState = {
  /** An external agent has acted at least once this session. */
  active: boolean;
  /** The visitor paused external control; agent commands are refused. */
  paused: boolean;
  lastActionId: string | null;
  lastLabel: string | null;
  lastSource: ExternalAgentSource | null;
  lastAt: number | null;
  pendingConfirmation: AgentConfirmationRequest | null;
};

/**
 * Commands that change or discard something the visitor owns. An external
 * agent has to wait for the visitor to allow one of these.
 */
export const DESTRUCTIVE_AGENT_ACTIONS: readonly string[] = [
  'queue-clear',
  'sensory-reset',
  'save-preset',
  'delete-active-preset',
  'clear-recent-presets',
];

const CONFIRM_TIMEOUT_MS = 30_000;

let state: AgentActivityState = {
  active: false,
  paused: false,
  lastActionId: null,
  lastLabel: null,
  lastSource: null,
  lastAt: null,
  pendingConfirmation: null,
};

const listeners = new Set<() => void>();
let resolvePending: ((allowed: boolean) => void) | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function publish(patch: Partial<AgentActivityState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function getAgentActivity(): AgentActivityState {
  return state;
}

export function subscribeAgentActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentActivity(): AgentActivityState {
  return useSyncExternalStore(
    subscribeAgentActivity,
    getAgentActivity,
    getAgentActivity,
  );
}

export function isExternalAgentSource(
  source: CommandSource,
): source is ExternalAgentSource {
  return (
    source === 'bridge' ||
    source === 'embed' ||
    source === 'webmcp' ||
    source === 'mcp'
  );
}

export function isAgentControlPaused(): boolean {
  return state.paused;
}

export function setAgentControlPaused(paused: boolean): void {
  // Pausing while a destructive command waits for an answer declines it.
  if (paused) resolveAgentConfirmation(false);
  publish({ paused });
}

/** Take back the stage: pause external commands and decline any pending ask. */
export function takeBackAgentControl(): void {
  resolveAgentConfirmation(false);
  publish({ paused: true });
}

export function noteExternalAgentAction(
  actionId: string,
  label: string,
  source: ExternalAgentSource,
): void {
  publish({
    active: true,
    lastActionId: actionId,
    lastLabel: label,
    lastSource: source,
    lastAt: Date.now(),
  });
}

export function needsAgentConfirmation(actionId: string): boolean {
  return DESTRUCTIVE_AGENT_ACTIONS.includes(actionId);
}

function settleConfirmation(allowed: boolean) {
  const resolve = resolvePending;
  resolvePending = null;
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (state.pendingConfirmation) {
    publish({ pendingConfirmation: null });
  }
  resolve?.(allowed);
}

/**
 * Asks the visitor to allow a destructive external command. Resolves false
 * when they decline, take back control, or do not answer in time.
 */
export function requestAgentConfirmation(
  request: AgentConfirmationRequest,
): Promise<boolean> {
  settleConfirmation(false);
  publish({ active: true, pendingConfirmation: request });
  return new Promise<boolean>((resolve) => {
    resolvePending = resolve;
    pendingTimer = setTimeout(
      () => settleConfirmation(false),
      CONFIRM_TIMEOUT_MS,
    );
  });
}

/** Called by the banner's Allow/Deny buttons. */
export function resolveAgentConfirmation(allowed: boolean): void {
  settleConfirmation(allowed);
}

/** Test seam: clear the activity state and settle anything pending. */
export function resetAgentActivityForTests(): void {
  settleConfirmation(false);
  state = {
    active: false,
    paused: false,
    lastActionId: null,
    lastLabel: null,
    lastSource: null,
    lastAt: null,
    pendingConfirmation: null,
  };
  for (const listener of listeners) listener();
}
