// Keeps the whole workflow (uploaded files, generated workbooks, typed
// values) in IndexedDB so a reload, a back-button press or the Mac waking from
// sleep picks up exactly where the user left off. IndexedDB rather than
// localStorage because the snapshot holds File objects, which it stores as-is.

const DB_NAME = "dealerops";
const STORE_NAME = "session";
const SESSION_KEY = "current";

export const canPersistSession = typeof indexedDB !== "undefined";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const request = run(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result as T);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** The saved snapshot, or null when there is none or storage is unavailable. */
export async function loadSession<T>(): Promise<T | null> {
  if (!canPersistSession) {
    return null;
  }
  try {
    const value = await withStore<T | undefined>("readonly", (store) =>
      store.get(SESSION_KEY),
    );
    return value ?? null;
  } catch {
    return null;
  }
}

export async function saveSession<T>(snapshot: T): Promise<void> {
  if (!canPersistSession) {
    return;
  }
  try {
    await withStore("readwrite", (store) => store.put(snapshot, SESSION_KEY));
  } catch {
    /* storage full or blocked — the app keeps working, just without resume */
  }
}

export async function clearSession(): Promise<void> {
  if (!canPersistSession) {
    return;
  }
  try {
    await withStore("readwrite", (store) => store.delete(SESSION_KEY));
  } catch {
    /* nothing to clear */
  }
}
