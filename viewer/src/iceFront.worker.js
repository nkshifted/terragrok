// addIceFronts in a Web Worker: {id, heights, masks, climate, rock, ice, meta} in, and the same rasters
// back as {id, heights, masks, climate, rock, ice, front}, `ice` null where none is mapped, the ice
// in `heights` raised, `front.wall` the mesh to draw at the fronts (buildWall) and `front.bergs` the
// icebergs standing off them (placeBergs). The buffers are moved both ways, not copied. It says
// {ready: true} once, when it has loaded. See iceFrontClient.js.
import { addIceFronts } from './iceFront.js';
import { buildWall } from './iceWallShape.js';
import { placeBergs } from './icebergs.js';
import { ATLAS_TILES, sampleAtlasHeight, sampleAtlasMasks, tileAt } from './seamAtlas.js';
import { underSea } from './vehiclePhysics.js';

/** Is there sea at world XZ? Not where no tile is loaded: there may be land. */
function seaIn(atlas) {
  const { worldSpan, centerQi, centerQj, known } = atlas.meta;
  const ground = {
    height: (x, z) => sampleAtlasHeight(atlas, x, z),
    lake: (x, z) => sampleAtlasMasks(atlas, x, z)[1] / 255,
  };
  return (x, z) => {
    const { qi, qj } = tileAt(worldSpan, x, z);
    const column = qi - centerQi + 1;
    const row = qj - centerQj + 1;
    if (column < 0 || row < 0 || column >= ATLAS_TILES || row >= ATLAS_TILES) return false;
    return known[row * ATLAS_TILES + column] === 1 && underSea(ground, x, z);
  };
}

/** The answer to one message, and the buffers to move with it. */
export function liftMessage({ id, ...atlas }) {
  const { heights, masks, climate, rock, ice, front } = addIceFronts(atlas);
  const transfer = [heights.buffer, masks.buffer, climate.buffer, rock.buffer];
  if (ice) transfer.push(ice.buffer);
  if (front) {
    front.wall = buildWall({
      lines: front.lines,
      heightAt: (x, z) => sampleAtlasHeight(atlas, x, z),
      span: atlas.meta.worldSpan,
    });
    front.bergs = placeBergs({ lines: front.lines, isSea: seaIn(atlas), span: atlas.meta.worldSpan });
    const { position, normal, face, along, index } = front.wall;
    for (const array of [front.edge, front.lift, position, normal, face, along, index]) transfer.push(array.buffer);
  }
  return { message: { id, heights, masks, climate, rock, ice, front }, transfer };
}

if (typeof self !== 'undefined' && typeof WorkerGlobalScope !== 'undefined') {
  self.onmessage = (e) => {
    const { message, transfer } = liftMessage(e.data);
    self.postMessage(message, transfer);
  };
  self.postMessage({ ready: true });
}
