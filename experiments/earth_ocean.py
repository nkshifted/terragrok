"""Which ground below sea level is not sea: the planet's dry basins, worked out once.

Ground lower than the sea is only under it if the sea can reach it. The Qattara Depression,
Chott Melrhir, Death Valley, the Turpan basin and the shores of the Dead Sea and the Caspian
are all below sea level and dry (or hold a lake of their own): higher ground cuts them off.
No tile can know that about itself, so it is decided here for the whole planet, on a coarse
elevation mosaic, and every tile reads the answer by position (`dry_weight`).

A patch of ground at or below zero is a dry basin when it is not part of the ocean and the
river dataset says its water has no way out, or it borders a lake that lies below the sea. Being cut off from the ocean on a coarse mosaic
is not enough: a fjord is too narrow to show at this scale, and so is the Bosporus, so their
water looks cut off too. But HydroRIVERS marks every reach as draining to the sea or into an
inland basin with no outlet (ENDORHEIC), and a hollow below sea level that stays dry is always
the second kind: the Qattara Depression's reaches all are, the streams round a fjord never.

What this leaves as sea, wrongly: land below sea level that drains to the sea by pump and
dike (the Dutch polders, the Fens, the Sacramento delta), and the rock under the Greenland
and Antarctic ice, which the source gives below sea level in places.

    uv run --extra diffusion python experiments/earth_ocean.py        # build and list the basins
"""

from __future__ import annotations

import io
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import merc_to_lonlat  # noqa: E402
from paths import OUT_DIR  # noqa: E402

CACHE_DIR = OUT_DIR / "earth_cache"
ZOOM = 6  # 16384 pixels round the world: 2.4 km at the equator
SIZE = 256 * 2**ZOOM
LAND_REACH_PX = 2  # a cell this near a reach of an inland basin belongs to that basin
LAND_SHARE = 0.5  # a patch is a dry basin when this much of it does
SPREAD_PX = 3  # the answer reaches this far past the low ground the coarse mosaic sees...
SOFTEN_PX = 1.5  # ...and fades out over about this much
DRY_BASINS = CACHE_DIR / "dry_basins.npz"
VERSION = 6

_FIELD: dict | None = None


def _mosaic() -> np.ndarray:
    """The world's elevation at ZOOM, metres, int16."""
    from PIL import Image

    from earth_bake import TERRARIUM_URL, _fetch

    n = 2**ZOOM

    def read(xy: tuple[int, int]) -> np.ndarray:
        x, y = xy
        dest = CACHE_DIR / "terrarium" / str(ZOOM) / str(x) / f"{y}.png"
        _fetch(TERRARIUM_URL.format(z=ZOOM, x=x, y=y), dest)
        rgb = np.asarray(Image.open(io.BytesIO(dest.read_bytes())).convert("RGB")).astype(np.float32)
        return np.clip(rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0, -32000, 32000).astype(np.int16)

    out = np.zeros((SIZE, SIZE), dtype=np.int16)
    for y in range(n):
        with ThreadPoolExecutor(max_workers=16) as pool:
            row = list(pool.map(read, [(x, y) for x in range(n)]))
        out[y * 256 : (y + 1) * 256] = np.hstack(row)
    return out


LOW_LAKE_M = -10.0  # a lake this far below sea level is not a lagoon


def _lakes_raster() -> tuple[np.ndarray, np.ndarray]:
    """(True where HydroLAKES has a lake, True where it has one below LOW_LAKE_M), at the
    mosaic's size. A lake's bed is below its surface, not below the sea: the Caspian's must
    not make its shores a sea."""
    from PIL import Image, ImageDraw

    from earth_hydro import load_lakes

    lakes = load_lakes()
    img = Image.new("L", (SIZE, SIZE), 0)
    draw = ImageDraw.Draw(img)
    low_img = Image.new("L", (SIZE, SIZE), 0)
    low_draw = ImageDraw.Draw(low_img)
    for r in range(len(lakes["bbox"])):
        if r > 0 and lakes["ring_lake"][r - 1] == lakes["ring_lake"][r]:
            continue
        ll = lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64)
        u = (ll[:, 0] + 180.0) / 360.0
        lat = np.radians(np.clip(ll[:, 1], -85.0, 85.0))
        v = 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)
        poly = [(float(a) * SIZE, float(b) * SIZE) for a, b in zip(u, v)]
        draw.polygon(poly, fill=255)
        if float(lakes["elev"][lakes["ring_lake"][r]]) <= LOW_LAKE_M:
            low_draw.polygon(poly, fill=255, outline=255)
    return np.asarray(img) > 0, np.asarray(low_img) > 0


