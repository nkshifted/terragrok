/**
 * The shape of the ice walls: a mesh along the front lines of iceFront.js. Each line gets
 *  - a face, a column of FACE_ROWS vertices off every point, standing a little out to sea;
 *  - a cap, a strip of ground from the face's top to CAP_REACH inland. The drawn ground is a grid,
 *    so at the edge it slopes down to the sea bed, over 75 units where its triangles are largest;
 *    the cap hides that. It follows the ground, in smaller pieces where that is uneven, and is
 *    left out over water;
 *  - in places, broken blocks in the water at the foot.
 *
 * Pure JS (no three.js, no DOM): the iceFront worker builds it. Everything irregular comes from
 * noise on world position that repeats every `span`, so a wall is the same after a reload, when
 * the scene's origin may be some other tile.
 */

/** Rows of a face, from FOOT to the ground's height. */
export const FACE_ROWS = 7;
export const FOOT = -1.5; // height of the lowest row: under the swell
const NEAREST = 1; // units from the line out to the face
const FARTHEST = 4.5;
const FULL_RUGGED_TOP = 6; // a lower wall than this is less rugged, and so keeps to its line
const CAP_LIFT = 0.03; // the cap lies this far over the ground
const CELL = 4.69; // a cell of the height map: the ground may rise and fall from one to the next
const CAP_ROWS = [2.5, 6.5, 11, 15.6, 20.2, 24.8, 29.4, 34, 38.6, 43.3, 48]; // units inland of the line
const CAP_FLOAT = 0.7; // a piece of cap further over the ground than this is laid in smaller ones,
const SMALL_PIECE = 2.4; // no wider than this
const THIRDS = [1 / 3, 2 / 3]; // how far up a piece of cap the middles of its two triangles are
const BLOCK_CELL = 4; // at most one block in a square this wide
const BLOCK_OUT = 7; // units from the line out to the squares that may hold one

