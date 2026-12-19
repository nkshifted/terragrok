"""The GLO-90 reader, and what closeup_pieces still reads from the old Copernicus blend (terragrok-8xn).

`copernicus90_tile` reads a GLO-90 tile (cached under out/earth_cache/copernicus/90m/) and
`FINE_BELOW_M` says where a footprint reads GLO-30 and where GLO-90. The rest (`load_boxes`,
`BOX_BLEND_DEG`, `FAKE_TEST_REACH_DEG`, `quantised`, `QUANT_M`) is kept only for the close-up
pieces cutter's old cutters, and goes with them.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

import earth_dateline as edl
from earth_dateline import TileReader

# Where the footprint is under this many metres across, GLO-30 is read; otherwise GLO-90
FINE_BELOW_M = 50.0
# Heights are rounded to this many metres (as the JavaScript reader will see them)
QUANT_M = 0.25
# Quantised heights beyond this are refused (they would not survive the 16-bit encoding)
QUANT_MAX_M = 8191.75
# Outside a bad box the blend ramped to 0 over this many degrees
BOX_BLEND_DEG = 0.05
# The sea's fake-land test: blocks FAKE_BLOCK_PX across, a rim of FAKE_RIM_PX round them, read at
# zoom 6 of the Web Mercator world (256 * 2**6 pixels round)
FAKE_BLOCK_PX = 5
FAKE_RIM_PX = 1
# How far beyond a position that test read GLO-90 (degrees, at most)
FAKE_TEST_REACH_DEG = (2 * (FAKE_BLOCK_PX // 2) + FAKE_RIM_PX + 1) * 360.0 / (256 * 2**6)

Box = tuple[float, float, float, float]  # west, south, east, north

DEFECTS_PATH = Path(__file__).resolve().parent / "source_defects.json"
COP90_URL = "https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"
COP90_DIR = edl.CACHE_DIR / "copernicus" / "90m"


def load_boxes(path: Path = DEFECTS_PATH) -> list[Box]:
    """The bad boxes (west, south, east, north) from the committed list; a missing file is empty."""
    if not path.exists():
        return []
    rows = json.loads(path.read_text())
    return [(float(r["west"]), float(r["south"]), float(r["east"]), float(r["north"])) for r in rows]


def copernicus90_tile(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
    """A GLO-90 tile's heights (metres, nodata as 0; read-only) and transform, or None where there
    is none. Cached on disk in out/earth_cache/copernicus/90m/, and in memory as GLO-30 is."""
    name = edl.copernicus_name(lat_floor, lon_floor).replace("_COG_10_", "_COG_30_")
    dest = COP90_DIR / f"{name}.tif"
    if not edl._fetch(COP90_URL.format(name=name), dest):
        return None
    return edl._read_tile(str(dest))


@lru_cache(maxsize=8)
def quantised(reader: TileReader) -> TileReader:
    """`reader` with heights rounded to QUANT_M: float32(round(h / QUANT_M) * QUANT_M), read-only,
    cached per tile like `earth_dateline._read_tile`. np.round rounds half to even (0.125 -> 0.0,
    0.375 -> 0.5): a JavaScript port must do the same, as Math.round rounds half up. A rounded height beyond +-QUANT_MAX_M raises
    ValueError. Calling `quantised` twice with the same reader gives the same wrapper (and cache)."""

    @lru_cache(maxsize=edl.TILE_CACHE_SIZE)
    def read(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
        got = reader(lat_floor, lon_floor)
        if got is None:
            return None
        heights, transform = got
        q = np.float32(np.round(np.asarray(heights, dtype=np.float64) / QUANT_M) * QUANT_M)
        if q.size and (float(q.max()) > QUANT_MAX_M or float(q.min()) < -QUANT_MAX_M):
            raise ValueError(f"tile {lat_floor},{lon_floor} has heights beyond +-{QUANT_MAX_M} m")
        q.setflags(write=False)
        return q, transform

    return read
