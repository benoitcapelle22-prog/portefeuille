/**
 * restoreJournal.ts — état d'avant un import, gardé dans le navigateur (IndexedDB).
 *
 * Si la page est fermée ou plante en plein import, plus personne n'est là pour faire le
 * retour en arrière : cette copie permet de le faire au prochain chargement.
 */
const DB_NAME = 'portefeuille-restauration';
const STORE = 'imports';
// Une entrée par base Supabase, pour ne jamais remettre les données d'une base dans une autre
const KEY = import.meta.env.VITE_SUPABASE_URL as string;

export interface RestoreJournal<S = unknown> {
  startedAt: string;
  tables: string[];
  snapshot: S;
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      // "strict" : la copie doit être sur le disque avant la première écriture en base
      const tx = db.transaction(STORE, mode, { durability: 'strict' });
      const req = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function saveJournal(journal: RestoreJournal): Promise<void> {
  await run('readwrite', store => store.put(journal, KEY));
}

export async function readJournal<S>(): Promise<RestoreJournal<S> | null> {
  return ((await run('readonly', store => store.get(KEY))) as RestoreJournal<S> | undefined) ?? null;
}

export async function clearJournal(): Promise<void> {
  await run('readwrite', store => store.delete(KEY));
}
