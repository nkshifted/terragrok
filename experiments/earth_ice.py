"""What the ice-sheet model says about a place, read by position alone.

BedMachine (NSIDC-0645 Greenland v7 at 150 m, NSIDC-0756 Antarctica v4 at 500 m) gives, on a
polar stereographic grid, the class of every cell (ocean, free land, grounded ice, floating ice,
Lake Vostok), the ice surface and the rock bed. Every tile reads it here by lon/lat (`ice_at_lonlat`)
or by Mercator position (`ice_at`), never by tile, so two tiles get the same answer for a pixel
they share. Reads weight the 4 x 4 cells around a point by the cubic B-spline (`READ_REACH`), on
class indicators and heights alike: an edge is a smooth curve and not a stair of 150-500 m steps,
and a slope has no crease at the cells (a bilinear read is a plane per cell, and the lit ground
showed every 500 m cell as a flat square facet). The weights are positive and sum to 1, so a
fraction stays in 0..1 and the classes still split the cover.

`cover` says how far BedMachine speaks for a point: inside a grid, on a cell with a surface. It
fades to 0 over two cells past the grid's edge or a hole. `ice`, `floating` and `ocean` are
fractions of the ground already multiplied by `cover`. `ice` is all ice, grounded (Lake Vostok
included) and floating; `floating` is the part of it that floats. So floating <= ice and
ice + ocean <= cover.

    uv run python experiments/earth_ice.py        # build the cache and check a few places
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import det_math  # noqa: E402
from earth_grid import EARTH_CIRCUMFERENCE_M, GRID, WORLD_SPAN_M  # noqa: E402
from paths import OUT_DIR  # noqa: E402

CACHE_DIR = OUT_DIR / "earth_cache"
BEDMACHINE_DIR = CACHE_DIR / "bedmachine"
ICE_CACHE = CACHE_DIR / "ice" / "bedmachine_v2.npz"  # v2: the Greenland grid keeps off Canada
FILES = (
    ("EPSG:3413", "BedMachineGreenland-*.nc", "NSIDC-0645 (BedMachine Greenland, v7)"),
    ("EPSG:3031", "*BedMachineAntarctica*.nc", "NSIDC-0756 (BedMachine Antarctica, v4)"),
)
# Each grid's `stere` parameters, for det_math.polar_stereographic (closeup_pieces checks them against the CRS)
STERE = {"EPSG:3413": {"lat0": 90, "lat_ts": 70, "lon0": -45}, "EPSG:3031": {"lat0": -90, "lat_ts": -71, "lon0": 0}}
# The Greenland grid's rectangle also maps part of Ellesmere Island. It speaks for Greenland (its
# islands included) and the sea, not for Ellesmere: where its rim crossed land, the off-grid summer
# rule said ice beside BedMachine's ice-free land, a long straight line. Its rim now runs along
# Ellesmere's coast, and there it covers a point (cover >= 0.5) only through sea cells, so a covered
# point is baked as sea and the land beside it is the summer rule's. (Its sea stays covered, so the
# source's sea-ice slabs in Nares Strait are still made sea.)
GREENLAND_HOME = ((-40.0, 72.0),)  # (lon, lat) on Greenland: the ice sheet

MASK_OCEAN = 0
MASK_FREE_LAND = 1
MASK_GROUNDED = 2
MASK_FLOATING = 3
MASK_VOSTOK = 4  # Antarctica only: counts as grounded ice
NO_DATA = -9999.0
CHUNK_ROWS = 512
ICE_MIN_M = 1.0  # ice and BedMachine land stand at least this far above the sea
OCEAN_MIN_DEPTH_M = 40.0  # sea the source calls land is at least this deep
RELIEF_TARGET = 1.5  # ice-sheet relief is drawn at least this steep (times true), where the base scale is flatter
RELIEF_K_MAX = 3.0  # the most it is stretched (the height file's ceiling allows it for Vinson and Kirkpatrick)
READ_REACH = 2  # cells: a read takes cells less than this far from the point (cubic B-spline support)

_GRIDS: list[IceGrid] | None = None
_LAT_RANGES: dict[int, tuple[IceGrid, tuple[float, float]]] = {}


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
    """Per point: cover, then ice (all of it), floating (a part of ice) and ocean as fractions of the ground
    (ice + ocean <= cover), and the surface and bed heights in metres."""

    cover: np.ndarray
    ice: np.ndarray
    floating: np.ndarray
    ocean: np.ndarray
    surface_m: np.ndarray
    bed_m: np.ndarray


def base_exaggeration(v_scale: float) -> float:
    """How much steeper than true a tile draws relief at the equator: heights are times `v_scale`,
    and a tile's WORLD_SPAN_M stands for C / GRID real metres across."""
    return v_scale * EARTH_CIRCUMFERENCE_M / (GRID * WORLD_SPAN_M)


