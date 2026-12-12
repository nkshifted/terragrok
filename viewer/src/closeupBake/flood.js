// The depression filling, D8 routing and flow accumulation that landlab's PriorityFloodFlowRouter
// does for export_viewer_worlds.solve_physical_hydrology (flow_metric 'D8', depression_handler
// 'fill', epsilon on), ported closely enough to give the same receivers:
//
// - richdem's PriorityFloodEpsilon_Barnes2014 (RichDEM 2.3.1, D8): the open queue is a
//   std::priority_queue ordered by height alone, so cells of equal height come out in the order
//   libc++'s heap gives them. The queue below is that heap, push_heap and pop_heap (Floyd's
//   sift-down) step for step, so ties break the same way. Raised cells go up by one ulp of their
//   double (std::nextafter).
// - landlab's _D8_flowDir: steepest descent over the filled surface with its own arithmetic
//   ((dz * 1e3 [/ sqrt 2]) * 1 - 1 + 1) and first-maximum tie break, neighbours in landlab's order.
// - landlab's _D8_FlowAcc: donors from the highest filled cell down, boundary donors skipped.
//
// No three.js or DOM here: this runs under node for the tests.

/** @typedef {import('./ndimage.js').Grid} Grid */

// richdem's D8 neighbours, n = 1..8 (x is the column, y the row)
const D8X = [0, -1, -1, 0, 1, 1, 1, 0, -1];
const D8Y = [0, 0, -1, -1, -1, 0, 1, 1, 1];

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer); // little-endian: words[0] low, words[1] high

/** std::nextafter(x, +inf) for a finite double. */
export function nextUp(x) {
  if (x === 0) return Number.MIN_VALUE;
  bits[0] = x;
  if (x > 0) {
    if (words[0] === 0xffffffff) { words[0] = 0; words[1]++; } else words[0]++;
  } else if (words[0] === 0) { words[0] = 0xffffffff; words[1]--; } else words[0]--;
  return bits[0];
}

/**
 * std::priority_queue<GridCellZ, vector, greater> as libc++ implements it: a min-heap on z with
 * push_heap's sift-up and pop_heap's Floyd sift-down, which decide the order of equal heights.
 */
class LibcxxMinHeap {
  constructor(capacity) {
    this.z = new Float64Array(capacity);
    this.id = new Int32Array(capacity);
    this.size = 0;
  }

  push(z, id) {
    const Z = this.z, I = this.id;
    let last = this.size++;
    Z[last] = z; I[last] = id;
    // __sift_up(first, last, comp, len): comp(a, b) is a.z > b.z
    if (this.size > 1) {
      let len = (this.size - 2) >> 1;
      if (Z[len] > z) {
        do {
          Z[last] = Z[len]; I[last] = I[len];
          last = len;
          if (len === 0) break;
          len = (len - 1) >> 1;
        } while (Z[len] > z);
        Z[last] = z; I[last] = id;
      }
    }
  }

  /** Removes the top; its z and id are left in this.topZ / this.topId. */
  pop() {
    const Z = this.z, I = this.id, len = this.size;
    this.topZ = Z[0]; this.topId = I[0];
    if (len > 1) {
      // __floyd_sift_down: move the smaller child (the left one on a tie) up until a leaf
      let hole = 0, child = 0;
      const lastParent = (len - 2) >> 1;
      for (;;) {
        let ci = 2 * child + 1;
        child = ci;
        if (child + 1 < len && Z[ci] > Z[ci + 1]) { ci++; child++; }
        Z[hole] = Z[ci]; I[hole] = I[ci];
        hole = ci;
        if (child > lastParent) break;
      }
      const last = len - 1;
      if (hole !== last) {
        Z[hole] = Z[last]; I[hole] = I[last];
        // __sift_up(first, hole + 1, comp, hole + 1)
        const z = Z[hole], id = I[hole];
        let at = hole, parent = (hole + 1 - 2) >> 1;
        if (hole > 0 && Z[parent] > z) {
          do {
            Z[at] = Z[parent]; I[at] = I[parent];
            at = parent;
            if (parent === 0) break;
            parent = (parent - 1) >> 1;
          } while (Z[parent] > z);
          Z[at] = z; I[at] = id;
        }
      }
    }
    this.size = len - 1;
  }
}

