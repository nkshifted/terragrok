/** After this many failures in a row no worker is asked again: each costs a wait and a new stitch. */
const MOST_FAILURES = 2;

/** How the workers of a page have done, for all its clients to share: none asks one after `givenUp`. */
export function createWorkerRecord() {
  return { failures: 0, givenUp: false };
}

/**
 * Runs addIceFronts (iceFront.js) on a stitched atlas in a worker: it takes about half a second on
 * real tiles, too long for the page to stand still. No three.js and no page DOM here.
 *
 * @param {object} deps
 * @param {() => Worker} deps.makeWorker  a new iceFront.worker.js; called at the first ice
 * @param {(win: object) => object} deps.restitch  stitch a window again, for when the worker fails:
 *        the atlas it was sent is lost with it
 * @param {ReturnType<typeof createWorkerRecord>} [deps.record]
 * @param {number} [deps.readyMs]  how long a new worker may take to load its script, which competes
 *        with megabytes of tiles
 * @param {number} [deps.timeoutMs]  how long a worker that is ready may take over a run
 */
export function createIceFrontClient({ makeWorker, restitch, record = createWorkerRecord(), readyMs = 60_000, timeoutMs = 20_000 }) {
  let worker = null;
  let ready = false; // the worker's script has loaded
  let readyTimer = 0;
  let lastId = 0;
  /** The run waiting for its answer: {id, win, atlas, resolve, reject, sent, timer}. */
  let waiting = null;

  /** The waiting run, which from here on waits no longer. */
  function takeWaiting() {
    const run = waiting;
    waiting = null;
    if (run) clearTimeout(run.timer);
    return run;
  }

  function dropWorker() {
    clearTimeout(readyTimer);
    ready = false;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  }

  function fail(reason) {
    dropWorker();
    record.failures++;
    if (record.failures >= MOST_FAILURES) record.givenUp = true;
    console.warn(`[ice-fronts] no ice walls ${record.givenUp ? 'until the page is loaded again' : 'here'}: ${reason}`);
    const run = takeWaiting();
    if (!run) return;
    try {
      const atlas = run.sent ? restitch(run.win) : run.atlas;
      atlas.front = null;
      atlas.plain = true;
      run.resolve(atlas);
    } catch (err) {
      run.reject(err); // out of memory, say
    }
  }

  function startWorker() {
    worker = makeWorker();
    readyTimer = setTimeout(() => fail(`the worker was not ready in ${readyMs} ms`), readyMs);
    worker.onmessage = ({ data }) => {
      if (data.ready) {
        clearTimeout(readyTimer);
        ready = true;
        if (waiting) send(waiting);
        return;
      }
      record.failures = 0;
      if (data.id !== waiting?.id) return; // overtaken
      const { atlas, resolve } = takeWaiting();
      const { heights, masks, climate, rock, ice, front } = data;
      resolve({ ...atlas, heights, masks, climate, rock, ice, front });
    };
    worker.onerror = (e) => fail(e.message || 'the worker stopped');
  }

  function send(run) {
    const { id, atlas } = run;
    const { heights, masks, climate, rock, ice, meta } = atlas;
    run.sent = true;
    run.timer = setTimeout(() => fail(`no answer in ${timeoutMs} ms`), timeoutMs);
    try {
      const buffers = [heights.buffer, masks.buffer, climate.buffer, rock.buffer];
      if (ice) buffers.push(ice.buffer);
      worker.postMessage({ id, heights, masks, climate, rock, ice, meta }, buffers);
    } catch (err) {
      fail(err.message);
    }
  }

  /**
   * Find the ice fronts of `atlas`, stitched from `win`, and raise the ice behind them. Its buffers
   * are moved to the worker, so use only the atlas this resolves with.
   * @returns {Promise<object | null>} the atlas with `front` set, and `plain` if the worker failed,
   *          so that its ice is still to be raised; null if a later run or a cancel
   *          overtook this one. Rejects if the worker failed and `restitch` then threw.
   */
  function run(win, atlas) {
    takeWaiting()?.resolve(null);
    if (!atlas.meta.hasIce || record.givenUp) {
      atlas.front = null;
      return Promise.resolve(atlas);
    }
    return new Promise((resolve, reject) => {
      waiting = { id: ++lastId, win, atlas, resolve, reject, sent: false, timer: 0 };
      if (worker) {
        if (ready) send(waiting);
        return;
      }
      try {
        startWorker();
      } catch (err) {
        fail(err.message);
      }
    });
  }

  /** Drop the run in hand, and stop the worker; the next run makes a new one. */
  function cancel() {
    dropWorker();
    takeWaiting()?.resolve(null);
  }

  return { run, cancel };
}
