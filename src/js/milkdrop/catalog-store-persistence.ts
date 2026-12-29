/**
 * Storage behind the preset catalog: visitors' own presets, and one record per
 * preset of what they keep on it (heart, stars, saved edits, last opened),
 * plus the history. IndexedDB when it opens in time, memory until it does.
 *
 * A change names only its own fields (`MetaPatch`) and is applied to the
 * stored record in one transaction, because the page holds two of these over
 * the same database. What a preset means, and which ones ship with the site,
 * is `catalog-store.ts`.
 */
import { requestToPromise, transactionDone } from '../core/state/indexeddb.ts';
import type { MilkdropPresetSource } from './types';

export type StoredPresetRecord = MilkdropPresetSource;

export type StoredMetaRecord = {
  id: string;
  favorite?: boolean;
  rating?: number;
  lastOpenedAt?: number;
  draft?: string;
  stack?: string[];
};

const DB_VERSION = 2;
const DB_OPEN_TIMEOUT_MS = 300;

function migrateStoreToV2(
  db: IDBDatabase,
  transaction: IDBTransaction | null,
  storeName: string,
) {
  if (!db.objectStoreNames.contains(storeName)) {
    db.createObjectStore(storeName, { keyPath: 'id' });
    return;
  }
  if (!transaction) {
    return;
  }
  // Rebuild the store on the v2 keyPath, carrying every record that still
  // fits the schema — these stores hold user-authored presets, so a plain
  // deleteObjectStore would destroy them.
  const readBack = transaction.objectStore(storeName).getAll();
  readBack.onsuccess = () => {
    db.deleteObjectStore(storeName);
    const rebuilt = db.createObjectStore(storeName, { keyPath: 'id' });
    for (const record of readBack.result as Array<{ id?: unknown }>) {
      if (record && typeof record.id === 'string') {
        try {
          rebuilt.put(record);
        } catch {
          // Skip the record the new schema cannot hold; keep the rest.
        }
      }
    }
  };
}

function openDb(name: string) {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve<IDBDatabase | null>(null);
  }

  return new Promise<IDBDatabase | null>((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (event.oldVersion < 2) {
        migrateStoreToV2(db, request.transaction, 'presets');
        migrateStoreToV2(db, request.transaction, 'meta');
      }
      // Future: if (event.oldVersion < 3) { /* migrate v2 → v3 */ }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      const error = request.error;
      if (error?.name === 'QuotaExceededError') {
        console.warn(
          '[catalog-store] IndexedDB open failed: storage quota exceeded',
        );
      }
      reject(error);
    };
  });
}

export async function getAllRecords<T>(
  db: IDBDatabase | null,
  storeName: string,
) {
  if (!db) {
    return [] as T[];
  }
  const transaction = db.transaction(storeName, 'readonly');
  const store = transaction.objectStore(storeName);
  const records = await requestToPromise(store.getAll() as IDBRequest<T[]>);
  await transactionDone(transaction);
  return records;
}

export async function getRecord<T>(
  db: IDBDatabase | null,
  storeName: string,
  key: string,
) {
  if (!db) {
    return null as T | null;
  }
  const transaction = db.transaction(storeName, 'readonly');
  const store = transaction.objectStore(storeName);
  const record = await requestToPromise(
    store.get(key) as IDBRequest<T | undefined>,
  );
  await transactionDone(transaction);
  return record ?? null;
}

/**
 * Read a record, change it and put it back in one transaction. As a separate
 * read and write, two changes to the same record (a heart pressed while the
 * preset's draft is saving, from either of the page's two stores or another
 * tab) each wrote back the record they had read, and the later one undid the
 * earlier. `change` returns null to leave the record alone.
 */
async function updateRecord<T extends { id: string }>(
  db: IDBDatabase,
  storeName: string,
  id: string,
  change: (record: T | null) => T | null,
) {
  const transaction = db.transaction(storeName, 'readwrite');
  const store = transaction.objectStore(storeName);
  const request = store.get(id) as IDBRequest<T | undefined>;
  request.onsuccess = () => {
    const next = change(request.result ?? null);
    if (next) store.put(next);
  };
  await transactionDone(transaction);
}

