// addIceFronts in a Web Worker: {id, heights, masks, climate, rock, meta} in, and the same rasters
// back as {id, heights, masks, climate, rock, front}, the ice in `heights` raised. The buffers are
// moved both ways, not copied. See iceFrontClient.js.
import { addIceFronts } from './iceFront.js';

/** The answer to one message, and the buffers to move with it. */
export function liftMessage({ id, ...atlas }) {
  const { heights, masks, climate, rock, front } = addIceFronts(atlas);
  const transfer = [heights.buffer, masks.buffer, climate.buffer, rock.buffer];
  if (front) transfer.push(front.edge.buffer, front.lift.buffer);
  return { message: { id, heights, masks, climate, rock, front }, transfer };
}

if (typeof self !== 'undefined' && typeof WorkerGlobalScope !== 'undefined') {
  self.onmessage = (e) => {
    const { message, transfer } = liftMessage(e.data);
    self.postMessage(message, transfer);
  };
}
