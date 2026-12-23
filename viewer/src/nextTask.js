/**
 * Let the browser draw a frame, and answer the mouse, between pieces of work. A message and not a
 * timer: timers wait 4 ms or more each, and up to a minute on a page in the background.
 */
export function nextTask() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