def _river_land() -> np.ndarray:
    """True in the mosaic's cells that hold a vertex of a HydroRIVERS reach in an inland basin
    with no outlet. Read from the whole dataset once (two minutes) and cached."""
    cache = CACHE_DIR / "hydro" / f"inland_basin_z{ZOOM}.npz"
    if cache.exists():
        with np.load(cache) as z:
            return np.unpackbits(z["bits"]).reshape(SIZE, SIZE).astype(bool)
    import shapefile

    from earth_hydro import HYDRO_DIR, ensure_data

    ensure_data()
    land = np.zeros((SIZE, SIZE), dtype=bool)
    for shp in sorted(HYDRO_DIR.glob("HydroRIVERS_*/*.shp")):
        chunk: list[np.ndarray] = []
        for sr in shapefile.Reader(str(shp)).iterShapeRecords(fields=["ENDORHEIC"]):
            if not sr.record["ENDORHEIC"]:
                continue
            chunk.append(np.asarray(sr.shape.points, dtype=np.float32))
            if len(chunk) == 200_000:
                _mark(land, np.concatenate(chunk))
                chunk = []
        if chunk:
            _mark(land, np.concatenate(chunk))
    np.savez_compressed(cache, bits=np.packbits(land))
    return land


def _mark(land: np.ndarray, ll: np.ndarray) -> None:
    lat = np.radians(np.clip(ll[:, 1].astype(np.float64), -85.0, 85.0))
    px = np.clip(((ll[:, 0].astype(np.float64) + 180.0) / 360.0 * SIZE).astype(np.int64), 0, SIZE - 1)
    py = np.clip(((0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)) * SIZE).astype(np.int64), 0, SIZE - 1)
    land[py, px] = True


def build() -> dict:
    """Find the dry basins and save how strongly each coarse cell belongs to one (0..255)."""
    from scipy.ndimage import binary_dilation, gaussian_filter, label, mean, minimum

    elev = _mosaic()
    # At or below zero: fjords and inlets are a flat 0 in the source
    lake, low_lake = _lakes_raster()
    low = (elev <= 0) & ~lake
    lab, count = label(low, structure=np.ones((3, 3), dtype=bool))
    sizes = np.bincount(lab.ravel(), minlength=count + 1)
    sizes[0] = 0
    deepest = np.asarray(minimum(elev, lab, index=np.arange(count + 1)))
    mapped = binary_dilation(_river_land(), structure=np.ones((3, 3), dtype=bool), iterations=LAND_REACH_PX)
    share = np.asarray(mean(mapped.astype(np.float32), lab, index=np.arange(count + 1)))
    dry_ids = share >= LAND_SHARE
    # ...and the low ground round a lake that itself lies below the sea (the dataset treats the
    # Caspian as a sea, so its basin is not marked inland: but its shores are 28 m down and dry)
    beside = binary_dilation(low_lake, structure=np.ones((3, 3), dtype=bool), iterations=2)
    dry_ids[np.unique(lab[beside])] = True
    dry_ids[0] = False
    dry_ids[int(sizes.argmax())] = False  # the ocean
    dry = dry_ids[lab]

    spread = binary_dilation(dry, structure=np.ones((3, 3), dtype=bool), iterations=SPREAD_PX)
    rows = np.nonzero(spread.any(axis=1))[0]
    weight = np.zeros((SIZE, SIZE), dtype=np.uint8)
    if len(rows):
        # Blur only the band of rows that has any (the whole mosaic at once is a gigabyte of floats)
        a, b = max(int(rows[0]) - 8, 0), min(int(rows[-1]) + 9, SIZE)
        weight[a:b] = np.clip(gaussian_filter(spread[a:b].astype(np.float32), sigma=SOFTEN_PX) * 255.0, 0, 255).astype(np.uint8)
    rr, cc = np.nonzero(weight)

    # The basins themselves, for a look at what was found
    found = []
    for i in np.nonzero(dry_ids)[0]:
        if sizes[i] < 40:
            continue
        ys, xs = np.nonzero(lab == i) if sizes[i] < 4000 else (None, None)
        if ys is None:
            where = np.argwhere(lab == i)
            ys, xs = where[:, 0], where[:, 1]
        lon, lat = merc_to_lonlat((xs.mean() + 0.5) / SIZE, (ys.mean() + 0.5) / SIZE)
        found.append((int(sizes[i]), int(deepest[i]), round(lat, 2), round(lon, 2)))
    found.sort(reverse=True)

    # How far each lake lies in a dry basin (the mean over its shore): a lake below sea level
    # there keeps its own level; one on the coast is a lagoon at the sea's
    from earth_hydro import load_lakes

    lakes = load_lakes()
    ll = lakes["xy"].astype(np.float64)
    lat = np.radians(np.clip(ll[:, 1], -85.0, 85.0))
    px = np.clip(((ll[:, 0] + 180.0) / 360.0 * SIZE).astype(np.int64), 0, SIZE - 1)
    py = np.clip(((0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)) * SIZE).astype(np.int64), 0, SIZE - 1)
    at_vertex = weight[py, px].astype(np.float64) / 255.0
    ring_mean = np.add.reduceat(at_vertex, lakes["off"][:-1]) / np.maximum(np.diff(lakes["off"]), 1)
    ring_lake = lakes["ring_lake"]
    shore = np.concatenate([[True], ring_lake[1:] != ring_lake[:-1]])
    lake_dry = np.zeros(len(lakes["elev"]), dtype=np.float32)
    lake_dry[ring_lake[shore]] = ring_mean[shore]

    out = {
        "lake_dry": lake_dry,
        "rows": rr.astype(np.uint16),
        "cols": cc.astype(np.uint16),
        "weight": weight[rr, cc],
        "version": np.array([VERSION, ZOOM, LAND_REACH_PX, SPREAD_PX], dtype=np.int32),
        "basins": np.array(found, dtype=np.float64).reshape(-1, 4),
    }
    DRY_BASINS.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(DRY_BASINS, **out)
    return out


