/**
 * Recursive file walking shared by repository scripts.
 */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export type WalkFilesOptions = {
  /** Only return files ending in one of these extensions (e.g. `.css`). */
  extensions?: readonly string[];
  /** Directory names to skip entirely. */
  skipDirs?: ReadonlySet<string>;
  /** Extra per-entry skip predicate (applies to files and directories). */
  skipEntries?: (entry: string) => boolean;
  /** Skip dot-files and dot-directories. */
  skipHidden?: boolean;
  /** Treat unreadable directories/entries as empty instead of throwing. */
  ignoreErrors?: boolean;
};

export function walkFiles(
  dir: string,
  options: WalkFilesOptions = {},
  out: string[] = [],
): string[] {
  const {
    extensions,
    skipDirs,
    skipEntries,
    skipHidden = false,
    ignoreErrors = false,
  } = options;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    if (ignoreErrors) return out;
    throw error;
  }
  for (const entry of entries) {
    if (skipHidden && entry.startsWith('.')) continue;
    if (skipDirs?.has(entry) || skipEntries?.(entry)) continue;
    const full = path.join(dir, entry);
    let isDirectory: boolean;
    try {
      isDirectory = statSync(full).isDirectory();
    } catch (error) {
      if (ignoreErrors) continue;
      throw error;
    }
    if (isDirectory) {
      walkFiles(full, options, out);
    } else if (!extensions || extensions.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}
