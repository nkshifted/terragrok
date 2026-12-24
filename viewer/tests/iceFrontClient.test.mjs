import assert from 'node:assert/strict';
import test from 'node:test';
import { liftMessage } from '../src/iceFront.worker.js';
import { createIceFrontClient, createWorkerRecord } from '../src/iceFrontClient.js';
import { oneCellLook } from '../src/landLooks.js';
import { buildSeamAtlas, prepareTileSlot, sampleAtlasHeight, sampleAtlasLift, tileKey } from '../src/seamAtlas.js';

const WIN = { centerQi: 0, centerQj: 0 };
const SPAN = 1200;
const N = 64;

/** Nine tiles of a flat shelf, 1.5 high west of x = 0, and sea east of it; `mapped` is each one's own ice layer. */
function shelfAtlas({ ice = true, mapped, look } = {}) {
  const m = N + 1;
  const tiles = new Map();
  for (const qi of [-1, 0, 1]) {
    for (const qj of [-1, 0, 1]) {
      const heights = new Float32Array(m * m);
      for (let i = 0; i < m * m; i++) heights[i] = (qi + (i % m) / N - 0.5) * SPAN < 0 ? 1.5 : -5;
      const climate = new Uint8Array(m * m * 4);
      for (let i = 3; i < climate.length; i += 4) climate[i] = ice ? 0 : 255;
      const slot = prepareTileSlot({ heights, size: m, climate, climateSize: m, ice: mapped, look }, N, N / 2);
      tiles.set(tileKey(qi, qj), { qi, qj, ghost: false, slot });
    }
  }
  return buildSeamAtlas({ tiles, tileN: N, climN: N / 2, worldSpan: SPAN, keepClimateAlpha: true });
}

/** A worker that is not ready, and then keeps what it is sent, moved as postMessage moves it, until told. */
class FakeWorker {
  sent = [];
  terminated = false;

  postMessage(message, transfer) {
    this.sent.push(structuredClone(message, { transfer }));
  }

  terminate() {
    this.terminated = true;
  }

  /** Its script has loaded. */
  ready() {
    this.onmessage?.({ data: { ready: true } }); // not once it is terminated
  }

  /** Answer message `n` with what the real worker would. */
  answer(n = 0) {
    const { message, transfer } = liftMessage(this.sent[n]);
    this.onmessage({ data: structuredClone(message, { transfer }) });
  }
}

/** A client whose workers and new stitches are listed. slow: its workers are not ready by themselves. */
function clientWith({ slow = false, ...options } = {}) {
  const workers = [];
  const restitched = [];
  const client = createIceFrontClient({
    makeWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      if (!slow) queueMicrotask(() => worker.ready());
      return worker;
    },
    restitch: (win) => {
      restitched.push(win);
      return shelfAtlas();
    },
    ...options,
  });
  return { client, workers, restitched };
}

/** Let what has been started go on: workers get ready, and promises settle. */
const settle = () => new Promise(setImmediate);

/** Keep the console's warnings out of the test's output, and count them. */
function catchWarnings(t) {
  return t.mock.method(console, 'warn', () => {}).mock;
}

test('no ice: no worker is made', async () => {
  const { client, workers } = clientWith();
  const atlas = shelfAtlas({ ice: false });
  const { heights } = atlas;
  assert.equal(await client.run(WIN, atlas), atlas);
  assert.equal(atlas.front, null);
  assert.equal(atlas.heights, heights);
  assert.equal(workers.length, 0);
});

test('an answer comes back as a whole atlas', async () => {
  const { client, workers, restitched } = clientWith();
  const atlas = shelfAtlas();
  const { slots, meta } = atlas;
  const { masks, climate, rock } = shelfAtlas();
  const run = client.run(WIN, atlas);
  await settle();
  assert.equal(atlas.heights.length, 0, 'the buffers are moved, not copied');
  assert.ok(!('slots' in workers[0].sent[0]), 'the slots stay behind');
  workers[0].answer();
  const lifted = await run;
  assert.equal(lifted.slots, slots);
  assert.equal(lifted.meta, meta);
  assert.deepEqual(lifted.masks, masks);
  assert.deepEqual(lifted.climate, climate);
  assert.deepEqual(lifted.rock, rock);
  assert.ok(lifted.front.lines.length > 0);
  for (const { length, mountain } of lifted.front.lines) {
    assert.ok(length > 60, `length ${length}`);
    assert.equal(mountain, false);
  }
  assert.ok(sampleAtlasLift(lifted, -100, 0) > 1);
  assert.ok(Math.abs(sampleAtlasHeight(lifted, -100, 0) - sampleAtlasLift(lifted, -100, 0) - 1.5) < 1e-4);
  assert.equal(restitched.length, 0);
});

