/**
 * Named experience configurations saved on this device (#1790).
 *
 * A saved configuration is an experience manifest with a name, so a viewer
 * can come back to a familiar starting state, duplicate one to try a
 * variation, compare two, and export one explicitly. Storage follows the
 * named preset sets in `preset-sets.ts`: one bounded list under one key,
 * read defensively, written through the shared browser-storage helpers.
 *
 * Only manifests are stored and exported. Personal comfort settings (the
 * brightness ceiling, reduce flashing, motion scale) stay in
 * `core/accessibility-preferences.ts` and are never copied into a saved or
 * shared configuration, and nothing here records what a viewer watched or
 * for how long.
 */
import { readStored, writeStored } from '../../core/state/browser-storage.ts';
import {
  type ExperienceManifest,
  MAX_MANIFEST_TITLE_LENGTH,
  parseExperienceManifest,
  serializeExperienceManifest,
} from '../../milkdrop/experience-manifest.ts';

export const EXPERIENCE_CONFIGS_STORAGE_KEY = 'stims:experience-configs:v1';
export const MAX_SAVED_CONFIGURATIONS = 50;

export interface SavedConfiguration {
  name: string;
  manifest: ExperienceManifest;
  savedAt: number;
}

function sanitizeName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Untitled configuration';
  return Array.from(trimmed).slice(0, MAX_MANIFEST_TITLE_LENGTH).join('');
}

/**
 * Saved configurations, newest first. Entries that no longer validate (an
 * edited store, a scene that was removed) are left out rather than loaded
 * half-broken.
 */
export function readSavedConfigurations(): SavedConfiguration[] {
  const raw = readStored(EXPERIENCE_CONFIGS_STORAGE_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const entries = (parsed as { configurations?: unknown })?.configurations;
  if (!Array.isArray(entries)) return [];
  const result: SavedConfiguration[] = [];
  for (const entry of entries.slice(0, MAX_SAVED_CONFIGURATIONS)) {
    if (!entry || typeof entry !== 'object') continue;
    const { name, manifest, savedAt } = entry as Record<string, unknown>;
    if (typeof name !== 'string') continue;
    const checked = parseExperienceManifest(manifest);
    if (!checked.ok) continue;
    result.push({
      name: sanitizeName(name),
      manifest: checked.manifest,
      savedAt: typeof savedAt === 'number' ? savedAt : 0,
    });
  }
  return result;
}

function writeSavedConfigurations(configurations: SavedConfiguration[]): void {
  const bounded = configurations
    .slice(0, MAX_SAVED_CONFIGURATIONS)
    .map((configuration) => ({
      name: configuration.name,
      manifest: JSON.parse(serializeExperienceManifest(configuration.manifest)),
      savedAt: configuration.savedAt,
    }));
  writeStored(
    EXPERIENCE_CONFIGS_STORAGE_KEY,
    JSON.stringify({ configurations: bounded }),
  );
}

/**
 * Save a configuration under its manifest id, replacing an earlier one with
 * the same id. Returns what was stored.
 */
export function saveConfiguration(
  name: string,
  manifest: ExperienceManifest,
  now: number = Date.now(),
): SavedConfiguration {
  const saved: SavedConfiguration = {
    name: sanitizeName(name),
    manifest,
    savedAt: now,
  };
  const others = readSavedConfigurations().filter(
    (existing) => existing.manifest.id !== manifest.id,
  );
  writeSavedConfigurations([saved, ...others]);
  return saved;
}

export function findSavedConfiguration(id: string): SavedConfiguration | null {
  return (
    readSavedConfigurations().find(
      (configuration) => configuration.manifest.id === id,
    ) ?? null
  );
}

export function deleteSavedConfiguration(id: string): void {
  writeSavedConfigurations(
    readSavedConfigurations().filter(
      (configuration) => configuration.manifest.id !== id,
    ),
  );
}

function nextCopyId(baseId: string, taken: Set<string>): string {
  const stem = baseId.replace(/-copy(?:-\d+)?$/u, '').slice(0, 52);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? `${stem}-copy` : `${stem}-copy-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem}-copy-${taken.size}`;
}

/** Save a copy under a new id, to try a variation without losing the original. */
export function duplicateConfiguration(
  id: string,
  now: number = Date.now(),
): SavedConfiguration | null {
  const all = readSavedConfigurations();
  const original = all.find(
    (configuration) => configuration.manifest.id === id,
  );
  if (!original) return null;
  const copyId = nextCopyId(
    id,
    new Set(all.map((configuration) => configuration.manifest.id)),
  );
  return saveConfiguration(
    `${original.name} (copy)`,
    { ...original.manifest, id: copyId },
    now,
  );
}