def relief_factor(lat_deg: np.ndarray | float, cover: np.ndarray | float, v_scale: float) -> np.ndarray:
    """How much to stretch land heights at a latitude, where BedMachine covers the ground (`cover`, 0..1).

    A Mercator tile stretches east-west by 1/cos(lat), so the base exaggeration (`base_exaggeration`)
    looks flatter toward the poles. k brings the relief to RELIEF_TARGET times true
    steepness, never below 1 and never above RELIEF_K_MAX. Position alone decides it, so tiles agree.

    It fades in with clip(2 cover - 1, 0, 1), not cover: land where cover is below 0.5 lies beyond
    BedMachine's ground (land it left out, such as Ellesmere beside Greenland's covered sea), and
    apply_ice keeps the source's heights there, so they must not be stretched. Ground BedMachine
    makes land has cover of at least 0.5, and the explorer reads "covered" from the same threshold.
    """
    base = base_exaggeration(v_scale)
    cos_lat = np.maximum(np.cos(np.radians(np.asarray(lat_deg, dtype=np.float64))), 1e-9)
    k = np.clip(RELIEF_TARGET / (base * cos_lat), 1.0, RELIEF_K_MAX)
    c = np.nan_to_num(np.asarray(cover, dtype=np.float64), nan=0.0)
    return 1.0 + (k - 1.0) * np.clip(2.0 * c - 1.0, 0.0, 1.0)


def _empty(shape: tuple[int, ...]) -> IceSample:
    return IceSample(*(np.zeros(shape, dtype=np.float32) for _ in range(6)))


def _lat_range(grid: IceGrid) -> tuple[float, float]:
    """Latitudes (degrees) a point can have and lie within a cell of the grid: from a lattice over the
    grid's extent, padded by a degree. A polar stereographic grid's latitude changes steadily from
    the pole, so the lattice's extremes are the grid's. Kept per grid: a bake asks once per lake."""
    from rasterio.warp import transform

    kept = _LAT_RANGES.get(id(grid))
    if kept is not None and kept[0] is grid:
        return kept[1]
    rows, cols = grid.mask.shape
    r, c = np.meshgrid(np.linspace(-READ_REACH, rows - 1 + READ_REACH, 65), np.linspace(-READ_REACH, cols - 1 + READ_REACH, 65), indexing="ij")
    _, lat = transform(grid.crs, "EPSG:4326", (grid.x0 + c.ravel() * grid.dx).tolist(), (grid.y0 + r.ravel() * grid.dy).tolist())
    out = (min(lat) - 1.0, max(lat) + 1.0)
    _LAT_RANGES[id(grid)] = (grid, out)  # the grid is held, so its id is never reused for another
    return out


def _project(crs: str, lon: np.ndarray, lat: np.ndarray, det: bool) -> tuple[np.ndarray, np.ndarray]:
    """lon/lat points in the grid's metres: rasterio's (PROJ, on the platform's maths), or with `det`
    det_math's, which the browser's close-up bake repeats bit for bit (they agree to a nanometre)."""
    if det:
        return det_math.polar_stereographic(lon, lat, **STERE[crs])
    from rasterio.warp import transform

    xs, ys = transform("EPSG:4326", crs, lon.tolist(), lat.tolist())
    return np.asarray(xs), np.asarray(ys)


