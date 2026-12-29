/**
 * The part of IndexedDB the catalog store uses: `open`, and `get`, `getAll`,
 * `put` and `delete` in transactions. Every answer arrives in a later task,
 * writes to one store wait for each other, and an aborted transaction writes
 * nothing, as in a browser. The data outlives a connection, so a new store
 * over the same factory is a reload.
 */
type Row = { id: string };
type Task = () => void;

const later = (task: Task, ms = 1) => setTimeout(task, ms);

class FakeTransaction {
  oncomplete: Task | null = null;
  onerror: Task | null = null;
  onabort: Task | null = null;
  error: unknown = null;
  private readonly requests: Task[] = [];
  private readonly draft: Map<string, Row>;

  constructor(
    private readonly rows: Map<string, Row>,
    private readonly finished: Task,
  ) {
    this.draft = new Map(rows);
  }

  start(refresh: boolean) {
    if (refresh) {
      this.draft.clear();
      for (const [id, row] of this.rows) this.draft.set(id, row);
    }
    later(() => this.step());
  }

  private step() {
    const request = this.requests.shift();
    if (request) {
      request();
      later(() => this.step());
      return;
    }
    this.rows.clear();
    for (const [id, row] of this.draft) this.rows.set(id, row);
    this.oncomplete?.();
    this.finished();
  }

  objectStore() {
    const request = <T>(run: () => T) => {
      const pending = {
        result: undefined as T | undefined,
        onsuccess: null as Task | null,
        onerror: null as Task | null,
      };
      this.requests.push(() => {
        pending.result = run();
        pending.onsuccess?.();
      });
      return pending;
    };
    return {
      get: (id: string) =>
        request(() => structuredClone(this.draft.get(id) ?? undefined)),
      getAll: () => request(() => structuredClone([...this.draft.values()])),
      put: (row: Row) => {
        const copy = structuredClone(row);
        return request(() => void this.draft.set(copy.id, copy));
      },
      delete: (id: string) => request(() => void this.draft.delete(id)),
    };
  }
}

export function createFakeIndexedDb({ openMs }: { openMs: () => number }) {
  const stores = new Map<string, Map<string, Row>>();
  const queues = new Map<string, FakeTransaction[]>();
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => void stores.set(name, new Map()),
    transaction(name: string, mode: 'readonly' | 'readwrite') {
      const rows = stores.get(name);
      if (!rows) throw new Error(`No object store ${name}`);
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      const transaction = new FakeTransaction(
        // A read keeps its snapshot; only a write is stored.
        mode === 'readwrite' ? rows : new Map(rows),
        () => {
          queue.shift();
          queue[0]?.start(true);
        },
      );
      if (mode === 'readonly' && queue.length === 0) {
        transaction.start(false);
        return transaction;
      }
      queue.push(transaction);
      if (queue.length === 1) transaction.start(false);
      return transaction;
    },
  };
  return {
    open() {
      const request = {
        result: db,
        onupgradeneeded: null as
          | ((event: { oldVersion: number }) => void)
          | null,
        onsuccess: null as Task | null,
        onerror: null as Task | null,
        transaction: null,
      };
      later(() => {
        if (stores.size === 0) request.onupgradeneeded?.({ oldVersion: 0 });
        request.onsuccess?.();
      }, openMs());
      return request;
    },
  };
}
