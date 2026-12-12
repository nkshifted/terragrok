import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isLocalId, mergeCloseupLists, openStore } from '../src/localCloseups.js';

// A small IndexedDB stand-in: just the calls localCloseups.js makes, answering on a later tick
function fakeIndexedDB({ failPut = null } = {}) {
  const rows = new Map();
  const later = (fn) => setTimeout(fn, 0);
  const request = (compute, tx) => {
    const req = {};
    later(() => {
      try {
        req.result = compute();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
        tx?.onabort?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    transaction: () => {
      const tx = {};
      let last = 0;
      const wrap = (compute) => {
        const req = request(compute, tx);
        clearTimeout(last);
        last = setTimeout(() => tx.oncomplete?.(), 5);
        return req;
      };
      tx.objectStore = () => ({
        put: (v) => wrap(() => {
          if (failPut) throw failPut;
          rows.set(v.id, structuredClone(v));
        }),
        get: (id) => wrap(() => structuredClone(rows.get(id))),
        getKey: (id) => wrap(() => (rows.has(id) ? id : undefined)),
        getAll: () => wrap(() => [...rows.values()].map((v) => structuredClone(v))),
        delete: (id) => wrap(() => rows.delete(id)),
      });
      return tx;
    },
  };
  return {
    open: () => {
      const req = { result: db };
      later(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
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