export async function putRecord<T extends { id: string }>(
  db: IDBDatabase | null,
  storeName: string,
  record: T,
) {
  if (!db) {
    return;
  }
  const transaction = db.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).put(record);
  await transactionDone(transaction);
}

export async function deleteRecord(
  db: IDBDatabase | null,
  storeName: string,
  key: string,
) {
  if (!db) {
    return;
  }
  const transaction = db.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).delete(key);
  await transactionDone(transaction);
}

const MAX_HISTORY = 32;

/**
 * What to change in a preset's metadata, rather than the whole record. A key
 * present with `undefined` removes that field. The history record takes the
 * presets opened (newest first) and those deleted. Applying a patch twice
 * gives what applying it once does, so a write can be retried.
 */
export type MetaPatch = Partial<
  Pick<StoredMetaRecord, 'favorite' | 'rating' | 'lastOpenedAt' | 'draft'>
> & { opened?: string[]; deleted?: string[] };

function mergePatches(
  earlier: MetaPatch | undefined,
  later: MetaPatch,
): MetaPatch {
  const merged = { ...earlier, ...later };
  if (earlier?.opened) {
    merged.opened = [
      ...new Set([...(later.opened ?? []), ...earlier.opened]),
    ].slice(0, MAX_HISTORY);
  }
  if (earlier?.deleted || later.deleted) {
    const reopened = later.opened ?? [];
    merged.deleted = [
      ...new Set([...(earlier?.deleted ?? []), ...(later.deleted ?? [])]),
    ].filter((id) => !reopened.includes(id));
    merged.opened = merged.opened?.filter((id) => !later.deleted?.includes(id));
  }
  return merged;
}

function applyPatch(
  id: string,
  stored: StoredMetaRecord | null,
  { opened, deleted, ...fields }: MetaPatch,
): StoredMetaRecord | null {
  if (!stored && !opened && Object.values(fields).every((v) => v === undefined))
    return null;
  const next: StoredMetaRecord = { ...stored, id, ...fields };
  if ('draft' in fields && fields.draft === undefined) delete next.draft;
  if (opened || deleted) {
    const moved = new Set([...(opened ?? []), ...(deleted ?? [])]);
    next.stack = [
      ...(opened ?? []),
      ...(stored?.stack ?? []).filter((entry) => !moved.has(entry)),
    ].slice(0, MAX_HISTORY);
  }
  return next;
}

