// Loader for the fixtures experiments/closeup_fixtures.py writes into fixtures/closeup/.
import { readFileSync } from 'node:fs';

const TYPED = {
  float32: Float32Array, float64: Float64Array, uint8: Uint8Array, int8: Int8Array,
  uint16: Uint16Array, int16: Int16Array, uint32: Uint32Array, int32: Int32Array,
};

const isEncoded = (v) => v && typeof v === 'object' && typeof v.b64 === 'string' && typeof v.dtype === 'string' && Array.isArray(v.shape);

function decodeArray(v) {
  const Type = TYPED[v.dtype];
  if (!Type) throw new Error(`fixture: unsupported dtype ${v.dtype}`);
  const bytes = Buffer.from(v.b64, 'base64');
  // Copy into a fresh buffer: Buffer's pool offset is not aligned for typed arrays
  const out = new Type(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  out.shape = v.shape;
  return out;
}

/** Reads fixtures/closeup/<name>.json; every {dtype, shape, b64} value becomes a typed array with a .shape. */
export function loadFixture(name) {
  const raw = JSON.parse(readFileSync(new URL(`./fixtures/closeup/${name}.json`, import.meta.url), 'utf8'));
  const walk = (v) => {
    if (isEncoded(v)) return decodeArray(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(raw);
}
