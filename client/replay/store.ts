import type { ReplayInfo } from "./format";
import type { Recording } from "./recorder";

/** Older ones make room for new ones. */
export const MOST_KEPT = 10;

export interface StoredReplay extends Recording {
  id: number;
}

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

let opened: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  if (!opened) {
    const open = indexedDB.open("replays", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("replays", { keyPath: "id", autoIncrement: true });
    opened = request(open);
    // Try again next time.
    opened.catch(() => (opened = null));
  }
  return opened;
}

const store = async (mode: IDBTransactionMode) => (await database()).transaction("replays", mode).objectStore("replays");

/** Newest first. The files themselves stay on disk until they are read. */
export const listReplays = async (): Promise<StoredReplay[]> =>
  ((await request((await store("readonly")).getAll())) as StoredReplay[]).reverse();

export async function keepReplay({ info, file }: { info: ReplayInfo; file: Blob }): Promise<void> {
  const replays = await store("readwrite");
  const saved = new Promise<void>((resolve, reject) => {
    replays.transaction.oncomplete = () => resolve();
    replays.transaction.onerror = replays.transaction.onabort = () => reject(replays.transaction.error);
  });
  const ids = replays.getAllKeys();
  ids.onsuccess = () => {
    for (const id of ids.result.slice(0, Math.max(0, ids.result.length + 1 - MOST_KEPT))) replays.delete(id);
    replays.add({ info, file });
  };
  return saved;
}

export async function deleteReplay(id: number): Promise<void> {
  await request((await store("readwrite")).delete(id));
}
