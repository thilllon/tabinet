import type { CaptureRecord } from '@/types';

/**
 * Full-page screenshots on this device only: the extension's own IndexedDB (shared by the worker,
 * which writes, and the preview tab, which takes the capture out as it opens). A capture is kept
 * here only between the worker storing it and its preview reading it, normally well under a
 * second; from then on it exists in that tab's memory alone. Nothing here is synced or sent.
 */
const DB_NAME = 'ubermensch-captures';
const STORE = 'captures';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available'));
  }
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore(STORE, { keyPath: 'id' });
  };
  return request(req);
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>,
): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => {
        resolve();
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('IndexedDB transaction failed'));
      };
      tx.onabort = () => {
        reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    });
    // A failed request aborts the transaction too; its error is the one reported.
    committed.catch(() => undefined);
    const step = run(tx.objectStore(STORE));
    const result = step instanceof Promise ? await step : await request(step);
    await committed;
    return result;
  } finally {
    db.close();
  }
}

export async function putCapture(record: CaptureRecord): Promise<void> {
  await withStore('readwrite', (store) => store.put(record));
}

/**
 * Reads the capture and deletes it in one transaction: the preview keeps it in memory from here,
 * so a reload, a navigation or a closed tab leaves nothing behind (the Blobs it holds stay
 * readable while the page has them). `undefined` when it is gone.
 */
export async function takeCapture(id: string): Promise<CaptureRecord | undefined> {
  const value: unknown = await withStore('readwrite', async (store) => {
    const found: unknown = await request(store.get(id));
    await request(store.delete(id));
    return found;
  });
  return isCaptureRecord(value) ? value : undefined;
}

export async function deleteCapture(id: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(id));
}

/** Deletes every capture made before `cutoff` (epoch ms); the preview normally takes its own. */
export async function sweepCaptures(cutoff: number): Promise<number> {
  const all: unknown[] = await withStore('readonly', (store) => store.getAll());
  const stale = all.filter(
    (value) => !isCaptureRecord(value) || isExpiredCapture(value.capturedAt, cutoff),
  );
  for (const value of stale) {
    const id: unknown =
      typeof value === 'object' && value !== null ? Reflect.get(value, 'id') : undefined;
    if (typeof id === 'string') {
      await deleteCapture(id);
    }
  }
  return stale.length;
}

/** Whether a capture made at `capturedAt` is older than `cutoff`, or has no valid time. */
export function isExpiredCapture(capturedAt: number, cutoff: number): boolean {
  return !Number.isFinite(capturedAt) || capturedAt < cutoff;
}

/** A record read back from IndexedDB, checked field by field. */
export function isCaptureRecord(value: unknown): value is CaptureRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const parts: unknown = Reflect.get(value, 'parts');
  const heights: unknown = Reflect.get(value, 'heights');
  return (
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'title') === 'string' &&
    typeof Reflect.get(value, 'url') === 'string' &&
    typeof Reflect.get(value, 'capturedAt') === 'number' &&
    typeof Reflect.get(value, 'width') === 'number' &&
    typeof Reflect.get(value, 'truncated') === 'boolean' &&
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.every((part) => part instanceof Blob) &&
    Array.isArray(heights) &&
    heights.length === parts.length &&
    heights.every((height) => typeof height === 'number')
  );
}
