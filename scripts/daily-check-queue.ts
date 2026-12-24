/**
 * The presets that agents asked the daily Mac check to test first, kept in
 * scripts/daily-check-queue.json.
 *
 * An agent in the cloud has no graphics card. Queueing a preset in the pull
 * request that changes how it draws means the first check after the owner
 * approves that version looks at it, with nothing new for the job to download
 * and no way for an unapproved change to reach the Mac.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface QueuedPreset {
  id: string;
  /** What to look for, in a few words; shown by `daily-check status`. */
  why: string;
}

/** About a third of a day's five minutes, so the catalog still gets a turn. */
export const MAX_QUEUED = 10;

export const queueFile = (root: string) =>
  join(root, 'scripts', 'daily-check-queue.json');

/** What is queued, or nothing when the file is missing or unreadable. */
export function readQueue(root: string): QueuedPreset[] {
  const file = queueFile(root);
  if (!existsSync(file)) return [];
  try {
    const entries: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(entries)) return [];
    return entries
      .filter(
        (entry): entry is QueuedPreset =>
          typeof entry?.id === 'string' && typeof entry?.why === 'string',
      )
      .slice(0, MAX_QUEUED);
  } catch {
    return [];
  }
}

/** The queue with `ids` added, or an error naming what is wrong with them. */
export function addToQueue(
  queue: readonly QueuedPreset[],
  ids: readonly string[],
  why: string,
  catalog: ReadonlySet<string>,
): QueuedPreset[] {
  const unknown = ids.filter((id) => !catalog.has(id));
  if (unknown.length > 0) {
    throw new Error(`Not presets: ${unknown.join(', ')}`);
  }
  if (!why.trim()) {
    throw new Error('Say what to look for: --why="blank after the blur fix"');
  }
  const next = [
    ...queue.filter((entry) => !ids.includes(entry.id)),
    ...[...new Set(ids)].map((id) => ({ id, why: why.trim() })),
  ];
  if (next.length > MAX_QUEUED) {
    throw new Error(
      `The queue holds ${MAX_QUEUED} presets. Remove ones already tested from scripts/daily-check-queue.json.`,
    );
  }
  return next;
}

export function writeQueue(root: string, queue: readonly QueuedPreset[]) {
  writeFileSync(queueFile(root), `${JSON.stringify(queue, null, 2)}\n`);
}