/** Indices 0..n-1 sorted by key ascending, ties by index (stable LSD radix sort on the double's bits). */
function argsortFloat64(key) {
  const n = key.length;
  const hi = new Uint32Array(n), lo = new Uint32Array(n);
  const k64 = new Float64Array(1), k32 = new Uint32Array(k64.buffer);
  for (let i = 0; i < n; i++) {
    k64[0] = key[i];
    let h = k32[1], l = k32[0];
    if (h & 0x80000000) { h = ~h >>> 0; l = ~l >>> 0; } else h = (h | 0x80000000) >>> 0;
    hi[i] = h; lo[i] = l;
  }
  let idx = new Int32Array(n), tmp = new Int32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  const count = new Uint32Array(65537);
  for (let pass = 0; pass < 4; pass++) {
    const src = pass < 2 ? lo : hi, shift = (pass & 1) * 16;
    count.fill(0);
    for (let i = 0; i < n; i++) count[((src[idx[i]] >>> shift) & 0xffff) + 1]++;
    for (let b = 0; b < 65536; b++) count[b + 1] += count[b];
    for (let i = 0; i < n; i++) tmp[count[(src[idx[i]] >>> shift) & 0xffff]++] = idx[i];
    [idx, tmp] = [tmp, idx];
  }
  return idx;
}

/**
 * Fill every depression of `z` (Priority-Flood+Epsilon, draining to the grid's edges) and route
 * D8 over the result.
 * @param {Grid} z heights (doubles: the router works in float64)
 * @param {Uint8Array} boundary nonzero for landlab's fixed-value nodes (the grid's perimeter, which
 *   the caller marks too, and the sea): they drain to themselves; every other node is routed
 * @returns {{filled: Grid, receiver: Int32Array, order: Int32Array}} the filled surface (Float64);
 *   each node's receiver (itself for boundary nodes); node ids by filled height ascending, ties by
 *   id (landlab's flow__upstream_node_order)
 */
export function priorityFlood(z, boundary) {
  const { ny, nx } = z;
  const N = ny * nx;
  const dem = Float64Array.from(z.data);
  const closed = new Uint8Array(N);
  const open = new LibcxxMinHeap(N);
  const pitId = new Int32Array(N), pitZ = new Float64Array(N);
  let pitHead = 0, pitTail = 0;

  for (let x = 0; x < nx; x++) {
    open.push(dem[x], x);
    open.push(dem[(ny - 1) * nx + x], (ny - 1) * nx + x);
    closed[x] = 1;
    closed[(ny - 1) * nx + x] = 1;
  }
  for (let y = 1; y < ny - 1; y++) {
    open.push(dem[y * nx], y * nx);
    open.push(dem[y * nx + nx - 1], y * nx + nx - 1);
    closed[y * nx] = 1;
    closed[y * nx + nx - 1] = 1;
  }

  while (open.size > 0 || pitHead < pitTail) {
    let cz, cid;
    if (pitHead < pitTail && open.size > 0 && open.z[0] === pitZ[pitHead]) {
      open.pop(); cz = open.topZ; cid = open.topId;
    } else if (pitHead < pitTail) {
      cz = pitZ[pitHead]; cid = pitId[pitHead]; pitHead++;
    } else {
      open.pop(); cz = open.topZ; cid = open.topId;
    }
    const cy = (cid / nx) | 0, cx = cid - cy * nx;
    const up = nextUp(cz);
    for (let k = 1; k <= 8; k++) {
      const x = cx + D8X[k], y = cy + D8Y[k];
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const j = y * nx + x;
      if (closed[j]) continue;
      closed[j] = 1;
      if (dem[j] <= up) {
        dem[j] = up;
        pitId[pitTail] = j; pitZ[pitTail] = up; pitTail++;
      } else open.push(dem[j], j);
    }
  }

  // landlab _D8_flowDir over the filled surface
  const receiver = new Int32Array(N);
  const SQRT2 = Math.sqrt(2);
  const off = [1, nx, -1, -nx, nx + 1, nx - 1, -nx - 1, -nx + 1];
  for (let i = 0; i < N; i++) {
    if (boundary[i]) { receiver[i] = i; continue; }
    let best = -Infinity, arg = -1;
    for (let k = 0; k < 8; k++) {
      const d = dem[i] - dem[i + off[k]];
      const e = (k < 4 ? d * 1e3 * 1 : (d * 1e3) / SQRT2 * 1) - 1 + 1;
      if (e > best) { best = e; arg = k; }
    }
    receiver[i] = best >= 0 ? i + off[arg] : i;
  }

  return { filled: { data: dem, ny, nx }, receiver, order: argsortFloat64(dem) };
}

/**
 * landlab's _D8_FlowAcc: each node's `weight` plus everything upstream of it. Donors are taken from
 * the highest filled node down (`order` reversed); boundary nodes give nothing on.
 * @param {Int32Array} receiver
 * @param {Int32Array} order node ids by filled height ascending
 * @param {Float64Array} weight what each node puts in (water__unit_flux_in * dx^2, 0 on boundaries)
 * @param {Uint8Array} boundary
 * @returns {Float64Array}
 */
export function flowAccumulation(receiver, order, weight, boundary) {
  const q = Float64Array.from(weight);
  for (let k = order.length - 1; k >= 0; k--) {
    const d = order[k];
    if (boundary[d]) continue;
    q[receiver[d]] += q[d];
  }
  return q;
}
