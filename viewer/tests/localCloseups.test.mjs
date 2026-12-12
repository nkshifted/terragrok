import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isLocalId, mergeCloseupLists, openStore } from '../src/localCloseups.js';

// A small IndexedDB stand-in: just the calls localCloseups.js makes, answering on a later tick.
// Stores are keyed by `keyPath` (a field, or an array of fields); a transaction commits (and keeps its
// writes) only if none of its requests failed. `reads` counts what each store was asked for.
function fakeIndexedDB({ failPut = null, existing = null } = {}) {
  const stores = new Map(); // name -> {keyPath, rows: Map(JSON key -> value)}
  for (const name of existing ?? []) stores.set(name, { keyPath: 'id', rows: new Map([['"old"', { id: 'old', files: {} }]]) });
  const reads = { closeups: 0, files: 0 };
  const later = (fn) => setTimeout(fn, 0);
  const keyOf = (store, v) => JSON.stringify(Array.isArray(store.keyPath) ? store.keyPath.map((k) => v[k]) : v[store.keyPath]);
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (name, { keyPath }) => stores.set(name, { keyPath, rows: new Map() }),
    deleteObjectStore: (name) => stores.delete(name),
    transaction: (names) => {
      const tx = {};
      const pending = new Map(); // writes applied only at commit
      let failed = false, last = 0;
      const wrap = (compute) => {
        const req = {};
        later(() => {
          try {
            req.result = compute();
            req.onsuccess?.();
          } catch (err) {
            failed = true;
            req.error = err;
            req.onerror?.();
            tx.error = err;
            tx.onabort?.();
          }
        });
        clearTimeout(last);
        last = setTimeout(() => {
          if (failed) return;
          for (const apply of pending.values()) apply();
          tx.oncomplete?.();
        }, 5);
        return req;
      };
      let n = 0;
      tx.objectStore = (name) => {
        assert.ok([].concat(names).includes(name), `store ${name} is in the transaction`);
        const st = stores.get(name);
        return {
          put: (v) => wrap(() => {
            if (failPut && name === 'files') throw failPut;
            const copy = structuredClone(v);
            pending.set(n++, () => st.rows.set(keyOf(st, copy), copy));
          }),
          get: (key) => wrap(() => { reads[name]++; return structuredClone(st.rows.get(JSON.stringify(key))); }),
          getKey: (key) => wrap(() => { reads[name]++; return st.rows.has(JSON.stringify(key)) ? key : undefined; }),
          getAll: () => wrap(() => { reads[name]++; return [...st.rows.values()].map((v) => structuredClone(v)); }),
          delete: (key) => wrap(() => { pending.set(n++, () => st.rows.delete(JSON.stringify(key))); }),
        };
      };
      return tx;
    },
  };
  const factory = {
    reads, stores,
    open: (_name, version) => {
      factory.version = version;
      const req = { result: db };
      later(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return factory;
}

const entry = (name, savedAt = 1) => ({
  name, lat: 45.98, lon: 7.66, km: 45, savedAt,
  files: { json: new TextEncoder().encode('{"a":1}'), 'height.u16z': new Uint8Array([1, 2, 3]) },
});

test('isLocalId', () => {
  assert.equal(isLocalId('earth_closeup_local_matterhorn'), true);
  assert.equal(isLocalId('earth_closeup_matterhorn'), false);
  assert.equal(isLocalId(undefined), false);
});

test('save, list, get and delete round-trip', async () => {
  const s = openStore(fakeIndexedDB());
  assert.equal(await s.saveLocal('earth_closeup_local_a', entry('A', 2)), 'saved');
  assert.equal(await s.saveLocal('earth_closeup_local_b', entry('B', 1)), 'saved');
  assert.deepEqual(await s.listLocal(), [
    { id: 'earth_closeup_local_b', name: 'B', lat: 45.98, lon: 7.66, km: 45, local: true },
    { id: 'earth_closeup_local_a', name: 'A', lat: 45.98, lon: 7.66, km: 45, local: true },
  ]);
  const buf = await s.getLocalFile('earth_closeup_local_a', 'height.u16z');
  assert.deepEqual([...new Uint8Array(buf)], [1, 2, 3]);
  assert.equal(await s.getLocalFile('earth_closeup_local_a', 'nope'), null);
  assert.equal(await s.hasLocal('earth_closeup_local_a'), true);
  await s.deleteLocal('earth_closeup_local_a');
  assert.equal(await s.hasLocal('earth_closeup_local_a'), false);
  assert.equal(await s.getLocalFile('earth_closeup_local_a', 'json'), null);
  assert.deepEqual((await s.listLocal()).map((c) => c.id), ['earth_closeup_local_b']);
});

test('a full quota gives not-kept, and the files are still served from memory', async () => {
  const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
  const s = openStore(fakeIndexedDB({ failPut: quota }));
  assert.equal(await s.saveLocal('earth_closeup_local_a', entry('A')), 'not-kept');
  assert.equal(await s.hasLocal('earth_closeup_local_a'), true);
  assert.equal(new TextDecoder().decode(await s.getLocalFile('earth_closeup_local_a', 'json')), '{"a":1}');
  assert.deepEqual((await s.listLocal()).map((c) => c.name), ['A']);
  await s.deleteLocal('earth_closeup_local_a');
  assert.equal(await s.getLocalFile('earth_closeup_local_a', 'json'), null);
});

test('no IndexedDB at all gives not-kept too', async () => {
  const s = openStore(null);
  assert.equal(await s.saveLocal('earth_closeup_local_a', entry('A')), 'not-kept');
  assert.ok(await s.getLocalFile('earth_closeup_local_a', 'height.u16z'));
  const throwing = openStore({ open: () => { throw new Error('denied'); } });
  assert.equal(await throwing.saveLocal('earth_closeup_local_a', entry('A')), 'not-kept');
});

test('mergeCloseupLists puts local entries last and marks them', () => {
  const remote = [{ id: 'earth_closeup_x', name: 'X', lat: 1, lon: 2, km: 30 }];
  const local = [{ id: 'earth_closeup_local_y', name: 'Y', lat: 3, lon: 4, km: 45 }];
  assert.deepEqual(mergeCloseupLists(remote, local), [
    remote[0],
    { ...local[0], local: true },
  ]);
  assert.equal(remote[0].local, undefined);
  assert.deepEqual(mergeCloseupLists(undefined, []), []);
});

test('listing reads only summaries, and opening one file reads only that file', async () => {
  const idb = fakeIndexedDB();
  const s = openStore(idb);
  await s.saveLocal('earth_closeup_local_a', entry('A'));
  await s.saveLocal('earth_closeup_local_b', entry('B'));
  assert.deepEqual(Object.keys(idb.stores.get('closeups').rows.values().next().value).sort(), ['id', 'km', 'lat', 'lon', 'name', 'savedAt', 'suffixes']);
  assert.equal(idb.stores.get('files').rows.size, 4);
  idb.reads.closeups = idb.reads.files = 0;
  await s.listLocal();
  assert.deepEqual({ ...idb.reads }, { closeups: 1, files: 0 });
  idb.reads.closeups = idb.reads.files = 0;
  await s.getLocalFile('earth_closeup_local_a', 'json');
  assert.deepEqual({ ...idb.reads }, { closeups: 0, files: 1 });
});

test('delete removes the summary and every file; a failed file write saves nothing', async () => {
  const idb = fakeIndexedDB();
  const s = openStore(idb);
  await s.saveLocal('earth_closeup_local_a', entry('A'));
  await s.deleteLocal('earth_closeup_local_a');
  assert.equal(idb.stores.get('closeups').rows.size, 0);
  assert.equal(idb.stores.get('files').rows.size, 0);

  const failing = fakeIndexedDB({ failPut: Object.assign(new Error('full'), { name: 'QuotaExceededError' }) });
  const t = openStore(failing);
  assert.equal(await t.saveLocal('earth_closeup_local_a', entry('A')), 'not-kept');
  assert.equal(failing.stores.get('closeups').rows.size, 0, 'no summary without its files');
});

test('a version-1 database upgrades to two fresh stores without crashing', async () => {
  const idb = fakeIndexedDB({ existing: ['closeups'] });
  const s = openStore(idb);
  assert.equal(await s.saveLocal('earth_closeup_local_a', entry('A')), 'saved');
  assert.equal(idb.version, 2);
  assert.deepEqual((await s.listLocal()).map((c) => c.id), ['earth_closeup_local_a']);
  assert.ok(await s.getLocalFile('earth_closeup_local_a', 'json'));
});