def load() -> dict:
    global _FIELD
    if _FIELD is None:
        if DRY_BASINS.exists():
            with np.load(DRY_BASINS) as z:
                _FIELD = {k: z[k] for k in z.files}
            if int(_FIELD["version"][0]) != VERSION:
                _FIELD = None
        if _FIELD is None:
            _FIELD = build()
        # Rows are sorted (np.nonzero): find a band of them by bisection
        _FIELD["row_start"] = np.searchsorted(_FIELD["rows"], np.arange(SIZE + 1))
    return _FIELD


def lake_dry_weight(lake: int) -> float:
    """How far lake `lake` (its index in earth_hydro.load_lakes) lies in a dry basin, 0..1."""
    return float(load()["lake_dry"][lake])


def dry_weight(u: np.ndarray, v: np.ndarray) -> np.ndarray | None:
    """How strongly each point of the grid u (columns) x v (rows), Mercator 0..1, lies in a dry
    basin: 0..1, or None when none of it does. A function of position alone, so two tiles get
    the same answer for a pixel they share."""
    from scipy.ndimage import map_coordinates

    f = load()
    x, y = u * SIZE - 0.5, v * SIZE - 0.5
    r0, r1 = int(np.floor(y.min())) - 1, int(np.ceil(y.max())) + 2
    c0, c1 = int(np.floor(x.min())) - 1, int(np.ceil(x.max())) + 2
    a, b = f["row_start"][max(r0, 0)], f["row_start"][min(max(r1, 0), SIZE)]
    cols = f["cols"][a:b].astype(np.int64)
    keep = (cols >= c0) & (cols < c1)
    if not keep.any():
        return None
    win = np.zeros((r1 - r0, c1 - c0), dtype=np.float32)
    win[f["rows"][a:b][keep].astype(np.int64) - r0, cols[keep] - c0] = f["weight"][a:b][keep] / 255.0
    yy, xx = np.meshgrid(y - r0, x - c0, indexing="ij")
    return map_coordinates(win, [yy, xx], order=1, mode="constant").astype(np.float32)


if __name__ == "__main__":
    DRY_BASINS.unlink(missing_ok=True)
    field = build()
    print(f"{len(field['weight'])} coarse cells lie in or beside a dry basin; the basins of 40 cells and more:")
    for cells, deepest_m, lat, lon in field["basins"]:
        print(f"  {int(cells):6d} cells (about {int(cells) * 6:7d} km2 at the equator), lowest {int(deepest_m):5d} m, at {lat:7.2f}, {lon:8.2f}")
