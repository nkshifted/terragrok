// Code that the Earth's user has run each frame.

export function createFrameCalls() {
  // Each an object of its own, so that a function added twice can be removed once
  const calls = new Set();

  return {
    /** Run `fn(dt, t)` each frame, until the function given back is called. */
    add(fn) {
      const call = { fn };
      calls.add(call);
      return () => {
        calls.delete(call);
      };
    },
    /** Call those that are there now, in the order added. One removed meanwhile is skipped. One that
     *  throws is logged the first time only, and called again next frame: the rest still run, and the frame goes on. */
    run(dt, t) {
      for (const call of [...calls]) {
        if (!calls.has(call)) continue;
        try {
          call.fn(dt, t);
        } catch (err) {
          if (!call.failed) console.error('A per-frame callback failed (told once):', err);
          call.failed = true;
        }
      }
    },
  };
}