/** A random number 0..1 for a lattice point. */
export function hash(ix, iz, salt = 0) {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(salt, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export const wrap = (i, n) => ((i % n) + n) % n;
const smooth = (t) => t * t * (3 - 2 * t);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Value noise, 0..1, on squares `cell` units wide; it repeats every `span`, a multiple of `cell`. */
export function periodicNoise(x, z, cell, span) {
  const n = Math.round(span / cell);
  const ix = Math.floor(x / cell);
  const iz = Math.floor(z / cell);
  const tx = smooth(x / cell - ix);
  const tz = smooth(z / cell - iz);
  const x0 = wrap(ix, n);
  const z0 = wrap(iz, n);
  const x1 = (x0 + 1) % n;
  const z1 = (z0 + 1) % n;
  const a = hash(x0, z0) * (1 - tx) + hash(x1, z0) * tx;
  const b = hash(x0, z1) * (1 - tx) + hash(x1, z1) * tx;
  return a * (1 - tz) + b * tz;
}

/** How far out to sea of the line the face stands, in row r of the column off (x, z). */
export function faceOut(x, z, r, top, span) {
  const bays = periodicNoise(x, z, 40, span) * 0.4 + periodicNoise(x, z, 12, span) * 0.3;
  const pillars = periodicNoise(x, z, 4, span) * 0.3;
  // Each row its own ledges, a little
  const ledge = (periodicNoise(x + r * 131, z + r * 57, 12, span) - 0.5) * 0.3;
  const depth = clamp01((bays + pillars + ledge - 0.5) * 1.7 + 0.5) * clamp01(top / FULL_RUGGED_TOP);
  return NEAREST + (FARTHEST - NEAREST) * depth;
}

/**
 * @param {object} opts
 * @param {import('./iceFront.js').FrontLine[]} opts.lines  each with `top`, the wall's height at its points
 * @param {(x: number, z: number) => number | null} opts.heightAt  the ground, a true edge at the lines
 * @param {number} opts.span  a tile's width: noise repeats after it
 * @returns {{position: Float32Array, normal: Float32Array, face: Float32Array, along: Float32Array, index: Uint32Array, faceCount: number}}
 *        `face`, two numbers a vertex: height above the water as a share of the wall (on the cap, 1
 *        at its edge and 0 from the line inland), then 1 on the face, 2 on the blocks, 0 on the cap.
 *        `along`: x, z of the front point the vertex belongs to. The first `faceCount` of `index`
 *        are the faces and blocks, the rest the caps.
 */
export function buildWall({ lines, heightAt, span }) {
  const position = [];
  const face = [];
  const along = [];
  const index = [];
  const vertex = (x, y, z, share, onFace, ax, az) => {
    position.push(x, y, z);
    face.push(share, onFace);
    along.push(ax, az);
    return position.length / 3 - 1;
  };
  /** Two triangles between column points a, then b further along the line, each with the point `up` it. */
  const quad = (a, aUp, b, bUp) => index.push(a, aUp, b, b, aUp, bUp);
  /** Call f(i, j) for every pair of neighbouring points. */
  const pairs = ({ x, closed }, f) => {
    for (let i = 0; i < x.length - 1; i++) f(i, i + 1);
    if (closed) f(x.length - 1, 0);
  };

  /** Run the face back to the line at an open end, or one could look in behind it. */
  const shutEnd = ({ x, z }, i, crown, atStart) => {
    const column = crown - FACE_ROWS + 1;
    const own = position.length / 3;
    for (let r = 0; r < FACE_ROWS; r++) {
      // Its share is kept low: the shader raises and lowers the top of the face, but not the ground
      vertex(x[i], position[(column + r) * 3 + 1], z[i], face[(column + r) * 2] * 0.4, 1, x[i], z[i]);
    }
    for (let r = 0; r < FACE_ROWS - 1; r++) {
      if (atStart) quad(own + r, own + r + 1, column + r, column + r + 1);
      else quad(column + r, column + r + 1, own + r, own + r + 1);
    }
  };

  /** Coordinate o of a point in a piece of cap, `t` of the way from a to b and `up` of the way up it. */
  const within = (o, t, up, a, aUp, b, bUp) =>
    (position[a * 3 + o] * (1 - up) + position[aUp * 3 + o] * up) * (1 - t) +
    (position[b * 3 + o] * (1 - up) + position[bUp * 3 + o] * up) * t;

  /** How far apart two vertices are on the map. */
  const apart = (i, j) => Math.hypot(position[j * 3] - position[i * 3], position[j * 3 + 2] - position[i * 3 + 2]);

  /** Does a piece of cap lie on the ground, or no more than `float` over it? Its corners do, but
   *  there may be a hollow or an inlet between them. Looks at points up to half a cell apart, as far
   *  up it as each of `ups`. */
  const onGround = (float, ups, ...corners) => {
    const [a, aUp, b, bUp] = corners;
    const steps = 3 * Math.ceil(Math.max(apart(a, b), apart(aUp, bUp), 0.01) / (1.5 * CELL));
    for (const up of ups) {
      for (let s = 1; s < steps; s++) {
        const ground = heightAt(within(0, s / steps, up, ...corners), within(2, s / steps, up, ...corners));
        if (!(ground > 0 && within(1, s / steps, up, ...corners) - ground <= float)) return false;
      }
    }
    return true;
  };

  /** Lay a piece of cap over uneven ground, in small pieces that go down with it. Only what lies over
   *  water is left out: by the line the drawn ground is a slope to the sea bed, and with no cap over
   *  it there would be a hole. onLine: does it begin at the line? */
  const layFine = (onLine, ax, az, ...corners) => {
    const [a, aUp, b, bUp] = corners;
    const across = Math.ceil(Math.max(apart(a, b), apart(aUp, bUp), 0.01) / SMALL_PIECE);
    const rows = Math.ceil(Math.max(apart(a, aUp), apart(b, bUp)) / SMALL_PIECE);
    const grid = [];
    for (let s = 0; s <= across; s++) {
      for (let k = 0; k <= rows; k++) {
        const px = within(0, s / across, k / rows, ...corners);
        const pz = within(2, s / across, k / rows, ...corners);
        // Just on the line the ground may come out as sea: there the cap has the line's height
        const ground = onLine && k === 0 ? within(1, s / across, 0, ...corners) - CAP_LIFT : heightAt(px, pz);
        grid.push(ground > 0 ? vertex(px, ground + CAP_LIFT, pz, 0, 0, ax, az) : -1);
      }
    }
    for (let s = 0; s < across; s++) {
      for (let k = 0; k < rows; k++) {
        const from = s * (rows + 1) + k;
        const piece = [grid[from], grid[from + 1], grid[from + rows + 1], grid[from + rows + 2]];
        if (piece.includes(-1)) continue;
        if (onGround(Infinity, onLine && k === 0 ? [2 / 3] : THIRDS, ...piece)) quad(...piece);
      }
    }
  };

  const crowns = lines.map((line) => {
    const { x, z, nx, nz, top } = line;
    const first = position.length / 3;
    for (let i = 0; i < x.length; i++) {
      const foot = Math.min(FOOT, top[i] - 1);
      for (let r = 0; r < FACE_ROWS; r++) {
        const y = foot + ((top[i] - foot) * r) / (FACE_ROWS - 1);
        const out = faceOut(x[i], z[i], r, top[i], span);
        const share = r === FACE_ROWS - 1 ? 1 : clamp01(y / Math.max(top[i], 0.01));
        vertex(x[i] + nx[i] * out, y, z[i] + nz[i] * out, share, 1, x[i], z[i]);
      }
    }
    pairs(line, (i, j) => {
      for (let r = 0; r < FACE_ROWS - 1; r++) {
        const a = first + i * FACE_ROWS + r;
        const b = first + j * FACE_ROWS + r;
        quad(a, a + 1, b, b + 1);
      }
    });
    return (i) => first + i * FACE_ROWS + FACE_ROWS - 1;
  });
  lines.forEach((line, n) => {
    if (line.closed) return;
    shutEnd(line, 0, crowns[n](0), true);
    shutEnd(line, line.x.length - 1, crowns[n](line.x.length - 1), false);
  });

  addBlocks({ lines, heightAt, span, vertex, index });
  const faceCount = index.length;

  lines.forEach((line, n) => {
    const { x, z, nx, nz, top } = line;
    const columns = Array.from(x, (_, i) => {
      const crown = crowns[n](i) * 3;
      const y = top[i] + CAP_LIFT;
      const column = [
        vertex(position[crown], y, position[crown + 2], 1, 0, x[i], z[i]),
        vertex(x[i], y, z[i], 0, 0, x[i], z[i]),
      ];
      for (const d of CAP_ROWS) {
        const px = x[i] - nx[i] * d;
        const pz = z[i] - nz[i] * d;
        const ground = heightAt(px, pz);
        if (!(ground > 0)) break; // another shore, or the edge of the loaded ground
        column.push(vertex(px, ground + CAP_LIFT, pz, 0, 0, x[i], z[i]));
      }
      return column;
    });
    pairs(line, (i, j) => {
      const a = columns[i];
      const b = columns[j];
      for (let k = 0; k < Math.min(a.length, b.length) - 1; k++) {
        const piece = [a[k], a[k + 1], b[k], b[k + 1]];
        // Between the face and the line the ground is cut, and there is always cap
        if (k === 0 || onGround(CAP_FLOAT, THIRDS, ...piece)) quad(...piece);
        else layFine(k === 1, x[i], z[i], ...piece);
      }
    });
  });

  return {
    position: Float32Array.from(position),
    normal: normals(position, index),
    face: Float32Array.from(face),
    along: Float32Array.from(along),
    index: Uint32Array.from(index),
    faceCount,
  };
}

/** Broken ice at the foot: rough boxes 1 to 3 units across, at most one in each square of a lattice. */
function addBlocks({ lines, heightAt, span, vertex, index }) {
  const n = Math.round(span / BLOCK_CELL);
  const tried = new Set();
  for (const { x, z, nx, nz, top } of lines) {
    for (let i = 0; i < x.length; i++) {
      if (top[i] < FULL_RUGGED_TOP || periodicNoise(x[i], z[i], 60, span) < 0.7) continue;
      const cx = Math.floor((x[i] + nx[i] * BLOCK_OUT) / BLOCK_CELL);
      const cz = Math.floor((z[i] + nz[i] * BLOCK_OUT) / BLOCK_CELL);
      const key = `${cx},${cz}`;
      if (tried.has(key)) continue;
      tried.add(key);
      const random = (salt) => hash(wrap(cx, n), wrap(cz, n), salt);
      const bx = (cx + random(1)) * BLOCK_CELL;
      const bz = (cz + random(2)) * BLOCK_CELL;
      if (!(heightAt(bx, bz) < 0)) continue;
      const half = 0.5 + random(3) ** 2; // most are small
      const height = half * (0.5 + random(4) * 0.7);
      const turn = random(5) * Math.PI;
      const corner = [];
      for (let k = 0; k < 8; k++) {
        const up = k >> 2;
        const angle = turn + ((k & 3) * Math.PI) / 2;
        const r = half * (up ? 0.75 : 1.15) * (0.75 + 0.5 * random(10 + k));
        const y = up ? height * (0.6 + 0.6 * random(20 + k)) : -1;
        corner.push(vertex(bx + Math.cos(angle) * r, y, bz + Math.sin(angle) * r, up, 2, bx, bz));
      }
      for (let k = 0; k < 4; k++) {
        const m = (k + 1) & 3;
        index.push(corner[k], corner[k + 4], corner[m], corner[m], corner[k + 4], corner[m + 4]);
      }
      index.push(corner[4], corner[6], corner[5], corner[4], corner[7], corner[6]);
    }
  }
}

/** Smooth unit normals: each vertex the mean of its triangles', the larger counting for more. */
export function normals(position, index) {
  const normal = new Float32Array(position.length);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3];
    const ux = position[b] - position[a];
    const uy = position[b + 1] - position[a + 1];
    const uz = position[b + 2] - position[a + 2];
    const wx = position[c] - position[a];
    const wy = position[c + 1] - position[a + 1];
    const wz = position[c + 2] - position[a + 2];
    for (const v of [a, b, c]) {
      normal[v] += uy * wz - uz * wy;
      normal[v + 1] += uz * wx - ux * wz;
      normal[v + 2] += ux * wy - uy * wx;
    }
  }
  for (let v = 0; v < normal.length; v += 3) {
    const length = Math.hypot(normal[v], normal[v + 1], normal[v + 2]) || 1;
    for (let k = 0; k < 3; k++) normal[v + k] /= length;
  }
  return normal;
}
