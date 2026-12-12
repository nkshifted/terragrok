import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';

import { fetchTerrariumTile } from '../src/closeupBake/elevation.js';
import { decodePng, decodeTerrariumPng } from '../src/closeupBake/png.js';

const dir = new URL('./fixtures/png/', import.meta.url);
const reference = JSON.parse(await readFile(new URL('reference.json', dir), 'utf8'));

test('real cached Terrarium tiles decode to the same RGB bytes as PIL', async () => {
  for (const [name, ref] of Object.entries(reference)) {
    const png = await readFile(new URL(`${name}.png`, dir));
    const { width, height, channels, pixels } = await decodePng(png);
    assert.deepEqual([width, height, channels], [ref.width, ref.height, ref.channels]);
    assert.equal(createHash('sha256').update(pixels).digest('hex'), ref.rgbSha256, name);
    const metres = await decodeTerrariumPng(png);
    assert.equal(metres[0], pixels[0] * 256 + pixels[1] + pixels[2] / 256 - 32768);
  }
});

// A PNG writer that applies a chosen filter to every row (the test reference for the decoder)
function crc32(bytes) {
  let c, crc = 0xffffffff;
  for (const b of bytes) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
const chunk = (type, body) => {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(body).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
};
function encode(w, h, channels, pixels, filterOf, { depth = 8, interlace = 0 } = {}) {
  const colour = channels === 3 ? 2 : channels === 4 ? 6 : 0;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth; ihdr[9] = colour; ihdr[12] = interlace;
  const stride = w * channels, rows = [];
  for (let y = 0; y < h; y++) {
    const f = filterOf(y), row = Buffer.alloc(stride + 1);
    row[0] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? pixels[y * stride + i - channels] : 0;
      const b = y ? pixels[(y - 1) * stride + i] : 0;
      const c = y && i >= channels ? pixels[(y - 1) * stride + i - channels] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[1 + i] = (pixels[y * stride + i] - p) & 255;
    }
    rows.push(row);
  }
  const z = deflateSync(Buffer.concat(rows));
  const half = Math.floor(z.length / 2); // two IDAT chunks: they must be joined
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', z.subarray(0, half)), chunk('IDAT', z.subarray(half)), chunk('IEND', []),
  ]);
}
const noise = (n, seed = 7) => {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
};

for (const channels of [3, 4]) {
  test(`every PNG filter type (0-4) round-trips, ${channels} channels`, async () => {
    const w = 13, h = 10, pixels = noise(w * h * channels);
    for (const f of [0, 1, 2, 3, 4]) {
      const out = await decodePng(encode(w, h, channels, pixels, () => f));
      assert.deepEqual([out.width, out.height, out.channels], [w, h, channels]);
      assert.deepEqual(out.pixels, pixels, `filter ${f}`);
    }
    const mixed = await decodePng(encode(w, h, channels, pixels, (y) => y % 5));
    assert.deepEqual(mixed.pixels, pixels);
  });
}

test('unsupported PNGs and non-PNGs throw clearly', async () => {
  const px = noise(4 * 4 * 3);
  await assert.rejects(decodePng(encode(4, 4, 3, px, () => 0, { depth: 16 })), /unsupported PNG/);
  await assert.rejects(decodePng(encode(4, 4, 3, px, () => 0, { interlace: 1 })), /unsupported PNG/);
  await assert.rejects(decodePng(encode(4, 4, 1, noise(16), () => 0)), /unsupported PNG/);
  await assert.rejects(decodePng(new TextEncoder().encode('<html>oops</html>')), /not a PNG/);
  await assert.rejects(decodePng(encode(4, 4, 3, px, () => 0).subarray(0, 40)), /truncated/);
  await assert.rejects(decodeTerrariumPng(encode(4, 4, 3, px, () => 0)), /expected 256x256/);
});

test('fetchTerrariumTile decodes the response bytes, and retries a bad one', async () => {
  const png = await readFile(new URL('terrarium_9_161_174.png', dir));
  const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
  let calls = 0;
  globalThis.setTimeout = (fn) => realTimeout(fn, 0);
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return new Response('<html>', { status: 200 });
    return new Response(png, { status: 200 });
  };
  try {
    const tile = await fetchTerrariumTile(9, 161, 174);
    assert.equal(tile.length, 256 * 256);
    assert.equal(calls, 2);
    calls = -10;
    globalThis.fetch = async () => new Response('no', { status: 503 });
    await assert.rejects(fetchTerrariumTile(9, 161, 174), /could not be fetched/);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realTimeout;
  }
});