test('the mapped ice goes with the atlas and comes back', async () => {
  const mapped = { data: new Uint8Array(N * N).map((_, i) => 1 + (i % 255)), n: N };
  const { client, workers } = clientWith();
  const atlas = shelfAtlas({ mapped });
  const ice = atlas.ice.slice();
  const run = client.run(WIN, atlas);
  await settle();
  assert.equal(atlas.ice.length, 0, 'moved, not copied');
  assert.deepEqual(workers[0].sent[0].ice, ice);
  workers[0].answer();
  const lifted = await run;
  assert.equal(workers[0].sent[0].ice.length, 0, 'moved back too');
  assert.deepEqual(lifted.ice, ice);
  assert.ok(lifted.front);
});

test('an atlas that went through the worker still has its look', async () => {
  const { client, workers } = clientWith();
  const atlas = shelfAtlas({ look: oneCellLook(6) });
  const { look } = atlas;
  const run = client.run(WIN, atlas);
  await settle();
  workers[0].answer();
  const lifted = await run;
  assert.equal(lifted.look, look);
  assert.ok(lifted.look.data.every((v) => v === 6));
});

test('without mapped ice there is none to send', async () => {
  const { client, workers } = clientWith();
  const run = client.run(WIN, shelfAtlas());
  await settle();
  assert.equal(workers[0].sent[0].ice, null);
  workers[0].answer();
  const lifted = await run;
  assert.equal(lifted.ice, null);
  assert.ok(lifted.front);
});

test('ground stitched again after a failure has its mapped ice', async (t) => {
  catchWarnings(t);
  const mapped = { data: new Uint8Array(N * N).fill(200), n: N };
  // As in the page, from the tiles that the first atlas was made of
  const { client, workers } = clientWith({ restitch: () => shelfAtlas({ mapped }) });
  const atlas = shelfAtlas({ mapped });
  const ice = atlas.ice.slice();
  const run = client.run(WIN, atlas);
  await settle();
  workers[0].onerror({ message: 'boom' });
  const plain = await run;
  assert.equal(plain.front, null);
  assert.deepEqual(plain.ice, ice);
});

test('one worker serves run after run', async () => {
  const { client, workers } = clientWith();
  for (const n of [0, 1]) {
    const run = client.run(WIN, shelfAtlas());
    await settle();
    workers[0].answer(n);
    assert.ok((await run).front);
  }
  assert.equal(workers.length, 1);
});

test('a second run overtakes the first', async () => {
  const { client, workers } = clientWith();
  const first = client.run(WIN, shelfAtlas());
  await settle();
  const second = client.run(WIN, shelfAtlas());
  assert.equal(await first, null);
  let settled = false;
  second.then(() => {
    settled = true;
  });
  workers[0].answer(0);
  await settle();
  assert.equal(settled, false, 'the first answer is not taken for the second');
  workers[0].answer(1);
  assert.ok((await second).front);
});

test('cancel drops the answer', async () => {
  const { client, workers, restitched } = clientWith();
  const run = client.run(WIN, shelfAtlas());
  await settle();
  client.cancel();
  assert.equal(await run, null);
  assert.equal(workers[0].terminated, true);
  assert.equal(restitched.length, 0);
  const next = client.run(WIN, shelfAtlas());
  await settle();
  workers[1].answer();
  assert.ok((await next).front);
});

test('a worker error gives plain ground and the next run works', async (t) => {
  const warnings = catchWarnings(t);
  const { client, workers, restitched } = clientWith();
  const run = client.run(WIN, shelfAtlas());
  await settle();
  workers[0].onerror({ message: 'boom' });
  const plain = await run;
  assert.equal(plain.front, null);
  assert.equal(sampleAtlasHeight(plain, -100, 0), 1.5);
  assert.deepEqual(restitched, [WIN]);
  assert.equal(workers[0].terminated, true);
  assert.equal(warnings.callCount(), 1);
  const next = client.run(WIN, shelfAtlas());
  await settle();
  workers[1].answer();
  assert.ok((await next).front);
});

test('a worker that cannot be made gives plain ground', async (t) => {
  const warnings = catchWarnings(t);
  const { client } = clientWith({
    makeWorker: () => {
      throw new Error('no workers here');
    },
  });
  assert.equal((await client.run(WIN, shelfAtlas())).front, null);
  assert.equal(warnings.callCount(), 1);
});

test('no answer in time gives plain ground', async (t) => {
  const warnings = catchWarnings(t);
  const { client, workers, restitched } = clientWith({ timeoutMs: 10 });
  const plain = await client.run(WIN, shelfAtlas());
  assert.equal(plain.front, null);
  assert.ok(plain.heights.length > 0);
  assert.deepEqual(restitched, [WIN]);
  assert.equal(workers[0].terminated, true);
  assert.equal(warnings.callCount(), 1);
});

test('a run that failed and cannot be stitched again is given up, and the next one works', async (t) => {
  catchWarnings(t);
  let room = false;
  const { client, workers } = clientWith({
    restitch: () => {
      if (!room) throw new RangeError('Array buffer allocation failed');
      return shelfAtlas();
    },
  });
  const run = client.run(WIN, shelfAtlas());
  await settle();
  workers[0].onerror({ message: 'boom' });
  await assert.rejects(run, /allocation failed/);
  room = true;
  const next = client.run(WIN, shelfAtlas());
  await settle();
  workers[1].answer();
  assert.ok((await next).front);
});

