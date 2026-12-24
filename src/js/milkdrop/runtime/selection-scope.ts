/**
 * What autoplay's random pick is kept inside, beyond the safety exclusions.
 *
 * The safety exclusions (`excludeFromRandom` in runtime.ts: Reduce
 * flashing, device tier, stream mode) say what autoplay must never pick.
 * A scope is softer: it says where autoplay should look first. Two things
 * set one:
 *
 * - A collection route or `?collection=` link. Browse and the Next button
 *   already keep to the collection; autoplay used to wander out of it
 *   because `setActiveCollectionTag` did nothing (#1625).
 * - A paced-breathing session (#1625), which keeps to the calm set below and
 *   takes precedence over a collection while it runs.
 *
 * When nothing in the catalog is in scope, the navigation controller falls
 * back to the unscoped pool, so a scope can never stop autoplay outright.
 */

import { isSafeForStream } from '../../core/sensory-profile.ts';
import type { MilkdropCatalogEntry } from '../catalog-types.ts';

/**
 * The collection paced breathing draws from. Slow Patterns is hand-picked
 * for coherent, slow motion (`scripts/curate-catalog-collections.ts`).
 */
export const BREATHING_CALM_COLLECTION_TAG = 'collection:slow-patterns';

/**
 * Whether a preset belongs in a breathing session's calm set: a Slow
 * Patterns member whose flash audit measured 'none' or 'low'. An unmeasured
 * preset does not qualify, whatever its tags say, the same rule a stream
 * overlay keeps (`isSafeForStream`).
 */
export function isInBreathingCalmSet(
  entry: Pick<MilkdropCatalogEntry, 'tags' | 'sensoryProfile'>,
): boolean {
  return (
    entry.tags.includes(BREATHING_CALM_COLLECTION_TAG) &&
    isSafeForStream(entry.sensoryProfile)
  );
}

export interface SelectionScope {
  /** The route's collection tag, or null for the whole catalog. */
  collectionTag: string | null;
  /** True while a paced-breathing session runs. */
  breathing: boolean;
}

/**
 * Whether autoplay may pick this preset under the given scope. A breathing
 * session replaces the collection rather than intersecting with it: the
 * calm set is three presets today, and most collections share none of them.
 */
export function isInSelectionScope(
  entry: Pick<MilkdropCatalogEntry, 'tags' | 'sensoryProfile'>,
  scope: SelectionScope,
): boolean {
  if (scope.breathing) return isInBreathingCalmSet(entry);
  if (scope.collectionTag) return entry.tags.includes(scope.collectionTag);
  return true;
}
