// A small PNG decoder for the Terrarium elevation tiles. The browser's own decoding (a canvas read
// back with getImageData) can be altered by Firefox's fingerprinting protection or by colour
// management, which would nudge the height bytes; this reads the file's bytes directly, as the
// Python bake does. Non-interlaced, 8-bit greyscale-free colour only: RGB (2) and RGBA (6), which
// is what Terrarium tiles are. Anything else throws. No DOM here: runs under node for the tests.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * @param {Uint8Array|ArrayBuffer} input PNG file bytes
 * @returns {Promise<{width: number, height: number, channels: 3|4, pixels: Uint8Array}>} pixels are
 *   row by row, `channels` bytes each, exactly as stored in the file (no gamma, no colour conversion)
 */
export async function decodePng(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 8 || SIGNATURE.some((b, i) => buf[i] !== b)) throw new Error('not a PNG file');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8, width = 0, height = 0, channels = 0, sawEnd = false;
  const idat = [];
  while (pos + 12 <= buf.length && !sawEnd) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    if (pos + 12 + len > buf.length) throw new Error('PNG is truncated');
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const depth = body[8], colour = body[9], interlace = body[12];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
        throw new Error(`unsupported PNG (bit depth ${depth}, colour type ${colour}, interlace ${interlace}): need 8-bit RGB or RGBA`);
      }
      channels = colour === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      sawEnd = true;
    }
    pos += 12 + len;
  }
  if (!channels || !idat.length) throw new Error('PNG is truncated or has no image data');
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of idat) {
    joined.set(c, at);
    at += c.length;
  }
  const raw = await inflate(joined);
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error('PNG image data is truncated');
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride;
    if (filter > 4) throw new Error(`PNG row ${y} has an unknown filter type ${filter}`);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? pixels[row + i - channels] : 0;
      const b = y ? pixels[row - stride + i] : 0;
      const c = y && i >= channels ? pixels[row - stride + i - channels] : 0;
      let p;
      if (filter === 0) p = 0;
      else if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[row + i] = (raw[src + i] + p) & 255;
    }
  }
  return { width, height, channels, pixels };
}

/** A Terrarium PNG to metres (r*256 + g + b/256 - 32768), Float32 as the Python bake holds them. */
export async function decodeTerrariumPng(input, size = 256) {
  const { width, height, channels, pixels } = await decodePng(input);
  if (width !== size || height !== size) throw new Error(`Terrarium tile is ${width}x${height}, expected ${size}x${size}`);
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) {
    out[i] = pixels[i * channels] * 256 + pixels[i * channels + 1] + pixels[i * channels + 2] / 256 - 32768;
  }
  return out;
}
