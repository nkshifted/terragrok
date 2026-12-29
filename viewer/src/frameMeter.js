// How long frames take, for a before-and-after comparison (docs/explorer-checklist.md). The
// explorer runs it when the address has ?frames. No DOM here: it runs under node.

/** Call tick() once a frame. It returns null, except once: on the first frame after `seconds`
 *  have passed since the first call, when it returns the times between the frames so far. */
export function createFrameMeter({ seconds = 20, now = () => performance.now() } = {}) {
  let start = null;
  let last = null;
  let gaps = [];
  let done = false;
  // The time that this share of the frames took no longer than
  const percentile = (share) => gaps[Math.ceil(share * gaps.length) - 1];
  return {
    tick() {
      if (done) return null;
      const t = now();
      if (start === null) {
        start = last = t;
        return null;
      }
      gaps.push(t - last);
      last = t;
      if (t - start < seconds * 1000) return null;
      done = true;
      gaps.sort((a, b) => a - b);
      const report = { frames: gaps.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) };
      gaps = [];
      return report;
    },
  };
}
