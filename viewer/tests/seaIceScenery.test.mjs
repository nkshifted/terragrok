import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { earthTileFor, frameOf } from '../src/earthFrame.js';
import { lonLatToMerc } from '../src/earthGrid.js';
import { createIceGrid, ICE_TOP, SEA_ICE_GLSL } from '../src/seaIce.js';
import { createSeaIceScenery, ICE_LAP, OPEN_SEA_GLSL, reachesSeaIce } from '../src/seaIceScenery.js';
import { createWaterMaterial } from '../src/terrainShader.js';
import { bedUnderSea, NOT_SEA_MASK } from '../src/vehiclePhysics.js';
import { vectorFunctions } from './glslToJs.mjs';

const pattern = { n: 2, edge: new Uint8Array(4), floe: new Uint8Array(16) };
const newGrid = (more = {}) => ({ n: 2, x0: -10, z0: -20, step: 30, data: new Float32Array(16), squareX: -1, squareZ: 18, ...more });
const ground = { heightTex: new THREE.Texture(), maskTex: new THREE.Texture(), span: 14400, centerX: 4800, centerZ: -9600 };

function newScenery() {
  const scene = new THREE.Scene();
  const ice = createSeaIceScenery(scene);
  return { scene, ice, mesh: () => scene.children[0] };
}
function shownScenery() {
  const made = newScenery();
  made.ice.setPattern(pattern);
  made.ice.setGround(ground);
  made.ice.setGrid(newGrid());
  return made;
}
const SHARED = ['uFloeEdge', 'uFloe', 'uIceGrid', 'uIceGridAt', 'uHasSeaIce', 'uIceHome'];

test('the sheet and the water share one set of uniforms', () => {
  const { ice, mesh } = shownScenery();
  const water = createWaterMaterial(null, null, 1, 1, ice.uniforms);
  assert.deepEqual(Object.keys(ice.uniforms).sort(), [...SHARED].sort());
  for (const name of SHARED) {
    assert.equal(mesh().material.uniforms[name], ice.uniforms[name], name);
    assert.equal(water.uniforms[name], ice.uniforms[name], name);
  }
  assert.deepEqual(ice.uniforms.uIceGridAt.value.toArray(), [-10, -20, 30, 2]);
  assert.deepEqual(ice.uniforms.uIceHome.value.toArray(), [15, 2]);
});

test('the textures are read as the rule wants them', () => {
  const { uFloeEdge, uFloe, uIceGrid } = shownScenery().ice.uniforms;
  for (const [{ value }, format, type, filter] of [
    [uFloeEdge, THREE.RedFormat, THREE.UnsignedByteType, THREE.LinearFilter],
    [uFloe, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.NearestFilter],
    [uIceGrid, THREE.RGBAFormat, THREE.FloatType, THREE.NearestFilter],
  ]) {
    assert.deepEqual([value.format, value.type, value.minFilter, value.magFilter], [format, type, filter, filter]);
    assert.deepEqual([value.flipY, value.generateMipmaps, value.colorSpace], [false, false, THREE.NoColorSpace]);
    assert.ok(value.version > 0);
  }
  assert.deepEqual([uFloeEdge.value.wrapS, uFloeEdge.value.wrapT], [THREE.RepeatWrapping, THREE.RepeatWrapping]);
});

test('no grid, nothing drawn', () => {
  const { ice, mesh } = newScenery();
  assert.equal(mesh()?.visible ?? false, false);
  assert.equal(ice.uniforms.uHasSeaIce.value, 0);
  const shown = shownScenery();
  assert.equal(shown.mesh().visible, true);
  assert.equal(shown.ice.uniforms.uHasSeaIce.value, 1);
  shown.ice.setGrid(null);
  assert.equal(shown.mesh().visible, false);
  assert.equal(shown.ice.uniforms.uHasSeaIce.value, 0);
});

