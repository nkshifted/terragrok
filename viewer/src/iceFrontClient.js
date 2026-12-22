/**
 * Runs addIceFronts (iceFront.js) on a stitched atlas in a worker: it takes about half a second on
 * real tiles, too long for the page to stand still. No three.js and no page DOM here.
 *
 * @param {object} deps
 * @param {() => Worker} deps.makeWorker  a new iceFront.worker.js; called at the first ice
 * @param {(win: object) => object} deps.restitch  stitch a window again, for when the worker fails:
 *        the atlas it was sent is lost with it
 * @param {number} [deps.timeoutMs]  how long to wait for an answer
 */
export function createIceFrontClient({ makeWorker, restitch, timeoutMs = 5000 }) {
  let worker = null;
  let lastId = 0;
  /** The run waiting for its answer: {id, win, atlas, resolve, timer}. */
  let waiting = null;

  /** The waiting run, which from here on waits no longer. */
  function takeWaiting() {
    const run = waiting;
    waiting = null;
    if (run) clearTimeout(run.timer);
    return run;
  }

  function dropWorker() {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = null;
  }

  function fail(reason) {
    dropWorker();
    const run = takeWaiting();
    if (!run) return;
    console.warn(`[ice-fronts] no ice walls here: ${reason}`);
    const atlas = restitch(run.win);
    atlas.front = null;
    run.resolve(atlas);
  }

  function startWorker() {
    worker = makeWorker();
    worker.onmessage = ({ data }) => {
      if (data.id !== waiting?.id) return; // overtaken
      const { atlas, resolve } = takeWaiting();
      const { heights, masks, climate, rock, front } = data;
      resolve({ ...atlas, heights, masks, climate, rock, front });
    };
    worker.onerror = (e) => fail(e.message || 'the worker stopped');
  }

  /**
   * Find the ice fronts of `atlas`, stitched from `win`, and raise the ice behind them. Its buffers
   * are moved to the worker, so use only the atlas this resolves with.
   * @returns {Promise<object | null>} the atlas with `front` set; null if a later run or a cancel
   *          overtook this one
   */
  function run(win, atlas) {
    takeWaiting()?.resolve(null);
    if (!atlas.meta.hasIce) {
      atlas.front = null;
      return Promise.resolve(atlas);
    }
    return new Promise((resolve) => {
      const id = ++lastId;
      const timer = setTimeout(() => fail(`no answer in ${timeoutMs} ms`), timeoutMs);
      waiting = { id, win, atlas, resolve, timer };
      try {
        if (!worker) startWorker();
        const { heights, masks, climate, rock, meta } = atlas;
        worker.postMessage({ id, heights, masks, climate, rock, meta }, [
          heights.buffer,
          masks.buffer,
          climate.buffer,
          rock.buffer,
        ]);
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
