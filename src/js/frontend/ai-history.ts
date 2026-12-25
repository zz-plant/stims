/**
 * The session's AI run history: every generation, refinement and explanation
 * the panels ran, newest first, bounded and persisted so a reload does not
 * wipe the trail.
 *
 * An entry keeps the preset source it produced (`source`) and, for an edit
 * applied over a previous preset, the source it replaced (`base`). That is
 * what makes "Restore this run" and "Revert this edit" possible without the
 * panels keeping their own copies.
 */
import { useSyncExternalStore } from 'react';
import { readStored, writeStored } from '../core/state/browser-storage.ts';

export type AiRunKind =
  | 'generate'
  | 'refine'
  | 'describe'
  | 'restyle'
  | 'explain'
  | 'review';

export type AiRunStatus = 'done' | 'failed' | 'cancelled';

export type AiHistoryEntry = {
  id: string;
  kind: AiRunKind;
  /** What the person asked for. */
  prompt: string;
  /** Where the work ran, in words ("Hosted model", "This browser"). */
  provider: string;
  /** One line describing what came back. */
  summary: string;
  status: AiRunStatus;
  at: number;
  /** The preset source this run produced, when it produced one. */
  source?: string;
  /** The source an applied edit replaced, so it can be reverted. */
  base?: string;
  /** True once the produced source was applied to the stage/editor. */
  applied?: boolean;
};

const STORAGE_KEY = 'stims:ai-history';
const MAX_ENTRIES = 20;

function isEntry(value: unknown): value is AiHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AiHistoryEntry>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.kind === 'string' &&
    typeof candidate.prompt === 'string' &&
    typeof candidate.provider === 'string' &&
    typeof candidate.summary === 'string' &&
    typeof candidate.at === 'number' &&
    (candidate.status === 'done' ||
      candidate.status === 'failed' ||
      candidate.status === 'cancelled')
  );
}

function loadHistory(): AiHistoryEntry[] {
  const raw = readStored(STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

let entries: readonly AiHistoryEntry[] = loadHistory();
const listeners = new Set<() => void>();

function publish(next: readonly AiHistoryEntry[]) {
  entries = next;
  writeStored(STORAGE_KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

export function getAiHistory(): readonly AiHistoryEntry[] {
  return entries;
}

export function subscribeAiHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAiHistory(): readonly AiHistoryEntry[] {
  return useSyncExternalStore(subscribeAiHistory, getAiHistory, getAiHistory);
}

/** Adds a run to the top of the history. Returns the stored entry. */
export function recordAiRun(
  input: Omit<AiHistoryEntry, 'id' | 'at'> & {
    id?: string;
    at?: number;
  },
): AiHistoryEntry {
  const entry: AiHistoryEntry = {
    ...input,
    id:
      input.id ?? `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: input.at ?? Date.now(),
  };
  publish([entry, ...entries].slice(0, MAX_ENTRIES));
  return entry;
}

/** Marks a recorded run as applied, so its edit can be reverted. */
export function markAiRunApplied(id: string): void {
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.id !== id || entry.applied) return entry;
    changed = true;
    return { ...entry, applied: true };
  });
  if (changed) publish(next);
}

export function clearAiHistory(): void {
  publish([]);
}

/** Test seam: drop in-memory history and any stored copy. */
export function resetAiHistoryForTests(): void {
  entries = [];
  writeStored(STORAGE_KEY, '[]');
  for (const listener of listeners) listener();
}