def sample_grid(grid: IceGrid, lon: np.ndarray, lat: np.ndarray, det: bool = False) -> IceSample:
    """Cubic B-spline read of one grid at points (any shape). Pure: only the window the points touch is
    read. `det`: project with det_math (see `_project`)."""
    from scipy.ndimage import map_coordinates

    lon, lat = np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64)
    out = _empty(lon.shape)
    # Most tiles are nowhere near a polar grid: skip the reprojection of points outside its latitudes
    lat_lo, lat_hi = _lat_range(grid)
    cand = np.nonzero((lat.ravel() >= lat_lo) & (lat.ravel() <= lat_hi))[0]
    if len(cand) == 0:
        return out
    xs, ys = _project(grid.crs, lon.ravel()[cand], lat.ravel()[cand], det)
    r = (ys - grid.y0) / grid.dy
    c = (xs - grid.x0) / grid.dx
    rows, cols = grid.mask.shape
    # Points READ_REACH cells or more outside the grid have nothing to read (and would make a huge window)
    near = (r > -READ_REACH) & (r < rows - 1 + READ_REACH) & (c > -READ_REACH) & (c < cols - 1 + READ_REACH)
    if not near.any():
        return out
    r, c = r[near], c[near]
    # The window holds every cell a point reads: floor - 1 to floor + 2
    r0, c0 = int(np.floor(r.min())) - (READ_REACH - 1), int(np.floor(c.min())) - (READ_REACH - 1)
    r1, c1 = int(np.floor(r.max())) + READ_REACH + 1, int(np.floor(c.max())) + READ_REACH + 1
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
        # Without the prefilter the cells are the spline's coefficients: a local weighting of the
        # 4 x 4 cells by position alone, so a pixel two tiles share reads the same
        return map_coordinates(pad(win), at, order=3, prefilter=False, mode="grid-constant", cval=0.0).astype(np.float32)

    cover = read(ok)
    grounded = (mask == MASK_GROUNDED) | (mask == MASK_VOSTOK)
    got = {
        "cover": cover,
        "ice": read((grounded | (mask == MASK_FLOATING)) & ok),  # all ice: floating is a part of it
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


def ice_at_lonlat(lon: np.ndarray, lat: np.ndarray, grids: list[IceGrid] | None = None, det: bool = False) -> IceSample | None:
    """What BedMachine says at each point (any shape), or None when it speaks for none of them."""
    grids = load_grids() if grids is None else grids
    s = _combine([sample_grid(g, lon, lat, det) for g in grids])
    return s if bool((s.cover > 0).any()) else None


def ice_at(u: np.ndarray, v: np.ndarray, grids: list[IceGrid] | None = None, det: bool = False) -> IceSample | None:
    """The same for the grid u (columns) x v (rows), Mercator 0..1: arrays of shape len(v) x len(u),
    or None when no point has cover. A function of position alone, so two tiles agree on a shared pixel.
    `det`: latitudes and projection from det_math, as the close-ups need (the map tiles keep the platform's)."""
    u, v = np.asarray(u, dtype=np.float64), np.asarray(v, dtype=np.float64)
    lon = np.broadcast_to(u[None, :] * 360.0 - 180.0, (len(v), len(u)))
    rows = det_math.merc_lat(v) if det else np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * v))))
    return ice_at_lonlat(lon, rows[:, None] * np.ones((1, len(u))), grids, det)


def relief_grid(v: np.ndarray, s: IceSample | None, v_scale: float) -> np.ndarray | None:
    """`relief_factor` for the grid `ice_at` sampled (rows at Mercator `v`), or None (a factor of 1)
    when there is no ice answer."""
    if s is None:
        return None
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * np.asarray(v, dtype=np.float64)))))
    return relief_factor(lat[:, None], s.cover, v_scale)


def relief_at(u: float, v: float, v_scale: float, grids: list[IceGrid] | None = None) -> float:
    """`relief_factor` at one Mercator point: the same value the pixel there gets (`relief_grid`)."""
    v_arr = np.array([v], dtype=np.float64)
    f = relief_grid(v_arr, ice_at(np.array([u], dtype=np.float64), v_arr, grids), v_scale)
    return 1.0 if f is None else float(f[0, 0])


def apply_ice(elev_m: np.ndarray, s: IceSample | None) -> tuple[np.ndarray, np.ndarray | None]:
    """Heights corrected by what BedMachine says, per pixel (no neighbourhood, so tiles agree).
    Returns (elev_m, ice_land): ice_land marks pixels that are land because of ice or BedMachine
    land, whatever their height; None when there is no ice answer."""
    if s is None:
        return elev_m, None
    e = np.asarray(elev_m, dtype=np.float32)
    free = s.cover - s.ice - s.ocean  # land the source may call sea
    # BedMachine's surface replaces the source's heights on all its ground, ice and ice-free land
    # alike, fading in with cover. Weighting by ice alone mixed the source's rock in wherever a
    # cell of bare rock (a nunatak) sat in the ice: the source stands hundreds of metres off
    # BedMachine there, so each cell became a square terrace 500 m across (84.2S 166E)
    e = e + (s.ice + free) * (s.surface_m - e)
    e = np.where(s.ice >= 0.5, np.maximum(e, ICE_MIN_M), e)
    e = np.where((free >= 0.5) & (e <= 0), np.maximum(s.surface_m, ICE_MIN_M), e)
    bed = np.where(np.isfinite(s.bed_m), np.minimum(s.bed_m, -OCEAN_MIN_DEPTH_M), -OCEAN_MIN_DEPTH_M)
    e = np.where((s.ocean >= 0.5) & (e > 0), bed, e).astype(np.float32)
    return e, (s.ice >= 0.5) | (free >= 0.5)


