"""Cut GEBCO 2026's sea depth into chunks for a browser to fetch, with the land cells filled from the nearest sea.

A browser cannot read GEBCO's OPeNDAP server, and a map or close-up that blends depth across a coast
needs a depth under the land too, so the cutter fills every land cell with the depth of its nearest
sea cell (up to FILL_CELLS away; beyond that, "missing"). One set, under --out:

    uv run --extra diffusion --with netCDF4 python experiments/depth_pieces.py --out out/closeup_pieces [--bands A,B]

(--bands is inclusive band numbers; band b holds rows b * 2048 onward, north first.) The index is
<out>/depth/index.json:

    {"chunk": 256, "rows": 43200, "cols": 86400, "west": -180.0, "north": 90.0, "step": 360 / cols, "missing": -1,
     "bandRows": 2048, "bands": [band numbers cut], "chunks": [k, ...], "bytes": [size of chunk k's file, ...]}

The grid is GEBCO's 15 arc-second grid, north first: cell (r, c) is centred at lon -180 + (c + 0.5) * step,
lat 90 - (r + 0.5) * step. A chunk k = chunkRow * ceil(cols / chunk) + chunkCol not in "chunks" is entirely
"missing" (such chunks are not written); the last chunk row and column are short where chunk does not divide.

  <out>/depth/<chunkRow>_<chunkCol>.binz   gzip (level 9, no timestamp) of the chunk's h x w int16 metres,
                                           little-endian, as two byte planes (all low bytes, then all high bytes)

A value of -1 means missing: a land cell with no sea within reach (and a sea cell at exactly -1 m, which
is no different). Every other value is a depth (at or below -2 m) or the depth of the nearest sea.

Resumable: each finished band writes <out>/depth/.bands/<b>.json with its chunk keys and sizes; a band
with that file is skipped, and the index is rebuilt from all the band files, so batches add up.
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import sys
import time
from collections.abc import Callable
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import closeup_pieces as cp

ROWS = 43200
COLS = 86400
STEP_DEG = 1 / 240
CHUNK = 256  # cells
FILL_CELLS = 64  # how far land takes the depth of the nearest sea
SEA_CEILING_M = -1  # a cell at or below this is sea; 0 is land
BAND_ROWS = 2048  # rows filled and cut at a time (a multiple of CHUNK)
GEBCO_URL = "https://dap.ceda.ac.uk/thredds/dodsC/bodc/gebco/global/gebco_2026/ice_surface_elevation/netcdf/GEBCO_2026.nc"
READ_BLOCK_ROWS = 256  # rows asked of the server per request
READ_TRIES = 5

Reader = Callable[[int, int], np.ndarray]


def fill_land(z: np.ndarray, reach: int = FILL_CELLS) -> np.ndarray:
    """int16 copy of `z` where every cell above SEA_CEILING_M takes the value of its nearest cell at or below it
    (straight-line distance in cells) when that is no more than `reach` away, else SEA_CEILING_M. Sea is unchanged."""
    from scipy import ndimage

    land = z > SEA_CEILING_M
    out = np.where(land, SEA_CEILING_M, z).astype(np.int16)
    if not land.any() or land.all():
        return out
    dist, (ri, ci) = ndimage.distance_transform_edt(land, return_distances=True, return_indices=True)
    take = land & (dist <= reach)
    out[take] = z[ri[take], ci[take]]
    return out


def filled_band(read: Reader, r0: int, r1: int, rows: int = ROWS, cols: int = COLS, reach: int = FILL_CELLS) -> np.ndarray:
    """Rows r0..r1-1 of the whole filled grid, reading only what the fill can see: `reach` rows beyond each side
    (not past the poles) and `reach` columns wrapped round each end, since longitude is a circle."""
    lo, hi = max(0, r0 - reach), min(rows, r1 + reach)
    raw = np.asarray(read(lo, hi), dtype=np.int16)
    if raw.shape != (hi - lo, cols):
        raise ValueError(f"read({lo}, {hi}) gave {raw.shape}, wanted {(hi - lo, cols)}")
    wrapped = np.concatenate([raw[:, cols - reach :], raw, raw[:, :reach]], axis=1)
    return fill_land(wrapped, reach)[r0 - lo : r1 - lo, reach : reach + cols]


def gebco_reader() -> Reader:
    """`read(a, b)`: GEBCO 2026's raw rows a..b-1, north first, int16, over OPeNDAP in blocks of READ_BLOCK_ROWS rows
    (a failed request is tried again a few times). GEBCO's own rows run south to north, so they are flipped."""
    import netCDF4

    ds = netCDF4.Dataset(GEBCO_URL)
    var = ds["elevation"]
    n = var.shape[0]

    def read(a: int, b: int) -> np.ndarray:
        parts = []
        for s in range(a, b, READ_BLOCK_ROWS):
            e = min(b, s + READ_BLOCK_ROWS)
            for attempt in range(READ_TRIES):
                try:
                    block = np.asarray(var[n - e : n - s, :].data, dtype=np.int16)
                    break
                except Exception as err:  # the server drops requests now and then
                    if attempt == READ_TRIES - 1:
                        raise
                    print(f"  read rows {s}..{e} failed ({err}); trying again", flush=True)
                    time.sleep(2 * (attempt + 1))
            parts.append(block[::-1])
        return np.concatenate(parts, axis=0)

    return read


