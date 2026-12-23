// main.js needs a page and a GPU, so no test runs it. These read its source instead: the ground, the
// props and the stream must each be handed the mapped ice (iceLayer.js), or the page draws without it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The source of one of main.js's functions, without its // comments. */
function source(name) {
  const [found] = main.match(new RegExp(`^(async )?function ${name}\\([\\s\\S]*?^}`, 'm')) ?? [];
  assert.ok(found, `main.js has no function ${name}`);
  return found;
}

/** The first argument, an object, of each call of `fn` in `code`. */
const objectsGivenTo = (fn, code) => [...code.matchAll(new RegExp(`${fn}\\(\\s*\\{([\\s\\S]*?)\\n\\s*\\}`, 'g'))].map((m) => m[1]);

test('an ice layer gets a texture of its own size, and one of a single cell none', () => {
  const made = [];
  const THREE = { RedFormat: 'red', UnsignedByteType: 'byte' };
  const makeAtlasTexture = (...args) => made.push(args) && 'texture';
  const make = new Function('THREE', 'makeAtlasTexture', `${source('makeIceTexture')}; return makeIceTexture;`)(THREE, makeAtlasTexture);
  const data = Uint8Array.of(1, 255, 128, 1);
  assert.equal(make({ data, n: 2 }), 'texture');
  assert.deepEqual(made, [[data, 2, 'red', 'byte', true]]);
  assert.equal(make({ data: Uint8Array.of(1), n: 1 }), null);
  assert.equal(made.length, 1);
});

test("the stitched ground and its grass draw the atlas's ice", () => {
  const code = source('rebuildChart');
  assert.match(code, /if \(!atlas\.ice\) \{\s*iceTex\?\.dispose\(\);\s*iceTex = null;\s*\} else if \(iceTex\) replaceTextureData\(iceTex, atlas\.ice\);\s*else iceTex = makeIceTexture\(\{ data: atlas\.ice, n: W \}\);/);
  assert.match(code, /\btu = terrainMat\.uniforms;/);
  assert.match(code, /\btu\.uIceLayer\.value = iceTex \?\? oneCellIceTexture\(\);/);
  assert.match(code, /\bgu\.uIceLayer\.value = tu\.uIceLayer\.value;/);
});

test("a far tile's ground and trees have its ice", () => {
  const code = source('rebuildFarTiles');
  assert.match(code, /\biTex = makeIceTexture\(e\.ice\);/);
  assert.match(code, /\bmat\.uniforms\.uIceLayer\.value = iTex \?\? oneCellIceTexture\(e\.ice\.data\[0\]\);/);
  const props = objectsGivenTo('buildWorldProps', code);
  assert.equal(props.length, 1);
  assert.match(props[0], /\bice: e\.ice,/);
});

test("the trees near the player have their tile's ice", () => {
  const props = objectsGivenTo('buildWorldProps', main).filter((given) => given.includes('e.slot.'));
  assert.equal(props.length, 1);
  assert.match(props[0], /\bice: e\.slot\.ice,/);
});

test("the home tile's ice is read, drawn, and given to the props and the stream", () => {
  assert.match(source('fetchWorldData'), /\{ heights, masks, climate, ice \}[^;]*= await Promise\.all\(fetches\);\s*return \{[^}]*\bice: tileIce\(meta, ice\)/);
  const code = source('installWorld');
  assert.match(code, /const \{[^}]*\bice\b[^}]*\} = data;/);
  assert.match(code, /\bworld = \{[^}]*\bice\b[^}]*\};/); // buildWorldProps(world) and sampleIceCode read it
  assert.match(code, /\biceTex = makeIceTexture\(ice\);\s*terrainMat\.uniforms\.uIceLayer\.value = iceTex \?\? oneCellIceTexture\(ice\.data\[0\]\);/);
  assert.match(code, /\bgrassObj\.material\.uniforms\.uIceLayer\.value = terrainMat\.uniforms\.uIceLayer\.value;/);
  assert.match(code, /\btileStream\.start\(meta, \{[^}]*\bice\b[^}]*\}\);/);
});

test("a map switch brings the new home tile's ice", () => {
  assert.match(main, /const \{ heights, masks, climate, ice \} = data;\s*const home = \{[^}]*\bice\b[^}]*\};/);
  assert.match(main, /const \{[^}]*\bice\b[^}]*\} = data;\s*world = \{[^}]*\brock: swap\.rock, ice\b[^}]*\};/);
});

test("every file of the home tile is checked with the server, not taken from the browser's cache", () => {
  const fetches = [...source('fetchWorldData').matchAll(/\bfetch\(.*/g)].map(([line]) => line);
  assert.equal(fetches.length, 3); // the JSON files, the rasters, the rock
  for (const line of fetches) assert.match(line, /, \{ cache: 'no-cache' \}\)/);
});

test('a rebuild draws the far ground that was on screen at once, so a move leaves no holes', () => {
  assert.match(source('rebuildChart'), /\brebuildFarTiles\(farLimit, shown\);/);
  assert.match(source('rebuildFarTiles'), /disposeFar\(d\);\s*farDecor\.delete\(key\);\s*shown\?\.add\(key\);/);
  assert.match(main, /\brebuildChart\(swap\.stitched, swap\.win, \{[^}]*\bnewMap: true\b[^}]*\}\);/);
});
