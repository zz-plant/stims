/**
 * Compiled-preset cache for the published canvas player.
 *
 * `loadPresetSource` compiles synchronously, so switching back to a preset the
 * player has already loaded used to pay the full parse, IR build and format
 * again. Each compiled preset holds its whole IR (about 200 KB of heap on
 * average), so the cache is bounded and keyed by the source text plus the
 * metadata that shapes the compiled preset's identity.
 */
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { MilkdropCompiledPreset } from './types.ts';

export const MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE = 48;

export type CanvasPlayerPresetMeta = {
  id: string;
  title: string;
  author: string;
};

export type CanvasPlayerPresetCompiler = (
  raw: string,
  meta: CanvasPlayerPresetMeta,
) => MilkdropCompiledPreset;

const compileBundledPreset: CanvasPlayerPresetCompiler = (raw, meta) =>
  compileMilkdropPresetSource(raw, {
    id: meta.id,
    title: meta.title,
    author: meta.author,
    origin: 'bundled',
  });

function cacheKey(raw: string, meta: CanvasPlayerPresetMeta): string {
  // JSON keeps arbitrary source text and metadata from colliding across
  // separator characters.
  return JSON.stringify([meta.id, meta.title, meta.author, raw]);
}

function hasCompileErrors(compiled: MilkdropCompiledPreset): boolean {
  return compiled.diagnostics.some((entry) => entry.severity === 'error');
}

export function createCanvasPlayerPresetCache({
  maxEntries = MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE,
  compilePreset = compileBundledPreset,
}: {
  maxEntries?: number;
  compilePreset?: CanvasPlayerPresetCompiler;
} = {}) {
  // Insertion order is recency order: a hit moves its key to the end, and
  // eviction takes from the front.
  const entries = new Map<string, MilkdropCompiledPreset>();
  const limit = Math.max(1, maxEntries);

  return {
    getOrCompile(raw: string, meta: CanvasPlayerPresetMeta) {
      const key = cacheKey(raw, meta);
      const cached = entries.get(key);
      if (cached) {
        entries.delete(key);
        entries.set(key, cached);
        return cached;
      }
      const compiled = compilePreset(raw, meta);
      // A failed compile is never stored: the next load compiles fresh and
      // sees the failure (or the repaired source) instead of a cached result.
      if (hasCompileErrors(compiled)) return compiled;
      entries.set(key, compiled);
      while (entries.size > limit) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      return compiled;
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}
