// addIceFronts in a Web Worker: {id, heights, masks, climate, rock, meta} in, and the same rasters
// back as {id, heights, masks, climate, rock, front}, the ice in `heights` raised and `front.wall`
// the mesh to draw at the fronts (buildWall). The buffers are moved both ways, not copied. See
// iceFrontClient.js.
import { addIceFronts } from './iceFront.js';
import { buildWall } from './iceWallShape.js';
import { sampleAtlasHeight } from './seamAtlas.js';

/** The answer to one message, and the buffers to move with it. */
export function liftMessage({ id, ...atlas }) {
  const { heights, masks, climate, rock, front } = addIceFronts(atlas);
  const transfer = [heights.buffer, masks.buffer, climate.buffer, rock.buffer];
  if (front) {
    front.wall = buildWall({
      lines: front.lines,
      heightAt: (x, z) => sampleAtlasHeight(atlas, x, z),
      span: atlas.meta.worldSpan,
    });
    const { position, normal, face, along, index } = front.wall;
    for (const array of [front.edge, front.lift, position, normal, face, along, index]) transfer.push(array.buffer);
  }
  return { message: { id, heights, masks, climate, rock, front }, transfer };
}

if (typeof self !== 'undefined' && typeof WorkerGlobalScope !== 'undefined') {
  self.onmessage = (e) => {
    const { message, transfer } = liftMessage(e.data);
    self.postMessage(message, transfer);
  };
}
