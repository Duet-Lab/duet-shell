/**
 * Text that isn't on disk yet, kept in this browser until a save has gone through. It outlives a
 * window that closes, a crash of BB and a reload of the plugin.
 */
export interface Draft {
  /** The canonical address of the file. */
  file: string;
  /** The editor that wrote it. Editors of one file don't touch each other's drafts. */
  owner: string;
  content: string;
  /** The version of the file the text was written over. With it, a file that changed since can be compared. */
  base: string;
  baseSha256: string;
  at: number;
}

export interface DraftStore {
  list(file: string): Promise<Draft[]>;
  put(draft: Draft): Promise<void>;
  delete(file: string, owner: string): Promise<void>;
}

const DATABASE = "duet-shell-drafts";
const STORE = "drafts";
/** A draft nobody came back for. */
const KEEP_MS = 60 * 24 * 60 * 60_000;

const settled = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("The browser's storage failed."));
});

export function browserDrafts(): DraftStore {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: ["file", "owner"] }).createIndex("file", "file");
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another window may upgrade or drop the database; the next call opens it again.
      db.onversionchange = () => db.close();
      db.onclose = () => { opened = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("The browser's storage is unavailable."));
  }).catch((error: unknown) => {
    opened = null;
    throw error;
  });
  const write = async (work: (store: IDBObjectStore) => void) => {
    const transaction = (await database()).transaction(STORE, "readwrite");
    work(transaction.objectStore(STORE));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("The browser's storage failed."));
    });
  };
  return {
    async list(file) {
      const store = (await database()).transaction(STORE, "readonly").objectStore(STORE);
      const drafts = await settled(store.index("file").getAll(file) as IDBRequest<Draft[]>);
      const old = drafts.filter((draft) => Date.now() - draft.at > KEEP_MS);
      if (old.length > 0) await write((all) => { for (const draft of old) all.delete([draft.file, draft.owner]); });
      return drafts.filter((draft) => !old.includes(draft)).sort((a, b) => b.at - a.at);
    },
    put: (draft) => write((store) => { store.put(draft); }),
    delete: (file, owner) => write((store) => { store.delete([file, owner]); }),
  };
}
