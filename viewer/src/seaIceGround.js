/**
 * The ground with the sea ice on it, for the feet, the vehicles and the bergs. Pure JS.
 *
 * Ice lies where it is drawn (seaIceScenery.js): on the sea, wherever iceAt has ice. Its top is flat.
 */
import { iceAt, iceDepthFor, ICE_TOP } from './seaIce.js';
import { bedUnderSea } from './vehiclePhysics.js';

/**
 * All heights are times the vertical scale.
 * @param {object} opts
 * @param {{pattern: object | null, grid: object | null}} opts.ice  read at each call; no grid, no ice
 * @param {(x: number, z: number) => number} opts.bed  the ground without the ice
 * @param {(x: number, z: number) => number} opts.lake  the lake mask, 0..1
 * @param {() => number} opts.vScale
 */
export function createSeaIceGround({ ice, bed, lake, vScale }) {
  const water = { lake };
  const isSea = (h, x, z) => bedUnderSea(water, h, x, z);
  /** Past its end the grid tells nothing. */
  const onGrid = ({ x0, z0, step, n }, x, z) => x >= x0 && z >= z0 && x <= x0 + (n - 1) * step && z <= z0 + (n - 1) * step;
  const iceOver = (h, x, z) => isSea(h, x, z) && onGrid(ice.grid, x, z) && iceAt(ice.pattern, ice.grid, x, z).ice;
  const top = () => ICE_TOP * vScale();

  /** The top of the ice, or the bed where there is none. */
  function height(x, z) {
    const h = bed(x, z);
    return ice.grid && iceOver(h, x, z) ? top() : h;
  }

  return {
    height,

    /** Is there ice here? */
    under: (x, z) => Boolean(ice.grid) && iceOver(bed(x, z), x, z),

    /** iceDepthFor, but 0 off the sea: the floes' pattern goes on under land and lakes. */
    depth: (x, z) => (ice.grid && onGrid(ice.grid, x, z) && isSea(bed(x, z), x, z) ? iceDepthFor(ice.pattern, ice.grid, x, z) : 0),

    /**
     * The height at (x, z) for a slope read from (fromX, fromZ). The edge of a floe is a step, not a
     * slope: from the ice all the sea is as high as the ice, and from the water there is only the bed.
     */
    footing(x, z, fromX, fromZ) {
      const h = bed(x, z);
      if (!ice.grid || !isSea(h, x, z)) return h;
      const from = bed(fromX, fromZ);
      if (iceOver(from, fromX, fromZ)) return top();
      return isSea(from, fromX, fromZ) ? h : height(x, z);
    },
  };
}
