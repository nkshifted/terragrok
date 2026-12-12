// Ground below sea level that the sea cannot reach: earth_ocean.dry_weight and
// earth_closeup.dry_ground, ported. The planet's dry basins (the Jordan valley, the Dead Sea,
// Death Valley) are worked out once on a coarse grid; the `dry` piece holds its cells
// (experiments/closeup_pieces.py, pack_dry), and every close-up reads them by position.
import { mapCoordinates1, label } from './ndimage.js';
import { DRY_REACH_M } from './constants.js';

const f = Math.fround;

/**
 * The dry piece (inflated): uint32 count, then count uint16 rows, uint16 columns and uint8 weights.
 * @param {ArrayBuffer | Uint8Array} buf
 * @param {number} size the field's grid side (index.dry.size)
 */
export function parseDry(buf, size) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength >= 4 ? view.getUint32(0, true) : -1;
  if (bytes.byteLength !== 4 + count * 5) throw new Error('the dry-basin data is damaged');
  const rows = new Uint16Array(count), cols = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    rows[i] = view.getUint16(4 + 2 * i, true);
    cols[i] = view.getUint16(4 + 2 * count + 2 * i, true);
  }
  const weight = bytes.subarray(4 + 4 * count, 4 + 5 * count);
  // rowStart[r]: the first cell of row r or later (np.searchsorted on the sorted rows)
  const rowStart = new Int32Array(size + 1);
  let k = 0;
  for (let r = 0; r <= size; r++) {
    while (k < count && rows[k] < r) k++;
    rowStart[r] = k;
  }
  return { rows, cols, weight, rowStart, size };
}

/**
 * earth_ocean.dry_weight: how strongly each point of the grid u (columns) x v (rows), Mercator
 * 0..1, lies in a dry basin, 0..1, or null when none of it does.
 * @param {Float64Array} u
 * @param {Float64Array} v
 * @param {ReturnType<typeof parseDry>} field
 */
export function dryWeight(u, v, field) {
  const { rows, cols, weight, rowStart, size } = field;
  const nx = u.length, ny = v.length;
  const x = new Float64Array(nx), y = new Float64Array(ny);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < nx; i++) { x[i] = u[i] * size - 0.5; xMin = Math.min(xMin, x[i]); xMax = Math.max(xMax, x[i]); }
  for (let i = 0; i < ny; i++) { y[i] = v[i] * size - 0.5; yMin = Math.min(yMin, y[i]); yMax = Math.max(yMax, y[i]); }
  const r0 = Math.floor(yMin) - 1, r1 = Math.ceil(yMax) + 2;
  const c0 = Math.floor(xMin) - 1, c1 = Math.ceil(xMax) + 2;
  const a = rowStart[Math.max(r0, 0)], b = rowStart[Math.min(Math.max(r1, 0), size)];
  const h = r1 - r0, w = c1 - c0;
  const win = new Float32Array(h * w);
  let any = false;
  for (let k = a; k < b; k++) {
    const c = cols[k];
    if (c < c0 || c >= c1) continue;
    win[(rows[k] - r0) * w + (c - c0)] = f(weight[k] / 255.0);
    any = true;
  }
  if (!any) return null;
  const rr = new Float64Array(ny * nx), cc = new Float64Array(ny * nx);
  for (let i = 0; i < ny; i++) {
    for (let j = 0; j < nx; j++) {
      rr[i * nx + j] = y[i] - r0;
      cc[i * nx + j] = x[j] - c0;
    }
  }
  return mapCoordinates1({ data: win, ny: h, nx: w }, rr, cc, ny, nx);
}

/**
 * earth_closeup.dry_ground: where the ground below sea level is dry land (or a lake of its own),
 * not sea. The dry basins (`dry`, a dryWeight grid, or null) spread up to DRY_REACH_M over
 * neighbouring ground below sea level, and low ground walled off from the window's edge by dry
 * ground joins them. Null when no ground here is in a dry basin.
 * @param {{data: Float32Array, ny: number, nx: number}} elevM real metres
 * @param {{data: Float32Array, ny: number, nx: number} | null} dry
 * @param {number} realMPerPx
 * @returns {{data: Uint8Array, ny: number, nx: number} | null}
 */
export function dryGround(elevM, dry, realMPerPx) {
  if (!dry) return null;
  const { ny, nx } = elevM;
  const n = ny * nx;
  const inland = new Uint8Array(n);
  const below = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    below[i] = elevM.data[i] < 0.0 ? 1 : 0;
    if (dry.data[i] >= 0.5) { inland[i] = 1; any = true; }
  }
  if (!any) return null;

  // scipy binary_dilation(seed, 3x3, iterations=steps, mask=below): a breadth-first spread of
  // up to `steps` 8-connected steps, onto low ground only
  const steps = Math.ceil(DRY_REACH_M / realMPerPx);
  let frontier = [];
  for (let i = 0; i < n; i++) if (inland[i]) frontier.push(i);
  for (let s = 0; s < steps && frontier.length; s++) {
    const next = [];
    for (const i of frontier) {
      const y = (i / nx) | 0, x = i - y * nx;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= ny) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= nx) continue;
          const j = yy * nx + xx;
          if (!inland[j] && below[j]) { inland[j] = 1; next.push(j); }
        }
      }
    }
    frontier = next;
  }

  // Low ground the sea could reach only across dry ground is dry ground too; low ground that
  // reaches the window's edge by itself stays sea
  const sea = new Uint8Array(n);
  for (let i = 0; i < n; i++) sea[i] = below[i] && !inland[i] ? 1 : 0;
  const { labels, count } = label({ data: sea, ny, nx }, true);
  if (count) {
    const edge = new Uint8Array(count + 1);
    for (let x = 0; x < nx; x++) { edge[labels[x]] = 1; edge[labels[(ny - 1) * nx + x]] = 1; }
    for (let y = 0; y < ny; y++) { edge[labels[y * nx]] = 1; edge[labels[y * nx + nx - 1]] = 1; }
    const touching = new Uint8Array(count + 1);
    for (let i = 0; i < n; i++) {
      if (!labels[i]) continue;
      const y = (i / nx) | 0, x = i - y * nx;
      for (let dy = -1; dy <= 1 && !touching[labels[i]]; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= ny) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < nx && inland[yy * nx + xx]) { touching[labels[i]] = 1; break; }
        }
      }
    }
    for (let i = 0; i < n; i++) if (labels[i] && touching[labels[i]] && !edge[labels[i]]) inland[i] = 1;
  }
  return { data: inland, ny, nx };
}
