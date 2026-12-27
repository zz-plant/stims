import {
  readSessionStored,
  removeSessionStored,
  writeSessionStored,
} from '../core/state/browser-storage.ts';

const REQUESTED_COLLECTION_KEY = 'stims:milkdrop:requested-collection';

function normalizeCollectionTag(collectionTag: string | null | undefined) {
  const normalized = collectionTag?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.startsWith('collection:')) {
    return normalized;
  }
  return `collection:${normalized}`;
}

export function requestMilkdropCollectionSelection(collectionTag: string) {
  const normalizedCollectionTag = normalizeCollectionTag(collectionTag);
  if (!normalizedCollectionTag) {
    return;
  }

  writeSessionStored(REQUESTED_COLLECTION_KEY, normalizedCollectionTag);
}

export function consumeRequestedMilkdropCollectionSelection() {
  const collectionTag = normalizeCollectionTag(
    readSessionStored(REQUESTED_COLLECTION_KEY),
  );
  if (!collectionTag) return null;
  removeSessionStored(REQUESTED_COLLECTION_KEY);
  return collectionTag;
}
