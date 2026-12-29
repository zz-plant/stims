/**
 * The catalog files the app merges into one list of presets.
 *
 * Browse shows catalog.json plus the catalogs in `libraries/`, about a third
 * of the presets. An id in more than one file belongs to the first, as in
 * `mergeUniqueCatalogEntries` (src/js/milkdrop/catalog-bundled-pipeline.ts),
 * so a library's copy of a catalog.json preset is never shown. The flash
 * audit, its merge step and the ratings feed read the list here: when they
 * read catalog.json alone, 892 presets in Browse had no flash rating.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PRESETS_DIR = join(import.meta.dir, '..', 'public', 'milkdrop-presets');

/** catalog.json first, then each library's catalog in name order. */
export function presetCatalogPaths(presetsDir = PRESETS_DIR): string[] {
  const librariesDir = join(presetsDir, 'libraries');
  const libraries = existsSync(librariesDir)
    ? readdirSync(librariesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(librariesDir, entry.name, 'catalog.json'))
        .filter((path) => existsSync(path))
        .sort()
    : [];
  return [join(presetsDir, 'catalog.json'), ...libraries];
}

/** The presets of several catalogs, keeping the first entry for each id. */
export function uniquePresets<T extends { id: string }>(
  catalogs: readonly (readonly T[])[],
): T[] {
  const byId = new Map<string, T>();
  for (const presets of catalogs) {
    for (const entry of presets) {
      if (!byId.has(entry.id)) byId.set(entry.id, entry);
    }
  }
  return [...byId.values()];
}

/** Every preset Browse lists, as its catalog file has it. */
export function readBrowsablePresets<T extends { id: string }>(
  presetsDir = PRESETS_DIR,
): T[] {
  return uniquePresets(
    presetCatalogPaths(presetsDir).map(
      (path) =>
        (JSON.parse(readFileSync(path, 'utf8')) as { presets?: T[] }).presets ??
        [],
    ),
  );
}