test('dispose frees every texture, and the next world can have ice', () => {
  const { ice, mesh } = shownScenery();
  const freed = new Set();
  const own = [ice.uniforms.uFloeEdge.value, ice.uniforms.uFloe.value, ice.uniforms.uIceGrid.value];
  for (const o of [...own, mesh().geometry, mesh().material]) o.addEventListener('dispose', () => freed.add(o));
  for (const tex of [ground.heightTex, ground.maskTex]) tex.addEventListener('dispose', () => assert.fail("the ground's are not its own"));
  const { geometry, material } = mesh();
  ice.dispose();
  assert.deepEqual(freed, new Set([...own, geometry, material]));
  assert.equal(ice.uniforms.uHasSeaIce.value, 0);
  assert.equal(mesh().visible, false);
  ice.setGround(ground);
  ice.setGrid(newGrid());
  assert.equal(mesh().visible, true);
  assert.equal(ice.uniforms.uFloeEdge.value, own[0], 'the pattern is made once');
});

test('a new grid of the same size goes into the same texture', () => {
  const { ice } = shownScenery();
  const tex = ice.uniforms.uIceGrid.value;
  const { version } = tex;
  const next = newGrid();
  ice.setGrid(next);
  assert.equal(ice.uniforms.uIceGrid.value, tex);
  assert.equal(tex.image.data, next.data);
  assert.ok(tex.version > version);
  let freed = 0;
  tex.addEventListener('dispose', () => freed++);
  ice.setGrid(newGrid({ n: 3, data: new Float32Array(36) }));
  assert.equal(freed, 1);
  assert.equal(ice.uniforms.uIceGrid.value.image.width, 3);
});

test('the sheet lies over the window, at the height of the ice', () => {
  const { ice, mesh } = shownScenery();
  ice.setLook({ vScale: 2 });
  mesh().geometry.computeBoundingBox();
  mesh().updateMatrixWorld();
  const box = mesh().geometry.boundingBox.clone().applyMatrix4(mesh().matrixWorld);
  assert.deepEqual([box.min.x, box.max.x, box.min.z, box.max.z], [-2400, 12000, -16800, -2400]);
  assert.ok(Math.abs(box.max.y - ICE_TOP * 2) < 1e-6 && box.min.y === box.max.y);
  assert.equal(mesh().material.uniforms.uVScale.value, 2);
  const { depthWrite, depthTest, transparent } = mesh().material;
  assert.deepEqual([depthWrite, depthTest, transparent], [true, true, false]);
});

test('sun, fog and style are set one by one', () => {
  const { ice, mesh } = shownScenery();
  const u = mesh().material.uniforms;
  const sun = new THREE.Vector3(0, 0.6, 0.8);
  ice.setLook({ sun, fogColor: new THREE.Color(1, 0, 0) });
  ice.setLook({ fogDensity: 0.5 });
  ice.setLook({ style: 2 });
  assert.deepEqual(u.uSunDir.value, sun);
  assert.notEqual(u.uSunDir.value, sun);
  assert.equal(u.uFogColor.value.r, 1);
  assert.deepEqual([u.uFogDensity.value, u.uStyleMode.value], [0.5, 2]);
});

const sheet = () => shownScenery().mesh().material;
const water = () => createWaterMaterial(null, null, 1, 1, createSeaIceScenery(new THREE.Scene()).uniforms);

