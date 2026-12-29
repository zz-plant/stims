/**
 * The Workers edge cache, when the runtime exposes one.
 *
 * Shared by the Open Graph card route and the preview image route so both
 * check the same global and degrade identically outside Workers.
 */
export function edgeCache(): Cache | null {
  const store = (globalThis as { caches?: { default?: Cache } & CacheStorage })
    .caches;
  return store?.default ?? null;
}
