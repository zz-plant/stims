/**
 * Local, bounded storage for voluntary preference studies (#1793).
 *
 * Research data stays on the device. Each study is one entry under its own
 * key, capped in size and in number, and a study's entry can be deleted in
 * one call. Nothing here imports or writes to telemetry, the agent-mode
 * handles or any other store, so research data has no path off the device
 * except an export the participant saves.
 *
 * Failure discipline (as in `core/services/learning-loop-store.ts`): a full
 * or unavailable backend never stops a session. The write lands in memory for
 * this page and reports `persisted: false`, so the runner can say the data
 * isn't saved to this device.
 */
import { getBrowserStorage } from '../core/state/browser-storage.ts';

/** The prefix every research key starts with, and nothing else uses. */
export const RESEARCH_KEY_PREFIX = 'stims:research:';
/** The largest single study entry, in UTF-16 code units of its JSON. */
export const RESEARCH_STUDY_BYTE_LIMIT = 1024 * 1024;
/** The most studies kept on one device at once. */
export const RESEARCH_STUDY_LIMIT = 8;

/** The slice of `Storage` this module uses, so tests can pass their own. */
export interface ResearchBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Every key the backend holds. */
  keys(): string[];
}

export type ResearchWriteResult =
  | { persisted: true }
  | {
      persisted: false;
      reason: 'too-large' | 'too-many-studies' | 'quota' | 'unavailable';
    };

export interface ResearchStore {
  /** Saves a study's whole entry, replacing what was there. */
  save(studyId: string, data: unknown): ResearchWriteResult;
  /** A study's entry, or null if there is none. */
  load(studyId: string): unknown;
  /** Removes a study's entry from the device and from memory. */
  deleteStudy(studyId: string): void;
  /** Removes every research entry. */
  deleteAll(): void;
  /** The studies that have an entry. */
  studies(): string[];
}

const STUDY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

function keyFor(studyId: string): string {
  if (!STUDY_ID.test(studyId)) {
    throw new Error('A study id is lowercase letters, digits and dashes.');
  }
  return `${RESEARCH_KEY_PREFIX}${studyId}`;
}

/** Wraps `localStorage`, or returns null where there is none or it throws. */
export function browserResearchBackend(): ResearchBackend | null {
  const storage = getBrowserStorage();
  if (!storage) return null;
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
    keys: () => {
      const out: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key !== null) out.push(key);
      }
      return out;
    },
  };
}

function isQuotaError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'QuotaExceededError' ||
      error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
  );
}

/**
 * A research store over `backend`, or over memory alone when it is null.
 * Entries that couldn't be written stay in memory until deleted or the page
 * closes, so a running session keeps its data either way.
 */
export function createResearchStore(
  backend: ResearchBackend | null = browserResearchBackend(),
): ResearchStore {
  const memory = new Map<string, string>();

  const backendKeys = (): string[] => {
    if (!backend) return [];
    try {
      return backend
        .keys()
        .filter((key) => key.startsWith(RESEARCH_KEY_PREFIX));
    } catch {
      return [];
    }
  };

  const studies = (): string[] => {
    const keys = new Set([...backendKeys(), ...memory.keys()]);
    return [...keys].map((key) => key.slice(RESEARCH_KEY_PREFIX.length)).sort();
  };

  return {
    save(studyId, data) {
      const key = keyFor(studyId);
      const json = JSON.stringify(data);
      if (json.length > RESEARCH_STUDY_BYTE_LIMIT) {
        return { persisted: false, reason: 'too-large' };
      }
      memory.set(key, json);
      // Only entries on the device count: one held in memory after a refused
      // write must not crowd out the next study.
      const others = backendKeys().filter((k) => k !== key);
      if (others.length >= RESEARCH_STUDY_LIMIT) {
        return { persisted: false, reason: 'too-many-studies' };
      }
      if (!backend) return { persisted: false, reason: 'unavailable' };
      try {
        backend.setItem(key, json);
      } catch (error) {
        return {
          persisted: false,
          reason: isQuotaError(error) ? 'quota' : 'unavailable',
        };
      }
      memory.delete(key);
      return { persisted: true };
    },
    load(studyId) {
      const key = keyFor(studyId);
      let json = memory.get(key) ?? null;
      if (json === null && backend) {
        try {
          json = backend.getItem(key);
        } catch {
          json = null;
        }
      }
      if (json === null) return null;
      try {
        return JSON.parse(json) as unknown;
      } catch {
        return null;
      }
    },
    deleteStudy(studyId) {
      const key = keyFor(studyId);
      memory.delete(key);
      try {
        backend?.removeItem(key);
      } catch {
        // An unavailable backend holds nothing this page could have written.
      }
    },
    deleteAll() {
      memory.clear();
      for (const key of backendKeys()) {
        try {
          backend?.removeItem(key);
        } catch {
          // As above.
        }
      }
    },
    studies,
  };
}
