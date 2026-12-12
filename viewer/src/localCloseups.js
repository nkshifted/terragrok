// Close-ups made in this browser (the JS bake in closeupBake/), kept in IndexedDB so they outlive
// the page. Database `terragrok` (version 2), two stores written and deleted in one transaction:
// `closeups` holds each close-up's summary, key = id, value = {id, name, lat, lon, km, savedAt,
// suffixes}; `files` holds the bytes, key = [id, suffix], value = {id, suffix, bytes}, suffix being
// 'json', 'height.u16z', ... So listing reads only the small summaries and opening reads only the
// file asked for. When the browser won't keep them (no IndexedDB, quota), the entry (with its
// files) stays in memory for the page's life.
// No three.js here: the tests run under node with an IndexedDB stand-in.

export const LOCAL_PREFIX = 'earth_closeup_local_';
const DB_NAME = 'terragrok';
const DB_VERSION = 2; // 1 held whole entries in `closeups`; nothing of that shape is ever read
const SUMMARIES = 'closeups';
const FILES = 'files';

export const isLocalId = (id) => typeof id === 'string' && id.startsWith(LOCAL_PREFIX);

const summary = (e) => ({ id: e.id, name: e.name, lat: e.lat, lon: e.lon, km: e.km, local: true });

/** The remote list, then the local entries, each marked `local: true`. */
export function mergeCloseupLists(remote, local) {
  return [...(remote || []), ...(local || []).map((c) => ({ ...c, local: true }))];
}

const wait = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });

/**
 * A store over `factory` (an IDBFactory; null or a throwing one means "no IndexedDB").
 * Every call that needs the database falls back to the in-memory entries when it is unavailable.
 */
export function openStore(factory) {
  const memory = new Map(); // id -> entry, for what the browser would not keep
  let dbPromise = null;

  const database = () => {
    dbPromise ??= new Promise((resolve, reject) => {
      try {
        if (!factory) throw new Error('no IndexedDB here');
        const req = factory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const name of [SUMMARIES, FILES]) if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
          db.createObjectStore(SUMMARIES, { keyPath: 'id' });
          db.createObjectStore(FILES, { keyPath: ['id', 'suffix'] });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB would not open'));
        req.onblocked = () => reject(new Error('IndexedDB is blocked'));
      } catch (err) {
        reject(err);
      }
    });
    return dbPromise;
  };

  /** Runs `run(stores)` in one transaction over `names`; `stores` maps each name to its object store. */
  const persisted = async (mode, names, run) => {
    const db = await database();
    const tx = db.transaction(names, mode);
    const done = finished(tx);
    done.catch(() => {}); // a failed request aborts the transaction too: the request's error is the one thrown
    const result = await run(Object.fromEntries(names.map((n) => [n, tx.objectStore(n)])));
    await done;
    return result;
  };

  return {
    /** 'saved', or 'not-kept' (the entry then lives in memory until the page closes). */
    async saveLocal(id, entry) {
      const value = { ...entry, id, savedAt: entry.savedAt ?? Date.now() };
      const { files, ...rest } = value;
      const record = { ...rest, suffixes: Object.keys(files ?? {}) };
      try {
        await persisted('readwrite', [SUMMARIES, FILES], async (s) => {
          const writes = Object.entries(files ?? {}).map(([suffix, bytes]) => wait(s[FILES].put({ id, suffix, bytes })));
          writes.push(wait(s[SUMMARIES].put(record)));
          await Promise.all(writes);
        });
        memory.delete(id);
        return 'saved';
      } catch {
        memory.set(id, value);
        return 'not-kept';
      }
    },
    async listLocal() {
      let stored = [];
      try {
        stored = await persisted('readonly', [SUMMARIES], (s) => wait(s[SUMMARIES].getAll()));
      } catch {
        // unavailable: only what is in memory
      }
      const byId = new Map(stored.map((e) => [e.id, e]));
      for (const e of memory.values()) byId.set(e.id, e);
      return [...byId.values()].sort((a, b) => (a.savedAt ?? 0) - (b.savedAt ?? 0)).map(summary);
    },
    async getLocalFile(id, suffix) {
      let bytes = memory.get(id)?.files?.[suffix];
      if (!bytes && !memory.has(id)) {
        try {
          bytes = (await persisted('readonly', [FILES], (s) => wait(s[FILES].get([id, suffix]))))?.bytes;
        } catch {
          bytes = null;
        }
      }
      if (!bytes) return null;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async hasLocal(id) {
      if (memory.has(id)) return true;
      try {
        return Boolean(await persisted('readonly', [SUMMARIES], (s) => wait(s[SUMMARIES].getKey(id))));
      } catch {
        return false;
      }
    },
    async deleteLocal(id) {
      memory.delete(id);
      try {
        await persisted('readwrite', [SUMMARIES, FILES], async (s) => {
          const record = await wait(s[SUMMARIES].get(id));
          await Promise.all([
            ...(record?.suffixes ?? []).map((suffix) => wait(s[FILES].delete([id, suffix]))),
            wait(s[SUMMARIES].delete(id)),
          ]);
        });
      } catch {
        // nothing kept there
      }
    },
  };
}

let shared = null;
const store = () => (shared ??= openStore(globalThis.indexedDB ?? null));

export const saveLocal = (id, entry) => store().saveLocal(id, entry);
export const listLocal = () => store().listLocal();
export const getLocalFile = (id, suffix) => store().getLocalFile(id, suffix);
export const hasLocal = (id) => store().hasLocal(id);
export const deleteLocal = (id) => store().deleteLocal(id);
