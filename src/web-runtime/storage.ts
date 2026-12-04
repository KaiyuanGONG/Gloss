export const stores = ["settings", "secrets", "glossary", "session", "documents", "meetings", "screens"] as const;
export type StoreName = (typeof stores)[number];

export interface WebStorage {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  all<T>(store: StoreName): Promise<T[]>;
  keys(store: StoreName): Promise<string[]>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  update<T>(names: StoreName[], work: (tx: WebStorage) => Promise<T>): Promise<T>;
}

function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function createIndexedStorage(factory = globalThis.indexedDB): WebStorage {
  let connection: Promise<IDBDatabase> | undefined;
  const open = () => {
    if (connection) return connection;
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) throw new Error("浏览器无法访问 IndexedDB。 / IndexedDB is unavailable in this browser.");
      const req = factory.open("gloss-web-v1", 1);
      req.onupgradeneeded = () => {
        for (const name of stores) req.result.createObjectStore(name);
      };
      req.onsuccess = () => {
        const db = req.result;
        const reset = () => { db.close(); connection = undefined; };
        db.onversionchange = reset;
        db.onclose = reset;
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    }).catch((error: unknown) => {
      connection = undefined;
      throw error;
    });
    return connection;
  };

  async function run<T>(
    names: StoreName[],
    mode: IDBTransactionMode,
    work: (tx: WebStorage) => Promise<T>,
  ): Promise<T> {
    const tx = (await open()).transaction(names, mode);
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new DOMException("IndexedDB transaction aborted", "AbortError"));
    });
    void completed.catch(() => {});
    const scoped: WebStorage = {
      get: (name, key) => requestResult(tx.objectStore(name).get(key)),
      all: (name) => requestResult(tx.objectStore(name).getAll()),
      keys: async (name) => (await requestResult(tx.objectStore(name).getAllKeys())).map(String),
      put: async (name, key, value) => { await requestResult(tx.objectStore(name).put(value, key)); },
      delete: async (name, key) => { await requestResult(tx.objectStore(name).delete(key)); },
      update: async () => { throw new Error("IndexedDB transactions cannot be nested."); },
    };
    try {
      const result = await work(scoped);
      await completed;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* The transaction may have already aborted. */ }
      await completed.catch(() => {});
      throw error;
    }
  }

  return {
    get: (name, key) => run([name], "readonly", (tx) => tx.get(name, key)),
    all: (name) => run([name], "readonly", (tx) => tx.all(name)),
    keys: (name) => run([name], "readonly", (tx) => tx.keys(name)),
    put: (name, key, value) => run([name], "readwrite", (tx) => tx.put(name, key, value)),
    delete: (name, key) => run([name], "readwrite", (tx) => tx.delete(name, key)),
    update: (names, work) => run(names, "readwrite", work),
  };
}

/** Structured-clone storage used by Node tests. The browser always uses IndexedDB. */
export function createMemoryStorage(): WebStorage {
  const data = new Map(stores.map((name) => [name, new Map<string, unknown>()]));
  let pending: Promise<unknown> = Promise.resolve();
  function update<T>(names: StoreName[], work: (tx: WebStorage) => Promise<T>): Promise<T> {
    const result = pending.then(async () => {
      const copies = new Map(names.map((name) => [name, new Map(data.get(name))]));
      function store(name: StoreName) {
        const rows = copies.get(name);
        if (!rows) throw new Error(`Store ${name} is outside this transaction.`);
        return rows;
      }
      const tx: WebStorage = {
        get: async <V>(name: StoreName, key: string) => structuredClone(store(name).get(key)) as V | undefined,
        all: async <V>(name: StoreName) => [...store(name).values()].map((value) => structuredClone(value) as V),
        keys: async (name) => [...store(name).keys()].sort(),
        put: async (name, key, value) => { store(name).set(key, structuredClone(value)); },
        delete: async (name, key) => { store(name).delete(key); },
        update: async () => { throw new Error("IndexedDB transactions cannot be nested."); },
      };
      const value = await work(tx);
      for (const [name, rows] of copies) data.set(name, rows);
      return value;
    });
    pending = result.catch(() => {});
    return result;
  }
  return {
    get: (name, key) => update([name], (tx) => tx.get(name, key)),
    all: (name) => update([name], (tx) => tx.all(name)),
    keys: (name) => update([name], (tx) => tx.keys(name)),
    put: (name, key, value) => update([name], (tx) => tx.put(name, key, value)),
    delete: (name, key) => update([name], (tx) => tx.delete(name, key)),
    update,
  };
}