def pack_depth_chunk(block: np.ndarray) -> bytes | None:
    """One chunk's file (see the docstring), or None when every cell is missing (-1)."""
    if (block == SEA_CEILING_M).all():
        return None
    stored = np.ascontiguousarray(block, dtype="<i2")
    return cp.gzip_piece(np.ascontiguousarray(stored.reshape(-1).view(np.uint8).reshape(-1, 2).T).tobytes())


def unpack_depth_chunk(blob: bytes, h: int, w: int) -> np.ndarray:
    """The h x w int16 chunk of a chunk file."""
    planes = np.frombuffer(gzip.decompress(blob), dtype=np.uint8).reshape(2, h * w)
    return np.ascontiguousarray(planes.T).view("<i2").reshape(h, w).astype(np.int16)


def _write_index(folder: Path, bands_dir: Path, rows: int, cols: int, chunk: int, band_rows: int) -> dict:
    bands, keys, sizes = [], [], []
    for path in sorted(bands_dir.glob("*.json"), key=lambda p: int(p.stem)):
        entry = json.loads(path.read_text())
        bands.append(int(path.stem))
        keys += entry["chunks"]
        sizes += entry["bytes"]
    index = {
        "chunk": chunk, "rows": rows, "cols": cols, "west": -180.0, "north": 90.0, "step": 360 / cols, "missing": SEA_CEILING_M,
        "bandRows": band_rows, "bands": bands, "chunks": keys, "bytes": sizes,
    }
    (folder / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    return index


def cut_depth(
    out_dir: Path,
    read: Reader | None = None,
    bands: range | None = None,
    rows: int = ROWS,
    cols: int = COLS,
    chunk: int = CHUNK,
    band_rows: int = BAND_ROWS,
    reach: int = FILL_CELLS,
) -> dict:
    """Cuts the bands of `bands` (default all) into out_dir/depth and rewrites its index.json (see the docstring); returns
    the index. `read(a, b)` is gebco_reader() when None. A band with a file in .bands/ is not read again."""
    if band_rows % chunk:
        raise ValueError("band_rows must be a multiple of chunk")
    folder = out_dir / "depth"
    bands_dir = folder / ".bands"
    bands_dir.mkdir(parents=True, exist_ok=True)
    n_cols = -(-cols // chunk)
    for b in range(-(-rows // band_rows)) if bands is None else bands:
        band_path = bands_dir / f"{b}.json"
        if band_path.exists():
            continue
        free = shutil.disk_usage(out_dir).free
        if free < cp.MIN_FREE_BYTES:
            raise SystemExit(f"stopping: {free / 1e9:.1f} GB free is under 15 GB; make room and run again (the cut resumes)")
        if read is None:
            read = gebco_reader()
        t0 = time.time()
        r0, r1 = b * band_rows, min(rows, (b + 1) * band_rows)
        band = filled_band(read, r0, r1, rows, cols, reach)
        for cr in range(r0 // chunk, -(-r1 // chunk)):  # a recut must not leave an older cut's chunk where this one has none
            for old in folder.glob(f"{cr}_*.{cp.PIECE_EXT}"):
                old.unlink()
        keys, sizes = [], []
        for a in range(0, r1 - r0, chunk):
            for c in range(0, cols, chunk):
                blob = pack_depth_chunk(band[a : a + chunk, c : c + chunk])
                if blob is None:
                    continue
                cr = (r0 + a) // chunk
                (folder / f"{cr}_{c // chunk}.{cp.PIECE_EXT}").write_bytes(blob)
                keys.append(cr * n_cols + c // chunk)
                sizes.append(len(blob))
        tmp = band_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"chunks": keys, "bytes": sizes}, separators=(",", ":")))
        os.replace(tmp, band_path)
        print(f"  band {b} (rows {r0}..{r1 - 1}): {len(keys)} chunks, {sum(sizes) / 1e6:.2f} MB, {time.time() - t0:.0f} s", flush=True)
    index = _write_index(folder, bands_dir, rows, cols, chunk, band_rows)
    print(f"depth: {len(index['bands'])} bands, {len(index['chunks'])} chunks, {sum(index['bytes']) / 1e6:.1f} MB")
    return index


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=cp.REPO / "out" / "closeup_pieces")
    ap.add_argument("--bands", metavar="A,B", help="only bands A to B (inclusive)")
    args = ap.parse_args()
    bands = None
    if args.bands:
        a, b = (int(x) for x in args.bands.split(","))
        bands = range(a, b + 1)
    cut_depth(args.out, bands=bands)


if __name__ == "__main__":
    main()
