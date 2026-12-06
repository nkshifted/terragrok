"""What the ice-sheet model says about a place, read by position alone.

BedMachine (NSIDC-0645 Greenland v7 at 150 m, NSIDC-0756 Antarctica v4 at 500 m) gives, on a
polar stereographic grid, the class of every cell (ocean, free land, grounded ice, floating ice,
Lake Vostok), the ice surface and the rock bed. Every tile reads it here by lon/lat (`ice_at_lonlat`)
or by Mercator position (`ice_at`), never by tile, so two tiles get the same answer for a pixel
they share. Reads are bilinear on class indicators and heights, so an edge is a straight line
between cell centres and not a stair of 150-500 m steps.

`cover` says how far BedMachine speaks for a point: inside a grid, on a cell with a surface. It
fades to 0 over one cell past the grid's edge or a hole. `ice`, `floating` and `ocean` are
fractions of the ground already multiplied by `cover`.

    uv run python experiments/earth_ice.py        # build the cache and check a few places
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from paths import OUT_DIR  # noqa: E402

CACHE_DIR = OUT_DIR / "earth_cache"
BEDMACHINE_DIR = CACHE_DIR / "bedmachine"
ICE_CACHE = CACHE_DIR / "ice" / "bedmachine_v1.npz"
FILES = (
    ("EPSG:3413", "BedMachineGreenland-*.nc", "NSIDC-0645 (BedMachine Greenland, v7)"),
    ("EPSG:3031", "*BedMachineAntarctica*.nc", "NSIDC-0756 (BedMachine Antarctica, v4)"),
)

MASK_OCEAN = 0
MASK_FREE_LAND = 1
MASK_GROUNDED = 2
MASK_FLOATING = 3
MASK_VOSTOK = 4  # Antarctica only: counts as grounded ice
NO_DATA = -9999.0
CHUNK_ROWS = 512
ICE_MIN_M = 1.0  # ice and BedMachine land stand at least this far above the sea
OCEAN_MIN_DEPTH_M = 40.0  # sea the source calls land is at least this deep

_GRIDS: list[IceGrid] | None = None


@dataclass(frozen=True)
class IceGrid:
    """One BedMachine grid. Sample (r, c) sits at (x0 + c*dx, y0 + r*dy) in `crs`; dy may be negative.
    `surface` and `bed` are metres, NaN where there is no data (float16 is fine: see `load_grids`)."""

    crs: str
    x0: float
    y0: float
    dx: float
    dy: float
    mask: np.ndarray
    surface: np.ndarray
    bed: np.ndarray


@dataclass
class IceSample:
    cover: np.ndarray
    ice: np.ndarray
    floating: np.ndarray
    ocean: np.ndarray
    surface_m: np.ndarray
    bed_m: np.ndarray


def _empty(shape: tuple[int, ...]) -> IceSample:
    return IceSample(*(np.zeros(shape, dtype=np.float32) for _ in range(6)))


def _lat_range(grid: IceGrid) -> tuple[float, float]:
    """Latitudes (degrees) a point can have and lie within a cell of the grid: from a lattice over the
    grid's extent, padded by a degree. A polar stereographic grid's latitude changes steadily from
    the pole, so the lattice's extremes are the grid's."""
    from rasterio.warp import transform

    rows, cols = grid.mask.shape
    r, c = np.meshgrid(np.linspace(-1.0, rows, 65), np.linspace(-1.0, cols, 65), indexing="ij")
    _, lat = transform(grid.crs, "EPSG:4326", (grid.x0 + c.ravel() * grid.dx).tolist(), (grid.y0 + r.ravel() * grid.dy).tolist())
    return min(lat) - 1.0, max(lat) + 1.0


def sample_grid(grid: IceGrid, lon: np.ndarray, lat: np.ndarray) -> IceSample:
    """Bilinear read of one grid at points (any shape). Pure: only the window the points touch is read."""
    from rasterio.warp import transform
    from scipy.ndimage import map_coordinates

    lon, lat = np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64)
    out = _empty(lon.shape)
    # Most tiles are nowhere near a polar grid: skip the reprojection of points outside its latitudes
    lat_lo, lat_hi = _lat_range(grid)
    cand = np.nonzero((lat.ravel() >= lat_lo) & (lat.ravel() <= lat_hi))[0]
    if len(cand) == 0:
        return out
    xs, ys = transform("EPSG:4326", grid.crs, lon.ravel()[cand].tolist(), lat.ravel()[cand].tolist())
    r = (np.asarray(ys) - grid.y0) / grid.dy
    c = (np.asarray(xs) - grid.x0) / grid.dx
    rows, cols = grid.mask.shape
    # Points more than a cell outside the grid have nothing to read (and would make a huge window)
    near = (r > -1.0) & (r < rows) & (c > -1.0) & (c < cols)
    if not near.any():
        return out
    r, c = r[near], c[near]
    r0, c0 = int(np.floor(r.min())), int(np.floor(c.min()))
    r1, c1 = int(np.floor(r.max())) + 2, int(np.floor(c.max())) + 2
    a, b, e, f = max(r0, 0), min(r1, rows), max(c0, 0), min(c1, cols)  # the part of the window inside the grid
    mask = grid.mask[a:b, e:f]
    surface = np.asarray(grid.surface[a:b, e:f], dtype=np.float32)
    bed = np.asarray(grid.bed[a:b, e:f], dtype=np.float32)
    surface[surface == NO_DATA] = np.nan
    bed[bed == NO_DATA] = np.nan
    ok = np.isfinite(surface)
    bed_ok = np.isfinite(bed)

    def pad(win: np.ndarray) -> np.ndarray:
        """The window with zeros (nothing) where it reaches past the grid."""
        full = np.zeros((r1 - r0, c1 - c0), dtype=np.float32)
        full[a - r0 : b - r0, e - c0 : f - c0] = win
        return full

    at = [r - r0, c - c0]

    def read(win: np.ndarray) -> np.ndarray:
        return map_coordinates(pad(win), at, order=1, mode="constant", cval=0.0).astype(np.float32)

    cover = read(ok)
    grounded = (mask == MASK_GROUNDED) | (mask == MASK_VOSTOK)
    got = {
        "cover": cover,
        "ice": read(grounded & ok),
        "floating": read((mask == MASK_FLOATING) & ok),
        "ocean": read((mask == MASK_OCEAN) & ok),
    }
    s_w = np.where(ok, surface, 0.0)
    surf = read(s_w) / np.maximum(cover, 1e-6)
    b_w = np.where(bed_ok, bed, 0.0)
    bed_cover = read(bed_ok)
    bed_m = np.where(bed_cover > 1e-6, read(b_w) / np.maximum(bed_cover, 1e-6), surf)  # a cell with a surface and no bed: no rock below it
    got["surface_m"] = np.where(cover >= 1e-6, surf, 0.0)
    got["bed_m"] = np.where(cover >= 1e-6, bed_m, 0.0)

    flat = cand[near]
    for name, vals in got.items():
        if name in ("cover", "ice", "floating", "ocean"):
            vals = np.where(vals < 1e-6, 0.0, np.minimum(vals, 1.0))  # the reprojection leaves ~1e-11 of noise
        getattr(out, name).reshape(-1)[flat] = vals
    return out


def _combine(parts: list[IceSample]) -> IceSample:
    """Merge the grids' answers. The two sheets do not overlap; where they would, covers add (to 1)
    and the heights are weighted by cover."""
    if len(parts) == 1:
        return parts[0]
    total = np.sum([p.cover for p in parts], axis=0)
    out = _empty(total.shape)
    out.cover = np.minimum(total, 1.0)
    for name in ("ice", "floating", "ocean"):
        setattr(out, name, np.minimum(np.sum([getattr(p, name) for p in parts], axis=0), out.cover))
    safe = np.maximum(total, 1e-6)
    for name in ("surface_m", "bed_m"):
        setattr(out, name, (np.sum([getattr(p, name) * p.cover for p in parts], axis=0) / safe).astype(np.float32))
    return out


def ice_at_lonlat(lon: np.ndarray, lat: np.ndarray, grids: list[IceGrid] | None = None) -> IceSample | None:
    """What BedMachine says at each point (any shape), or None when it speaks for none of them."""
    grids = load_grids() if grids is None else grids
    s = _combine([sample_grid(g, lon, lat) for g in grids])
    return s if bool((s.cover > 0).any()) else None


def ice_at(u: np.ndarray, v: np.ndarray, grids: list[IceGrid] | None = None) -> IceSample | None:
    """The same for the grid u (columns) x v (rows), Mercator 0..1: arrays of shape len(v) x len(u),
    or None when no point has cover. A function of position alone, so two tiles agree on a shared pixel."""
    u, v = np.asarray(u, dtype=np.float64), np.asarray(v, dtype=np.float64)
    lon = np.broadcast_to(u[None, :] * 360.0 - 180.0, (len(v), len(u)))
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * v))))[:, None] * np.ones((1, len(u)))
    return ice_at_lonlat(lon, lat, grids)


def apply_ice(elev_m: np.ndarray, s: IceSample | None) -> tuple[np.ndarray, np.ndarray | None]:
    """Heights corrected by what BedMachine says, per pixel (no neighbourhood, so tiles agree).
    Returns (elev_m, ice_land): ice_land marks pixels that are land because of ice or BedMachine
    land, whatever their height; None when there is no ice answer."""
    if s is None:
        return elev_m, None
    e = np.asarray(elev_m, dtype=np.float32)
    e = e + s.ice * (s.surface_m - e)  # ice replaces the source's heights, fading in with cover
    e = np.where(s.ice >= 0.5, np.maximum(e, ICE_MIN_M), e)
    free = s.cover - s.ice - s.ocean  # land the source may call sea
    e = np.where((free >= 0.5) & (e <= 0), np.maximum(s.surface_m, ICE_MIN_M), e)
    bed = np.where(np.isfinite(s.bed_m), np.minimum(s.bed_m, -OCEAN_MIN_DEPTH_M), -OCEAN_MIN_DEPTH_M)
    e = np.where((s.ocean >= 0.5) & (e > 0), bed, e).astype(np.float32)
    return e, (s.ice >= 0.5) | (free >= 0.5)


def _read_grid(path: Path, crs: str) -> dict:
    """One BedMachine file as int8-mask and float16 heights, read in row chunks (the float32 arrays are gigabytes)."""
    import h5py

    with h5py.File(path, "r") as h:
        x, y = h["x"][:].astype(np.float64), h["y"][:].astype(np.float64)
        rows, cols = len(y), len(x)
        mask = np.zeros((rows, cols), dtype=np.uint8)
        surface = np.full((rows, cols), np.nan, dtype=np.float16)
        bed = np.full((rows, cols), np.nan, dtype=np.float16)
        for a in range(0, rows, CHUNK_ROWS):
            b = min(a + CHUNK_ROWS, rows)
            mask[a:b] = h["mask"][a:b]
            for name, dest in (("surface", surface), ("bed", bed)):
                chunk = h[name][a:b].astype(np.float32)
                chunk[chunk == NO_DATA] = np.nan
                dest[a:b] = chunk
    return {"crs": crs, "x0": x[0], "y0": y[0], "dx": x[1] - x[0], "dy": y[1] - y[0], "mask": mask, "surface": surface, "bed": bed}


def _build() -> None:
    packed: dict[str, np.ndarray] = {}
    for i, (crs, pattern, dataset) in enumerate(FILES):
        found = sorted(BEDMACHINE_DIR.glob(pattern))
        if not found:
            names = ", ".join(f"{p} ({d})" for _, p, d in FILES)
            raise FileNotFoundError(f"Ice cache needs both BedMachine files: {names}. Download them from NSIDC (datasets NSIDC-0645 and NSIDC-0756) into {BEDMACHINE_DIR}; missing {pattern}.")
        g = _read_grid(found[-1], crs)
        packed[f"crs{i}"] = np.array(g["crs"])
        packed[f"geo{i}"] = np.array([g["x0"], g["y0"], g["dx"], g["dy"]], dtype=np.float64)
        for k in ("mask", "surface", "bed"):
            packed[f"{k}{i}"] = g[k]
    ICE_CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = ICE_CACHE.with_name(ICE_CACHE.stem + ".tmp.npz")
    np.savez_compressed(tmp, **packed)
    tmp.replace(ICE_CACHE)


def load_grids() -> list[IceGrid]:
    """Greenland and Antarctica, once per process. The first call builds the cache from the NSIDC files (minutes)."""
    global _GRIDS
    if _GRIDS is None:
        if not ICE_CACHE.exists():
            _build()
        with np.load(ICE_CACHE) as z:
            _GRIDS = [IceGrid(str(z[f"crs{i}"]), *(float(t) for t in z[f"geo{i}"]), z[f"mask{i}"], z[f"surface{i}"], z[f"bed{i}"]) for i in range(len(FILES))]
    return _GRIDS


if __name__ == "__main__":
    gs = load_grids()
    for g in gs:
        print(g.crs, g.mask.shape, g.dx, g.dy)