export function createCatalogPersistence({ dbName }: { dbName: string }) {
  // Holds records that could not be persisted (DB still opening, open failed,
  // or a write failed). Entries here are always newer than their DB
  // counterparts, so reads must prefer them.
  const memoryPresets = new Map<string, StoredPresetRecord>();
  // Metadata changes not stored yet. Patches rather than whole records: until
  // the database opens the stored record is unknown, and a whole record built
  // without it replaced the visitor's saved edits, heart and history when it
  // was written.
  const pendingMeta = new Map<string, MetaPatch>();
  let openPromise: Promise<IDBDatabase | null> | null = null;
  let adoptedDb: IDBDatabase | null = null;

  const warnWriteFailure = (what: string, error: unknown) => {
    const name = error instanceof DOMException ? error.name : String(error);
    const detail =
      name === 'QuotaExceededError'
        ? 'storage is full — delete unused custom presets to free space'
        : name;
    console.warn(
      `[catalog-store] Could not persist ${what}; keeping it in memory for this session (${detail})`,
    );
  };

  const withPendingMeta = (id: string, stored: StoredMetaRecord | null) => {
    const patch = pendingMeta.get(id);
    return patch ? applyPatch(id, stored, patch) : stored;
  };

  const storePendingMeta = async (db: IDBDatabase, id: string) => {
    let written: MetaPatch | undefined;
    await updateRecord<StoredMetaRecord>(db, 'meta', id, (stored) => {
      written = pendingMeta.get(id);
      return written ? applyPatch(id, stored, written) : null;
    });
    // A change made during the write is merged into a new patch, and its own
    // write stores it.
    if (pendingMeta.get(id) === written) pendingMeta.delete(id);
  };

  const flushMemory = async (db: IDBDatabase) => {
    for (const [id, record] of [...memoryPresets]) {
      try {
        await putRecord(db, 'presets', record);
        // A newer copy may have been saved while this one was being written.
        if (memoryPresets.get(id) === record) memoryPresets.delete(id);
      } catch (error) {
        warnWriteFailure('preset', error);
        return;
      }
    }
    for (const id of [...pendingMeta.keys()]) {
      try {
        await storePendingMeta(db, id);
      } catch (error) {
        warnWriteFailure('preset metadata', error);
        return;
      }
    }
  };

  const startOpen = () => {
    if (!openPromise) {
      openPromise = openDb(dbName)
        .then(async (db) => {
          adoptedDb = db;
          if (db && (memoryPresets.size > 0 || pendingMeta.size > 0)) {
            await flushMemory(db);
          }
          return db;
        })
        .catch((error: unknown) => {
          console.warn(
            '[catalog-store] IndexedDB unavailable; changes will not persist beyond this session:',
            error instanceof DOMException ? error.name : error,
          );
          return null;
        });
    }
    return openPromise;
  };

  // Callers get the DB if it opens within the timeout and null otherwise, but
  // the open attempt itself is never abandoned: once it lands, later calls
  // adopt it and any writes stranded in memory are flushed into it.
  const getDb = () => {
    const pending = startOpen();
    if (adoptedDb) {
      return Promise.resolve<IDBDatabase | null>(adoptedDb);
    }
    return Promise.race([
      pending,
      new Promise<null>((resolve) => {
        globalThis.setTimeout(() => resolve(null), DB_OPEN_TIMEOUT_MS);
      }),
    ]);
  };

  return {
    async listPresets() {
      const db = await getDb();
      let stored: StoredPresetRecord[] = [];
      try {
        stored = await getAllRecords<StoredPresetRecord>(db, 'presets');
      } catch (error) {
        warnWriteFailure('preset list read', error);
      }
      if (memoryPresets.size === 0) {
        return stored;
      }
      const merged = new Map<string, StoredPresetRecord>();
      for (const record of stored) {
        merged.set(record.id, record);
      }
      for (const [id, record] of memoryPresets) {
        merged.set(id, record);
      }
      return [...merged.values()];
    },

    async getPreset(id: string) {
      const fromMemory = memoryPresets.get(id);
      if (fromMemory) {
        return fromMemory;
      }
      const db = await getDb();
      try {
        return await getRecord<StoredPresetRecord>(db, 'presets', id);
      } catch {
        return null;
      }
    },

    async savePreset(record: StoredPresetRecord) {
      const db = await getDb();
      if (db) {
        try {
          await putRecord(db, 'presets', record);
          memoryPresets.delete(record.id);
          return;
        } catch (error) {
          warnWriteFailure('preset', error);
        }
      }
      memoryPresets.set(record.id, record);
    },

    async deletePreset(id: string) {
      memoryPresets.delete(id);
      pendingMeta.delete(id);
      const db = await getDb();
      if (!db) {
        return;
      }
      try {
        await deleteRecord(db, 'presets', id);
        await deleteRecord(db, 'meta', id);
      } catch (error) {
        warnWriteFailure('preset deletion', error);
      }
    },

    async listMeta() {
      const db = await getDb();
      let stored: StoredMetaRecord[] = [];
      try {
        stored = await getAllRecords<StoredMetaRecord>(db, 'meta');
      } catch (error) {
        warnWriteFailure('preset metadata read', error);
      }
      if (pendingMeta.size === 0) {
        return stored;
      }
      const merged = new Map<string, StoredMetaRecord>();
      for (const record of stored) {
        merged.set(record.id, record);
      }
      for (const id of pendingMeta.keys()) {
        const record = withPendingMeta(id, merged.get(id) ?? null);
        if (record) merged.set(id, record);
      }
      return [...merged.values()];
    },

    async readMeta(id: string) {
      const db = await getDb();
      let stored: StoredMetaRecord | null = null;
      try {
        stored = await getRecord<StoredMetaRecord>(db, 'meta', id);
      } catch {
        // Unreadable: answer from what this session changed.
      }
      return withPendingMeta(id, stored);
    },

    async updateMeta(id: string, patch: MetaPatch) {
      pendingMeta.set(id, mergePatches(pendingMeta.get(id), patch));
      const db = await getDb();
      if (!db) return;
      try {
        await storePendingMeta(db, id);
      } catch (error) {
        warnWriteFailure('preset metadata', error);
      }
    },
  };
}