test('the sheet and the water ask the shared rule, and have no second copy of it', () => {
  for (const { fragmentShader } of [sheet(), water()]) {
    const parts = fragmentShader.split(SEA_ICE_GLSL);
    assert.equal(parts.length, 2);
    const own = parts.join('').replace(/\/\/.*/g, '');
    assert.match(own, /\bseaIceAt\(/);
    assert.doesNotMatch(own, /\b(uFloeEdge|uFloe|floeTexel|floeShare|floeFreeze|iceGridStep|WIDEST_HALF|LEAST_HALF|NUMBER_X|MIDDLE_STEP)\b/);
  }
});

test('only sea that can have ice is given it', () => {
  const plain = createWaterMaterial(null, null, 1);
  assert.deepEqual(plain.defines, {});
  assert.equal(plain.uniforms.uHasSeaIce, undefined);
  assert.equal(water().defines.SEA_ICE, 1);
});

test('the sheet looks along the view in at most 8 steps', () => {
  assert.match(sheet().fragmentShader, /for \(int i = 0; i < 8; i\+\+\)/);
  assert.equal(sheet().fragmentShader.match(/\bfor \(/g).length, 1);
});

test("the shaders' words are none that GLSL ES 3.00 keeps for itself", () => {
  const kept = /\b(half|input|output|sample|filter|common|partition|active|patch|fixed|smooth|flat|resource|using|long|short|double|superp|this|union|template|class)\b/;
  for (const m of [sheet(), water()]) assert.doesNotMatch(`${m.vertexShader}${m.fragmentShader}`.replace(/\/\/.*/g, ''), kept);
});

// What the shader does with GLSL's own functions that glslToJs has not, and with its hash, which is of whole numbers
const mod = (a, n) => (Array.isArray(a) ? a.map((v, i) => mod(v, Array.isArray(n) ? n[i] : n)) : a - n * Math.floor(a / n));
const iceHash = ([x, z]) => (Math.imul(Math.imul(x, 1597334677) ^ Math.imul(z, 3812015801), 1597334677) >>> 16) / 65535;

const mercTile = (lat, lon) => {
  const { u, v } = lonLatToMerc(lon, lat);
  return { earth: { gi: Math.floor(u * 80), gj: Math.floor(v * 80) } };
};
const allIce = new Uint8Array(448 * 448).fill(255);
const iceGrid = (meta, centerX = 0) =>
  createIceGrid({ cover: { n: 448, north: allIce, south: allIce }, meta, centerX, centerZ: 0, span: 36000, n: 385 });

/** The ice at (x, z) of a grid as the shaders have it, their numbers kept as `round` keeps them. */
function snowOn(grid, round = (v) => v, sun = [0, 1, 0]) {
  const each = (f) => (a, b) => {
    const wide = Array.isArray(a) ? a : b;
    return Array.isArray(wide) ? wide.map((_, i) => round(f(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b))) : round(f(a, b));
  };
  const { ice, mesh } = shownScenery();
  ice.setGrid(grid);
  const gl = vectorFunctions(mesh().material.fragmentShader, ['iceGridNode', 'iceCoverIn', 'iceGridAt', 'snowSlope', 'gentle', 'iceNoise', 'nearerBlock', 'iceBlock', 'iceTop', 'iceLit'], {
    '+': each((a, b) => a + b), '-': each((a, b) => a - b), '*': each((a, b) => a * b), '/': each((a, b) => a / b),
    mod, iceHash, pow: Math.pow, uStyleMode: 0, uSunDir: sun,
    uIceGrid: 'grid',
    uIceGridAt: ice.uniforms.uIceGridAt.value.toArray(),
    uIceHome: ice.uniforms.uIceHome.value.toArray(),
    texelFetch: (_, [c, r]) => [...grid.data.subarray((r * grid.n + c) * 4, (r * grid.n + c) * 4 + 4)],
  });
  return (x, z, px, inside) => {
    const [place, along, down] = gl.iceGridAt([round(x), round(z)], [0, 0, 0], [0, 0], [0, 0]);
    const [color, snow] = gl.iceTop(place.slice(0, 2), inside, px, [1, 1, 1], [0, 0, 0]);
    const slope = gl.snowSlope(snow, along, down);
    const [east, south] = gl.gentle(slope);
    return { color, high: snow[0], slope, lit: () => gl.iceLit(color, gl.normalize([-east, 1, -south]), [0, 1, 0]) };
  };
}

test('the snow stays put when the window moves', () => {
  const near = (a, b, most, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < most, `${what}: ${a} ${b}`));
  const alike = (a, b, what) => {
    near(a.color, b.color, 0.004, `${what}, colour`);
    near([a.high, ...a.slope], [b.high, ...b.slope], 0.01, `${what}, snow`);
  };
  const metas = [{ earth: { polar: 'n', pi: 17, pj: 17 } }, mercTile(-72, -50), mercTile(78, 130), mercTile(-72, 179.9)];
  const places = [[700, 300], [-2391.3, 1870.2], [1203.7, -2210.9], [35.1, -900.4]];
  const colors = new Set();
  for (const meta of metas) {
    const here = snowOn(iceGrid(meta));
    for (const center of [4800, -4800, 9600]) {
      const there = snowOn(iceGrid(meta, center));
      for (const [x, z] of places) {
        for (const inside of [40, -9]) {
          alike(here(x, z, 0.05, inside), there(x, z, 0.05, inside), `${JSON.stringify(meta)} ${center}`);
          colors.add(here(x, z, 0.05, inside).color.join());
        }
      }
    }
  }
  assert.ok(colors.size > 20, 'places do differ');
  // Over 180 degrees too, where the squares are counted from 0 again
  const last = mercTile(-72, 179.9);
  assert.equal(last.earth.gi, 79);
  const [west, east] = [snowOn(iceGrid(last)), snowOn(iceGrid({ earth: { ...last.earth, gi: 0 } }))];
  for (const [x, z] of places) alike(west(4800 + x, z, 0.05, 40), east(x, z, 0.05, 40), 'over 180');
});

test("the snow's slope is the world's, on tiles that the floes lie turned on too", () => {
  for (const [lat, lon] of [[-72, -50], [80, 0], [80, 90], [80, 179], [75, -90]]) {
    const snowAt = snowOn(iceGrid(mercTile(lat, lon)));
    let [wrong, size] = [0, 0];
    for (let i = 0; i < 60; i++) {
      const [x, z] = [i * 71.3 - 2100, 1900 - i * 57.9];
      const at = (dx, dz) => snowAt(x + dx, z + dz, 0.05, 2).high; // no pool or ridge as near an edge as this
      const e = 1e-3;
      const rise = [(at(e, 0) - at(-e, 0)) / (2 * e), (at(0, e) - at(0, -e)) / (2 * e)];
      const { slope } = snowAt(x, z, 0.05, 2);
      wrong = Math.max(wrong, Math.hypot(slope[0] - rise[0], slope[1] - rise[1]));
      size = Math.max(size, Math.hypot(...rise));
    }
    assert.ok(size > 0.05 && wrong < size / 100, `${lat}, ${lon}: slope up to ${size}, wrong by ${wrong}`);
  }
});

test('the switch at 83N leaves the snow, its slope and so its light as they were', () => {
  for (const lon of [0, 40, 90, 179, -120]) {
    const at = earthTileFor(83.02, lon);
    const maps = [mercTile(82.98, lon), { earth: { polar: 'n', pi: at.i, pj: at.j } }];
    const [merc, polar] = maps.map((meta) => {
      const frame = frameOf(meta);
      const snowAt = snowOn(iceGrid(meta));
      return Array.from({ length: 25 }, (_, i) => {
        const { x, z } = frame.toXZ(83 + i * 0.0007, lon + i * 0.0031);
        const { color, slope } = snowAt(x, z, 0.05, 2);
        // To the east and to the north, whichever way the map lies
        const turn = frame.northAngle(x, z);
        const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
        return { color, slope: [slope[0] * cos + slope[1] * sin, slope[0] * sin - slope[1] * cos] };
      });
    });
    const most = Math.max(...polar.map(({ slope }) => Math.hypot(...slope)));
    merc.forEach((m, i) => {
      m.color.forEach((v, k) => assert.ok(Math.abs(v - polar[i].color[k]) < 0.01));
      const off = Math.hypot(m.slope[0] - polar[i].slope[0], m.slope[1] - polar[i].slope[1]);
      assert.ok(off < most / 20, `${lon}: ${m.slope} ${polar[i].slope}`);
    });
  }
});

test("the snow's noise repeats with its lap, and with nothing less", () => {
  const source = sheet().fragmentShader;
  const cells = [...source.matchAll(/iceNoise\([^;]*?, \w+(?: \* 3\.0)?, ([\d.]+)\)/g)].map(([, cell]) => Number(cell));
  assert.ok(cells.length > 5);
  assert.equal(cells.length, source.match(/iceNoise\(/g).length - 1, 'all but its own definition');
  const blocks = [...source.matchAll(/ = iceBlock\([^;]*?, home, ([\d.]+), px\)/g)].map(([, cell]) => Number(cell));
  assert.equal(blocks.length, 2);
  cells.push(...blocks);
  for (const cell of cells) assert.equal(4800 % cell, 0, `${cell}: a square of floes must be whole cells`);
  assert.ok(ICE_LAP >= 10 * 4800 && (80 * 4800) % ICE_LAP === 0, 'it joins up at 180 degrees');
});

test('the file is asked for poleward of 55 degrees', () => {
  const tile = (lat) => {
    const { u, v } = lonLatToMerc(15, lat);
    return { earth: { gi: Math.floor(u * 80), gj: Math.floor(v * 80) } };
  };
  const reaches = (meta, z = 0) => reachesSeaIce(meta, 0, z, 36000);
  for (const lat of [82, -72, 60, -60]) assert.equal(reaches(tile(lat)), true, `${lat}`);
  for (const lat of [0, 30, -30]) assert.equal(reaches(tile(lat)), false, `${lat}`);
  assert.equal(reaches({ earth: { polar: 'n', pi: 17, pj: 17 } }), true);
  assert.equal(reaches({ ...tile(72), closeup: {} }), false);
  assert.equal(reaches({}), false);
  // A journey north from the equator
  const { z } = frameOf(tile(0)).toXZ(60, 15);
  assert.equal(reaches(tile(0), z), true);
  // And over it, to the other half
  assert.equal(reaches(tile(5), frameOf(tile(5)).toXZ(-72, 15).z), true);
  assert.equal(reaches(tile(-72), frameOf(tile(-72)).toXZ(5, 15).z), false);
});

test('the snow at one\'s feet has no grain, in 32 bits and as far round the lap as can be', () => {
  const grid = iceGrid({ earth: { gi: 15, gj: 63 } }); // 72S, the 15th square of the lap both ways
  assert.deepEqual([grid.squareX % 16, grid.squareZ % 16], [15, 15]);
  const [exact, drawn] = [(v) => v, Math.fround].map((round) => snowOn(grid, round));
  for (const height of [2, 4, 30]) {
    const px = (2 * height * Math.tan((33 * Math.PI) / 180)) / 1000; // of a screen 1000 pixels high, straight down
    for (const inside of [40, -9]) {
      let [error, grain, sum, count] = [0, 0, 0, 0];
      for (const [x0, z0] of [[-7000.3, 6900.7], [2301.2, -5200.9], [6990.4, 1210.6], [-2390.1, -7100.2]]) {
        let last = null;
        for (let i = 0; i < 300; i++) {
          const [x, z] = [x0 + i * px, z0 + i * px * 0.37];
          const [a, b] = [exact(x, z, px, inside).slope, drawn(x, z, px, inside).slope];
          const off = [b[0] - a[0], b[1] - a[1]];
          error = Math.max(error, Math.hypot(...off));
          if (last) grain = Math.max(grain, Math.hypot(off[0] - last[0], off[1] - last[1]));
          last = off;
          sum += a[0] * a[0] + a[1] * a[1];
          count++;
        }
      }
      const slope = Math.sqrt(sum / count);
      assert.ok(slope > 0.02, `${slope}`);
      assert.ok(error < slope / 10 && grain < slope / 10, `at ${height}, ${inside}: slope ${slope}, error ${error}, from pixel to pixel ${grain}`);
    }
  }
});

test('the slope is that of the noise', () => {
  const gl = vectorFunctions(sheet().fragmentShader, ['iceNoise'], { mod, iceHash });
  for (const cell of [2.5, 15, 400]) {
    for (let i = 0; i < 40; i++) {
      const at = [i * 17.31 - 300, 911.7 - i * 23.9];
      const [, east, south] = gl.iceNoise(at, [3, 15], cell);
      const e = cell * 1e-5;
      const rise = (dx, dz) => (gl.iceNoise([at[0] + dx, at[1] + dz], [3, 15], cell)[0] - gl.iceNoise([at[0] - dx, at[1] - dz], [3, 15], cell)[0]) / (2 * e);
      assert.ok(Math.abs(east - rise(e, 0)) * cell < 1e-3 && Math.abs(south - rise(0, e)) * cell < 1e-3);
    }
  }
  assert.doesNotMatch(sheet().fragmentShader.replace(/\/\/.*/g, '').replace(/dFd[xy]\(fromEye\.xz\)/g, ''), /dFd[xy]|fwidth/, 'only the pixel is measured on the screen');
});

test('the noise has no creases round its squares: its slope runs on without a kink', () => {
  const gl = vectorFunctions(sheet().fragmentShader, ['iceNoise'], { mod, iceHash });
  const bendAt = (x, z) => (gl.iceNoise([x + 0.001, z], [3, 15], 6)[1] - gl.iceNoise([x, z], [3, 15], 6)[1]) / 0.001;
  for (let k = 0; k < 30; k++) assert.ok(Math.abs(bendAt(k * 6 - 0.001, 2.2) - bendAt(k * 6, 2.2)) < 0.001, `${k}`);
});

test('a frozen seam is never dark with the sun 26 degrees up, from any side', () => {
  const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const up = (26 * Math.PI) / 180;
  for (const meta of [mercTile(82.99, 170), mercTile(75, -90)]) {
    for (let way = 0; way < 4; way++) {
      const sun = [Math.cos(up) * Math.sin(way * 1.6), Math.sin(up), Math.cos(up) * Math.cos(way * 1.6)];
      const snowAt = snowOn(iceGrid(meta), undefined, sun);
      for (const px of [0.01, 0.4, 0.9]) {
        let [plain, darkest, uneven, count] = [0, Infinity, 0, 0];
        for (let i = 0; i < 700; i++) {
          const [x, z] = [((i * 137.3) % 4400) - 2200, ((i * 71.9) % 4300) - 2150];
          const floe = snowAt(x, z, px, 2);
          plain += luminance(floe.lit());
          const seam = snowAt(x, z, px, -9);
          darkest = Math.min(darkest, luminance(seam.lit()));
          if (Math.abs(seam.high - floe.high) > 0.05 || Math.hypot(...seam.slope) > 0.15) uneven++;
          count++;
        }
        assert.ok(uneven > 10, `there is broken ice among them: ${uneven}`);
        assert.ok(darkest > (0.6 * plain) / count, `${px}: ${darkest} by ${plain / count}`);
      }
    }
  }
});

test("the sheet's sea is the page's", () => {
  for (const vScale of [1, 0.5, 2]) {
    for (const bed of [-0.2, -0.05, 0.5, 1.0]) {
      for (const lake of [0, NOT_SEA_MASK - 0.01, NOT_SEA_MASK + 0.01, 1]) {
        const read = [];
        const gl = vectorFunctions(sheet().fragmentShader, ['isSea'], {
          uMasks: 'masks', uHeightTex: 'heights', uGround: [4800, -9600, 14400], uVScale: vScale,
          textureLod: (of, uv) => (read.push(uv), of === 'masks' ? [0, lake, 0, 0] : [bed, 0, 0, 1]),
        });
        assert.equal(gl.isSea([4800 + 3600, -9600 + 3600]), bedUnderSea({ lake: () => lake }, bed * vScale, 0, 0), `${bed} ${lake} ${vScale}`);
        assert.deepEqual(read[0], [0.75, 0.25], 'the first row is the south');
      }
    }
  }
});

test('far off the sea is as white as the cover says, and floes go before they are too small', () => {
  const gl = vectorFunctions(sheet().fragmentShader, ['iceShare', 'iceFar'], {});
  assert.equal(gl.iceShare(0), 0);
  assert.equal(gl.iceShare(0.11), 0);
  for (const cover of [0.3, 0.5, 0.7]) assert.ok(Math.abs(gl.iceShare(cover) - cover) < 1e-9);
  assert.equal(gl.iceShare(0.96), 1);
  let last = 0;
  for (let cover = 0; cover <= 1; cover += 0.01) {
    assert.ok(gl.iceShare(cover) >= last - 1e-9);
    last = gl.iceShare(cover);
  }
  assert.deepEqual([gl.iceFar(1), gl.iceFar(45), gl.iceFar(140), gl.iceFar(1000)], [0, 0, 1, 1]);
});

test('the sheet and all seas have one open water', () => {
  for (const m of [sheet(), water(), createWaterMaterial(null, null, 1)]) {
    const { fragmentShader } = m;
    assert.ok(fragmentShader.includes(OPEN_SEA_GLSL));
    assert.doesNotMatch(fragmentShader.replaceAll(OPEN_SEA_GLSL, ''), /0\.05, 0\.20, 0\.38|\b3\.4\b/);
  }
});

test('the shader is compiled ahead, once for each world', () => {
  const { scene, ice, mesh } = newScenery();
  const compiled = [];
  const renderer = { compile: (...given) => compiled.push(given) };
  ice.warmUp(renderer, 'camera');
  ice.warmUp(renderer, 'camera');
  assert.deepEqual(compiled, [[mesh(), 'camera', scene]]);
  ice.dispose();
  ice.warmUp(renderer, 'camera');
  assert.equal(compiled.length, 2);
});
