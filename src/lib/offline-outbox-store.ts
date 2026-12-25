// IndexedDB store for the offline outbox (see offline-outbox.ts): transaction bodies
// saved while the network is down, flushed when the connection returns. Browser only —
// every method throws a plain Error when IndexedDB is missing (server render, tests);
// callers decide what to do with that (the flush callers catch and carry on).

export type OutboxStatus = "pending" | "rejected";

export interface OutboxEntry {
  /** UUID, sent as the Idempotency-Key header — a resend with the same key is safe. */
  id: string;
  url: string;
  body: unknown;
  /** Creation time (epoch ms); the flush order (FIFO) comes from it. */
  createdAt: number;
  status: OutboxStatus;
  lastError: string | null;
}

export interface OutboxStore {
  add(entry: OutboxEntry): Promise<void>;
  /** Every entry, oldest first (FIFO by createdAt). */
  list(): Promise<OutboxEntry[]>;
  delete(id: string): Promise<void>;
  update(id: string, patch: Partial<Pick<OutboxEntry, "status" | "lastError">>): Promise<void>;
}

const DB_NAME = "arca-outbox";
const DB_VERSION = 1;
const OBJECT_STORE = "outbox";

function requireIndexedDb(): IDBFactory {
  if (typeof indexedDB === "undefined") {
    throw new Error("IndexedDB is not available in this context.");
  }
  return indexedDB;
}

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = requireIndexedDb().open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(OBJECT_STORE)) {
        request.result.createObjectStore(OBJECT_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the outbox database."));
  });
}

/** Runs one request in its own transaction; the connection opens and closes per call,
 * so a backgrounded tab can never leave a stale handle behind. */
async function run<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openOutboxDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(OBJECT_STORE, mode);
      const req = request(tx.objectStore(OBJECT_STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("The outbox request failed."));
    });
  } finally {
    db.close();
  }
}

let defaultStore: OutboxStore | null = null;

/** The real (IndexedDB-backed) store. Created lazily so importing this module on the
 * server never touches IndexedDB. */
export function defaultOutboxStore(): OutboxStore {
  defaultStore ??= {
    async add(entry: OutboxEntry) {
      await run("readwrite", (store) => store.add(entry));
    },
    async list(): Promise<OutboxEntry[]> {
      const all = await run("readonly", (store) => store.getAll() as IDBRequest<OutboxEntry[]>);
      return all.sort((a, b) => a.createdAt - b.createdAt);
    },
    async delete(id: string) {
      await run("readwrite", (store) => store.delete(id));
    },
    async update(id: string, patch: Partial<Pick<OutboxEntry, "status" | "lastError">>) {
      const db = await openOutboxDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(OBJECT_STORE, "readwrite");
          const store = tx.objectStore(OBJECT_STORE);
          const get = store.get(id);
          get.onsuccess = () => {
            const entry = get.result as OutboxEntry | undefined;
            if (!entry) {
              resolve();
              return;
            }
            const put = store.put({ ...entry, ...patch });
            put.onsuccess = () => resolve();
            put.onerror = () => reject(put.error ?? new Error("The outbox update failed."));
          };
          get.onerror = () => reject(get.error ?? new Error("The outbox update failed."));
        });
      } finally {
        db.close();
      }
    },
  };
  return defaultStore;
}