test('the same when it was the time that ran out', async (t) => {
  catchWarnings(t);
  const { client } = clientWith({
    timeoutMs: 10,
    restitch: () => {
      throw new RangeError('Array buffer allocation failed');
    },
  });
  await assert.rejects(client.run(WIN, shelfAtlas()), /allocation failed/);
});

test('the time for a run starts when the worker is ready, and until then the atlas stays here', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, workers } = clientWith({ slow: true });
  const atlas = shelfAtlas();
  let settled = false;
  const run = client.run(WIN, atlas).finally(() => {
    settled = true;
  });
  t.mock.timers.tick(45_000); // the script is still on its way
  await settle();
  assert.equal(settled, false);
  assert.equal(workers[0].sent.length, 0);
  assert.ok(atlas.heights.length > 0);
  workers[0].ready();
  t.mock.timers.tick(19_000);
  await settle();
  assert.equal(settled, false, 'a slow device has 20 s');
  workers[0].answer();
  assert.ok((await run).front);
});

test('a worker that never gets ready gives back the atlas it was to have, not stitched again', async (t) => {
  const warnings = catchWarnings(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, workers, restitched } = clientWith({ slow: true });
  const atlas = shelfAtlas();
  const run = client.run(WIN, atlas);
  t.mock.timers.tick(61_000);
  assert.equal(await run, atlas);
  assert.equal(atlas.front, null);
  assert.equal(restitched.length, 0);
  assert.equal(workers[0].terminated, true);
  assert.equal(warnings.callCount(), 1);
});

test('after two failures in a row there are no more workers, new stitches or waits', async (t) => {
  const warnings = catchWarnings(t);
  const { client, workers, restitched } = clientWith();
  for (const n of [0, 1]) {
    const run = client.run(WIN, shelfAtlas());
    await settle();
    workers[n].onerror({ message: 'boom' });
    await run;
  }
  assert.equal(restitched.length, 2);
  const atlas = shelfAtlas();
  const { heights } = atlas;
  assert.equal(await client.run(WIN, atlas), atlas);
  assert.equal(atlas.front, null);
  assert.equal(atlas.heights, heights);
  assert.ok(heights.length > 0);
  assert.equal(workers.length, 2);
  assert.equal(restitched.length, 2);
  assert.equal(warnings.callCount(), 2);
});

test('a worker that cannot be made is a failure too, and one that answers wipes the slate', async (t) => {
  catchWarnings(t);
  let broken = false;
  let made = 0;
  const workers = [];
  const { client, restitched } = clientWith({
    makeWorker: () => {
      made++;
      if (broken) throw new Error('no workers here');
      const worker = new FakeWorker();
      workers.push(worker);
      queueMicrotask(() => worker.ready());
      return worker;
    },
  });
  const failOnce = async () => {
    broken = true;
    assert.equal((await client.run(WIN, shelfAtlas())).front, null);
    broken = false;
  };
  await failOnce();
  const run = client.run(WIN, shelfAtlas());
  await settle();
  workers[0].answer();
  assert.ok((await run).front);
  client.cancel();
  await failOnce();
  assert.equal(made, 3);
  assert.equal(restitched.length, 0, 'an atlas that was not sent is not stitched again');
  await failOnce();
  assert.equal(made, 4);
  await client.run(WIN, shelfAtlas());
  assert.equal(made, 4, 'given up');
});

test('two clients give up together', async (t) => {
  catchWarnings(t);
  const record = createWorkerRecord();
  const makeWorker = () => {
    throw new Error('no workers here');
  };
  for (let n = 0; n < 2; n++) await clientWith({ record, makeWorker }).client.run(WIN, shelfAtlas());
  const { client, workers } = clientWith({ record });
  assert.equal((await client.run(WIN, shelfAtlas())).front, null);
  assert.equal(workers.length, 0);
});

test('to cancel a run is no failure', async () => {
  const record = createWorkerRecord();
  for (let n = 0; n < 3; n++) {
    const { client } = clientWith({ record });
    const run = client.run(WIN, shelfAtlas());
    client.cancel();
    assert.equal(await run, null);
  }
  assert.equal(record.givenUp, false);
});

test('the bergs off the front come with the answer, none on ground that is not loaded', () => {
  const whole = liftMessage({ id: 1, ...shelfAtlas() }).message.front.bergs;
  assert.ok(whole.length > 5, `${whole.length} bergs`);
  for (const { x, r } of whole) assert.ok(x > 15 + r && x < 505, `at ${x}`); // the line is up to a cell from x = 0
  const northern = ({ z }) => z < -SPAN / 2;
  assert.ok(whole.some(northern));
  const part = shelfAtlas();
  part.meta.known[1] = 0; // the tile north of the middle one
  const rest = liftMessage({ id: 1, ...part }).message.front.bergs;
  assert.ok(rest.length > 0);
  assert.ok(!rest.some(northern));
});