def _covered_blocks(grid: IceGrid, block: int, land_only: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """(block rows, block cols) of the `block` x `block` cell squares holding a cell with a surface
    (with `land_only`, one that is not ocean)."""
    rows, cols = grid.mask.shape
    br, bc = -(-rows // block), -(-cols // block)
    hit = np.zeros((br, bc), dtype=bool)
    for a in range(0, rows, block * 16):  # row bands: a whole-grid isfinite would be another 190 MB
        band = np.asarray(grid.surface[a : a + block * 16], dtype=np.float32)
        ok = np.isfinite(band) & (band != NO_DATA)
        if land_only:
            ok &= grid.mask[a : a + block * 16] != MASK_OCEAN
        h, w = ok.shape
        ok = np.pad(ok, ((0, -h % block), (0, -w % block)))
        hit[a // block : a // block + ok.shape[0] // block] = ok.reshape(ok.shape[0] // block, block, bc, block).any(axis=(1, 3))
    return np.nonzero(hit)


def ice_tiles(grids: list[IceGrid] | None = None, margin_px: int | None = None, block: int = 64, land_only: bool = False) -> np.ndarray:
    """GRID x GRID booleans [gj, gi]: does the tile's padded ground (its bake margin) touch BedMachine
    cover > 0? With `land_only`, cover by a class other than ocean: only those tiles can hold ice or
    BedMachine land where the source has open sea. Errs only towards marking: each square of `block` cells that holds a cell with a surface
    is grown by the READ_REACH cells a read fades over, and its exact lon/lat range is taken (a
    polar stereographic square's latitude extremes are its farthest corner and its point nearest the
    pole, its longitude extremes its corners; a square over the pole spans every longitude)."""
    from rasterio.warp import transform

    from earth_grid import GRID, TILE_PX

    if margin_px is None:
        from earth_bake import MARGIN_PX as margin_px  # here, not at the top: earth_bake imports this module
    grids = load_grids() if grids is None else grids
    m = margin_px / (TILE_PX - 1)  # the margin, in tiles
    out = np.zeros((GRID, GRID), dtype=bool)
    for g in grids:
        br, bc = _covered_blocks(g, block, land_only)
        if len(br) == 0:
            continue
        # The square's extent in projected metres, READ_REACH cells wider on each side
        xa = g.x0 + (bc * block - READ_REACH) * g.dx
        xb = g.x0 + (np.minimum((bc + 1) * block, g.mask.shape[1]) - 1 + READ_REACH) * g.dx
        ya = g.y0 + (br * block - READ_REACH) * g.dy
        yb = g.y0 + (np.minimum((br + 1) * block, g.mask.shape[0]) - 1 + READ_REACH) * g.dy
        x_lo, x_hi = np.minimum(xa, xb), np.maximum(xa, xb)
        y_lo, y_hi = np.minimum(ya, yb), np.maximum(ya, yb)
        pole = (x_lo <= 0) & (x_hi >= 0) & (y_lo <= 0) & (y_hi >= 0)
        px = np.stack([x_lo, x_hi, x_hi, x_lo, np.clip(0.0, x_lo, x_hi)], axis=1)
        py = np.stack([y_lo, y_lo, y_hi, y_hi, np.clip(0.0, y_lo, y_hi)], axis=1)
        lon, lat = transform(g.crs, "EPSG:4326", px.ravel().tolist(), py.ravel().tolist())
        lon = np.asarray(lon).reshape(px.shape)
        lat = np.clip(np.asarray(lat).reshape(px.shape), -89.999, 89.999)
        v = 0.5 - np.log(np.tan(np.pi / 4.0 + np.radians(lat) / 2.0)) / (2.0 * np.pi)
        u = (lon[:, :4] + 180.0) / 360.0 % 1.0
        wrap = u.max(axis=1) - u.min(axis=1) > 0.5  # the square crosses 180 degrees: unwrap its corners
        u = np.where(wrap[:, None] & (u < 0.5), u + 1.0, u)
        # Tile gj's padded ground is v in [(gj - m) / GRID, (gj + 1 + m) / GRID]; likewise for u
        j0 = np.clip(np.ceil(v.min(axis=1) * GRID - 1.0 - m - 1e-9), 0, GRID - 1).astype(np.int64)
        j1 = np.clip(np.floor(v.max(axis=1) * GRID + m + 1e-9), 0, GRID - 1).astype(np.int64)
        i0 = np.ceil(u.min(axis=1) * GRID - 1.0 - m - 1e-9).astype(np.int64)
        i1 = np.floor(u.max(axis=1) * GRID + m + 1e-9).astype(np.int64)
        for k in range(len(br)):
            if pole[k]:
                out[j0[k] : j1[k] + 1, :] = True
            else:
                out[j0[k] : j1[k] + 1, np.arange(i0[k], i1[k] + 1) % GRID] = True
    return out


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


def _foreign_land(land: np.ndarray, home: list[tuple[int, int]]) -> np.ndarray:
    """Land cells of a grid that belong to another country: the landmasses (8-connected) that run
    off the grid (a grid cannot speak for land it maps only part of) other than those holding the
    `home` cells (row, col), and every other island most of whose cells are nearer to them than to
    the home landmasses; with them, the water enclosed in that land (lakes and fjord heads the grid
    calls ocean: a lake mostly shored by foreign land). The open sea, the largest water, is never
    foreign."""
    from scipy import ndimage as ndi

    lab, n = ndi.label(land, structure=np.ones((3, 3), dtype=bool))
    home_ids = [int(lab[r, c]) for r, c in home]
    if 0 in home_ids:
        raise ValueError(f"home cells must be land: {home}")
    edge = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
    away_ids = np.setdiff1d(edge, [0, *home_ids])
    if len(away_ids) == 0:
        return np.zeros(land.shape, dtype=bool)
    home_land, away_land = np.isin(lab, home_ids), np.isin(lab, away_ids)
    nearer_away = ndi.distance_transform_edt(~away_land) < ndi.distance_transform_edt(~home_land)
    share = np.zeros(n + 1)
    share[1:] = ndi.mean(nearer_away, lab, index=np.arange(1, n + 1))  # per island: how much of it is nearer away
    away = away_land | (land & ~home_land & (share[lab] > 0.5))
    del lab, nearer_away, home_land, away_land
    water, m = ndi.label(~land)  # 4-connected
    if m <= 1:
        return away
    sizes = np.bincount(water.ravel(), minlength=m + 1)
    sizes[0] = 0
    shore = ndi.grey_dilation(water, size=(3, 3)) * land  # beside each land cell, a water body's label
    of_shore = np.bincount(shore.ravel(), minlength=m + 1)
    of_away = np.bincount(shore.ravel(), weights=away.ravel(), minlength=m + 1)
    enclosed = of_away > 0.5 * np.maximum(of_shore, 1)
    enclosed[[0, int(np.argmax(sizes))]] = False
    return away | enclosed[water]


def _cells(g: dict, lonlat: tuple[tuple[float, float], ...]) -> list[tuple[int, int]]:
    """Nearest (row, col) of a grid read by `_read_grid` to each (lon, lat)."""
    from rasterio.warp import transform

    xs, ys = transform("EPSG:4326", g["crs"], [p[0] for p in lonlat], [p[1] for p in lonlat])
    return [(round((y - g["y0"]) / g["dy"]), round((x - g["x0"]) / g["dx"])) for x, y in zip(xs, ys)]


def _keep_to_greenland(g: dict) -> None:
    """No data (NaN surface and bed) on the Greenland grid's foreign land: see GREENLAND_HOME."""
    drop = _foreign_land(g["mask"] != MASK_OCEAN, _cells(g, GREENLAND_HOME))
    g["surface"][drop] = np.nan
    g["bed"][drop] = np.nan


def _build() -> None:
    packed: dict[str, np.ndarray] = {}
    for i, (crs, pattern, dataset) in enumerate(FILES):
        found = sorted(BEDMACHINE_DIR.glob(pattern))
        if not found:
            names = ", ".join(f"{p} ({d})" for _, p, d in FILES)
            raise FileNotFoundError(f"Ice cache needs both BedMachine files: {names}. Download them from NSIDC (datasets NSIDC-0645 and NSIDC-0756) into {BEDMACHINE_DIR}; missing {pattern}.")
        g = _read_grid(found[-1], crs)
        if crs == "EPSG:3413":
            _keep_to_greenland(g)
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
