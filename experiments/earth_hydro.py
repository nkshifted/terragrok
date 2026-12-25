"""Real rivers and lakes for the Earth world, from HydroRIVERS and HydroLAKES.

The Earth baker does not invent water, and no tile decides its rivers alone. Real lakes are
cut into the ground as basins at their real surface height. Rivers come from the global river
network: every tile draws the reaches that cross it, and a reach's course, water height and
width depend only on the network and on the ground near it (`network_rivers`), never on the
tile it happens to be drawn in. So a river or lake that crosses a tile edge is the same on
both sides.

Data (unpacked under out/earth_cache/hydro/, see `ensure_data`):
  HydroRIVERS v1.0  https://www.hydrosheds.org/products/hydrorivers  (lines, flow order)
  HydroLAKES v1.0   https://www.hydrosheds.org/products/hydrolakes   (outlines, level, depth)
The shapefiles are slow to read, so the parts that matter are indexed once into .npz files.
"""

from __future__ import annotations

import math
import os
import sys
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
from scipy.ndimage import binary_dilation, binary_opening, distance_transform_edt, gaussian_filter1d, label, maximum_filter1d, zoom

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_frame import TileFrame  # noqa: E402
from paths import OUT_DIR  # noqa: E402

if TYPE_CHECKING:
    from earth_glaciers import Shares

HYDRO_DIR = OUT_DIR / "earth_cache" / "hydro"
RIVER_MIN_CMS = 8.0  # smaller rivers are not drawn
RIVER_MIN_SUMMER_C = 1.5  # nor are those under ice that lasts the summer (the ice sheets' "rivers")
# (where BedMachine covers a reach's start, its ice class decides that instead: see `drawn_reaches`)
RIVER_MAX_ICE = 0.5
LAKE_MAX_ICE = RIVER_MAX_ICE  # nor are lakes cut or drawn where BedMachine's ice is this much or more
CARVE_MAX_ICE = RIVER_MAX_ICE  # nor is a river's bed, where one that starts off the ice runs onto it
# A river that reaches RIVER_MIN_CMS a short way below a lake is drawn from the lake, not from
# the point where it happens to get big enough: otherwise it starts in the open beside the lake
HEAD_TO_LAKE_KM = 15.0
# The last number is a version: raise it when drawn_reaches or the ice answer it reads changes, so the
# cache is rebuilt (4: the Greenland ice grid keeps off Ellesmere Island; 5: the ice is read by cubic
# B-spline, earth_ice.READ_REACH, not bilinearly)
_DRAWN_RULES = np.array([RIVER_MIN_CMS, RIVER_MIN_SUMMER_C, HEAD_TO_LAKE_KM, 5.0, RIVER_MAX_ICE], dtype=np.float64)
# The rules of the map's own network, where glaciers have a say (load_map_rivers): the same, and a version
# to raise when the glacier rule changes. The outlines are added to them (_map_rules)
_MAP_RULES = np.append(_DRAWN_RULES, 1.0)
# The streams the close-ups draw: every unfrozen reach the map does not, from a discharge that
# grows with the square of the reach's length scale (q_min_cms) down to that of an 8 km stream.
# Q0 = 0.5 m3/s at 45 km, chosen on real places (Task 6 of the real-streams plan): 0.1 drew 36 rivers
# at the Sea of Galilee and a carpet of 141 at Sognefjord; 0.5 keeps the main valleys (the Jordan in
# and out, the Yarmouk, the Amud and the big Golan streams: 11 rivers there, 57 at Sognefjord, 21 in
# the Black Forest, all on HydroRIVERS lines) and drops the crowd of small ones; 1.0 lost the Golan.
# viewer/src/closeupBake/arriving.js Q0_CMS must be the same.
Q0_CMS = 0.5


def q_min_cms(km: float) -> float:
    """The least discharge a stream is kept at when `km` of ground is drawn across; 8 from 180 km."""
    return min(RIVER_MIN_CMS, Q0_CMS * (km / 45.0) ** 2)


STREAMS_MIN_CMS = q_min_cms(8.0)
_STREAM_RULES = np.array([STREAMS_MIN_CMS, RIVER_MIN_SUMMER_C, RIVER_MAX_ICE, 1.0], dtype=np.float64)
LAKE_MIN_KM2 = 1.0
_STREAMS: dict[str, np.ndarray] | None = None
_RIVERS: dict[str, np.ndarray] | None = None
_MAP_RIVERS: dict[str, np.ndarray] | None = None


def ensure_data() -> None:
    if not list(HYDRO_DIR.glob("HydroRIVERS_*/*.shp")) or not list(HYDRO_DIR.glob("HydroLAKES_*/*.shp")):
        raise SystemExit(
            f"Unpack the HydroRIVERS (any regions, or the global file) and HydroLAKES polygon shapefiles under {HYDRO_DIR}:\n"
            "  https://data.hydrosheds.org/file/HydroRIVERS/HydroRIVERS_v10_shp.zip\n"
            "  https://data.hydrosheds.org/file/hydrolakes/HydroLAKES_polys_v10_shp.zip"
        )


def _pack(shapes: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    off = np.zeros(len(shapes) + 1, dtype=np.int64)
    off[1:] = np.cumsum([len(s) for s in shapes])
    xy = np.concatenate(shapes).astype(np.float32) if shapes else np.zeros((0, 2), np.float32)
    bbox = np.array([[s[:, 0].min(), s[:, 1].min(), s[:, 0].max(), s[:, 1].max()] for s in shapes], dtype=np.float32).reshape(-1, 4)
    return off, xy, bbox


def _thin(pts: np.ndarray, min_step_deg: float = 0.0006) -> np.ndarray:
    """Drop vertices closer than ~60 m to the last one kept: far below a tile's pixel."""
    keep = [0]
    last = pts[0]
    for i in range(1, len(pts) - 1):
        if abs(pts[i, 0] - last[0]) + abs(pts[i, 1] - last[1]) >= min_step_deg:
            keep.append(i)
            last = pts[i]
    keep.append(len(pts) - 1)
    return pts[keep]


def build_network(shapes: list[np.ndarray], q: list[float], ids: list[int], next_down: list[int]) -> dict[str, np.ndarray]:
    """Reaches (lon/lat vertices running downstream) linked by their ids into the arrays
    `load_rivers` returns."""
    off, xy, bbox = _pack(shapes)
    ids_a, nxt_a = np.asarray(ids, np.int64), np.asarray(next_down, np.int64)
    order = np.argsort(ids_a)
    pos = np.clip(np.searchsorted(ids_a[order], nxt_a), 0, len(ids_a) - 1)
    down = np.where(ids_a[order][pos] == nxt_a, order[pos], -1).astype(np.int64)
    # Reaches flowing into each reach, as one flat list with offsets
    has = np.nonzero(down >= 0)[0]
    by_down = has[np.argsort(down[has], kind="stable")]
    up_off = np.zeros(len(ids_a) + 1, dtype=np.int64)
    np.add.at(up_off, down[has] + 1, 1)
    return {
        "off": off,
        "xy": xy,
        "bbox": bbox,
        "q": np.asarray(q, np.float32),
        "id": ids_a,
        "down": down,
        "up_off": np.cumsum(up_off),
        "up_idx": by_down.astype(np.int64),
        "summer_c": np.full(len(ids_a), np.nan, dtype=np.float32),  # unknown: load_rivers fills it in
        "ice": np.full(len(ids_a), np.nan, dtype=np.float32),  # NaN: not covered by BedMachine
    }


def _summer_temperature(lonlat: np.ndarray) -> np.ndarray:
    """Warmest-month temperature (deg C, near enough: the yearly mean plus 1.4 standard
    deviations of the months) at each point, from the local CHELSA files; NaN without them."""
    files = [next(iter((OUT_DIR / "earth_cache" / "chelsa").glob(f"CHELSA_{k}_*.tif")), None) for k in ("bio1", "bio4")]
    if any(f is None for f in files):
        return np.full(len(lonlat), np.nan, dtype=np.float32)
    import rasterio
    from rasterio.enums import Resampling

    vals = []
    for path in files:
        with rasterio.open(path) as ds:
            raw = ds.read(1, out_shape=(ds.height // 4, ds.width // 4), resampling=Resampling.average, masked=True)
            grid = (raw.astype(np.float32) * float(ds.scales[0]) + float(ds.offsets[0])).filled(np.nan)
            b = ds.bounds
        row = np.clip(((b.top - lonlat[:, 1]) / (b.top - b.bottom) * grid.shape[0]).astype(int), 0, grid.shape[0] - 1)
        col = np.clip(((lonlat[:, 0] - b.left) / (b.right - b.left) * grid.shape[1]).astype(int), 0, grid.shape[1] - 1)
        vals.append(grid[row, col])
    return (vals[0] + 1.4 * vals[1] / 100.0).astype(np.float32)


def _ice_fraction(lonlat: np.ndarray) -> np.ndarray:
    """Ice fraction (grounded and floating) at each point where BedMachine covers it (cover >= 0.5), else NaN."""
    from earth_ice import ice_at_lonlat

    out = np.full(len(lonlat), np.nan, dtype=np.float32)
    s = ice_at_lonlat(lonlat[:, 0].astype(np.float64), lonlat[:, 1].astype(np.float64))
    if s is not None:
        covered = s.cover >= 0.5
        out[covered] = s.ice[covered]
    return out


def _on_glacier(net: dict[str, np.ndarray], shares: Shares) -> np.ndarray:
    """How each reach meets mapped glacier ice (a share of RIVER_MAX_ICE or more at a vertex): 0 not
    at all, 1 it touches the ice and its last vertex is off it, 2 its last vertex is on it."""
    # Squares of 1 degree that reads of the shares can find ice in, added up from the south-west
    # corner: a reach whose box meets none of them (nearly all) is answered without its vertices
    near = np.array([[shares.any_in((x, y, x + 1, y + 1)) for x in range(-180, 180)] for y in range(-90, 90)])
    total = np.pad(near.astype(np.int64).cumsum(axis=0).cumsum(axis=1), ((1, 0), (1, 0)))
    cell = np.floor(net["bbox"]).astype(np.int64) + (180, 90, 180, 90)
    west, south, east, north = np.clip(cell, 0, (359, 179, 359, 179)).T
    found = total[north + 1, east + 1] - total[south, east + 1] - total[north + 1, west] + total[south, west]
    reach = np.nonzero(found)[0]
    out = np.zeros(len(net["q"]), dtype=np.uint8)
    if len(reach) == 0:
        return out
    count = np.diff(net["off"])
    lonlat = net["xy"][np.repeat(found > 0, count)]
    on = shares.at(lonlat[:, 0], lonlat[:, 1]) >= RIVER_MAX_ICE
    end = np.cumsum(count[reach])
    touches = np.logical_or.reduceat(on, end - count[reach])
    out[reach] = np.where(on[end - 1], 2, touches)
    return out


def _frozen(net: dict[str, np.ndarray], glaciers: bool = True) -> np.ndarray:
    """Reaches under ice that lasts the summer: by the ice sheet model where it covers a reach's head, else
    by the summer's warmth there. With `glaciers`, and a network that knows them (`on_glacier`), a reach
    that ends on a glacier is under it too, and one that comes off a glacier onto ground warm enough for
    rivers is not, however cold its head: its water starts at the ice's edge."""
    ice = net["ice"]
    cold = net["summer_c"] < RIVER_MIN_SUMMER_C
    if glaciers and "on_glacier" in net:
        leaves = (net["on_glacier"] == 1) & (net["tail_summer_c"] >= RIVER_MIN_SUMMER_C)
        cold = (net["on_glacier"] == 2) | (cold & ~leaves)
    return np.where(np.isnan(ice), cold, ice >= RIVER_MAX_ICE)


def drawn_reaches(net: dict[str, np.ndarray], lakes: dict[str, np.ndarray] | None, glaciers: bool = True) -> np.ndarray:
    """Which reaches of the network are drawn. Decided here, once, for the whole planet: a tile
    must never decide it, or two tiles would disagree about a river they share.

    - every reach of at least RIVER_MIN_CMS that is not under permanent ice;
    - the stream draining a lake, however small, down to the first reach drawn anyway (a lake
      with nothing leaving it, and a small lake's creek, are what make lake country);
    - a river that gets big enough a short way below a lake, from that lake.

    `glaciers` False leaves mapped glaciers out of what counts as permanent ice (see `_frozen`).
    """
    q, down, off, xy = net["q"], net["down"], net["off"], net["xy"]
    frozen = _frozen(net, glaciers)
    drawn = (q >= RIVER_MIN_CMS) & ~frozen
    if lakes is None or len(q) == 0:
        return drawn
    in_lake, ends_in_lake = _reaches_in_lakes(net, lakes)
    in_lake &= ~frozen
    # A reach that touches a lake and ends outside it carries the lake's water away. (One that
    # ends in the lake is a tributary's mouth: drawing those rings a lake with stubs.)
    leaving = in_lake & ~ends_in_lake
    out = drawn | leaving

    # Downstream of every lake until the river is drawn anyway
    front = np.nonzero(leaving)[0]
    while len(front):
        nxt = down[front]
        nxt = np.unique(nxt[nxt >= 0])
        front = nxt[~out[nxt] & ~frozen[nxt]]
        out[front] = True

    # Upstream from each head of a big river, for HEAD_TO_LAKE_KM, if a lake is met
    main_up = np.full(len(q), -1, dtype=np.int64)
    has = np.nonzero(down >= 0)[0]
    by = has[np.lexsort((q[has], down[has]))]
    main_up[down[by]] = by  # the last written for each is the largest
    fed = np.zeros(len(q), dtype=bool)
    fed[down[out & (down >= 0)]] = True
    heads = np.nonzero(drawn & ~fed)[0]
    seg = np.diff(xy.astype(np.float64), axis=0)
    seg_km = np.hypot(seg[:, 0] * np.cos(np.radians(xy[:-1, 1].astype(np.float64))), seg[:, 1]) * 111.2
    cum = np.concatenate([[0.0], np.cumsum(seg_km)])
    length = cum[np.maximum(off[1:] - 1, off[:-1])] - cum[off[:-1]]
    steps = []
    cur, gone = main_up[heads], np.zeros(len(heads))
    while True:
        ok = (cur >= 0) & (gone <= HEAD_TO_LAKE_KM)
        ok[ok] &= ~frozen[cur[ok]]
        if not ok.any():
            break
        cur = np.where(ok, cur, -1)
        steps.append(cur)
        gone = gone + np.where(ok, length[np.maximum(cur, 0)], 0.0)
        cur = np.where(ok, main_up[np.maximum(cur, 0)], -1)
    if steps:
        path = np.stack(steps, axis=1)
        hit = (path >= 0) & in_lake[np.maximum(path, 0)]
        first = np.where(hit.any(axis=1), hit.argmax(axis=1), -1)
        keep = np.arange(path.shape[1])[None, :] <= first[:, None]
        out[path[keep & (path >= 0)]] = True
    return out


def _reaches_in_lakes(net: dict[str, np.ndarray], lakes: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """Masks of the reaches with a vertex inside a lake's shore, and of those whose last vertex is."""
    from matplotlib.path import Path as MplPath

    off = net["off"]
    owner = np.repeat(np.arange(len(off) - 1), np.diff(off))
    pts = net["xy"].astype(np.float64)
    cell = 0.1
    key = (np.floor(pts[:, 0] / cell).astype(np.int64) + 4000) * 10000 + np.floor(pts[:, 1] / cell).astype(np.int64) + 2000
    order = np.argsort(key, kind="stable")
    uniq, start = np.unique(key[order], return_index=True)
    end = np.append(start[1:], len(order))
    bins = {int(k): order[a:b] for k, a, b in zip(uniq, start, end)}
    found = np.zeros(len(pts), dtype=bool)
    ring_lake, bbox = lakes["ring_lake"], lakes["bbox"]
    for r in range(len(bbox)):
        if r > 0 and ring_lake[r - 1] == ring_lake[r]:
            continue  # an island
        x0, y0, x1, y1 = (float(v) for v in bbox[r])
        cand = [
            bins[k]
            for cx in range(int(math.floor(x0 / cell)), int(math.floor(x1 / cell)) + 1)
            for cy in range(int(math.floor(y0 / cell)), int(math.floor(y1 / cell)) + 1)
            if (k := (cx + 4000) * 10000 + cy + 2000) in bins
        ]
        if not cand:
            continue
        idx = np.concatenate(cand)
        idx = idx[(pts[idx, 0] >= x0) & (pts[idx, 0] <= x1) & (pts[idx, 1] >= y0) & (pts[idx, 1] <= y1)]
        if len(idx):
            ring = lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64)
            found[idx[MplPath(ring).contains_points(pts[idx])]] = True
    mask = np.zeros(len(off) - 1, dtype=bool)
    mask[owner[found]] = True
    return mask, found[np.maximum(off[1:] - 1, 0)] & (np.diff(off) > 0)


def _subset(net: dict[str, np.ndarray], keep: np.ndarray) -> dict[str, np.ndarray]:
    """The network with only the `keep` reaches, relinked."""
    idx = np.nonzero(keep)[0]
    off = net["off"]
    shapes = [net["xy"][off[r] : off[r + 1]] for r in idx]
    ids = net["id"][idx]
    nxt = np.where(net["down"][idx] >= 0, net["id"][np.maximum(net["down"][idx], 0)], 0)
    out = build_network(shapes, net["q"][idx], ids, nxt)
    for k in ("summer_c", "ice", "on_glacier", "tail_summer_c"):  # the last two only where glaciers have a say
        if k in net:
            out[k] = net[k][idx]
    return out


# A river's line runs through a lake as long straight strokes (it was traced over the lake's flat
# surface), and only the pixels marked lake hide it. So wherever a stroke crossed an island, or cut
# a corner of the shore, a channel was cut and drawn there (Lake Inari, 68.96N 28.04E).
LAKE_GAP_STEP_DEG = 0.0005  # the lines are sampled this finely to find where they leave the water
LAKE_GAP_MAX_KM = 60.0  # ...and are followed this far downstream of a lake for its water to come back
LAKE_GAP_END_SLACK = 1e-6  # in vertices: far more than the rounding, far less than a point
_GAP_RULES = np.array([1.0, LAKE_GAP_STEP_DEG, LAKE_GAP_MAX_KM], dtype=np.float64)


def lake_gaps(net: dict[str, np.ndarray], lakes: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """The stretches of the network that lie between two visits to the same lake's water: water
    does not leave a lake and come back to it, so they are the line's strokes over an island or a
    headland, not rivers. Decided here, once, for the whole planet, so every tile skips the same
    stretches. A stream that rises on an island and runs to the lake is not one.

    Returns (gap_off, gap): reach r's stretches are gap[gap_off[r] : gap_off[r + 1]], each a
    (from, to) along the reach counted in vertices (1.5 is halfway from vertex 1 to vertex 2)."""
    from matplotlib.path import Path as MplPath

    off, down = net["off"], net["down"]
    n_reach = len(off) - 1
    xy = net["xy"].astype(np.float64)
    ring_lake, bbox, l_off = lakes["ring_lake"], lakes["bbox"], lakes["off"]
    empty = np.zeros(n_reach + 1, dtype=np.int64), np.zeros((0, 2), dtype=np.float32)
    if n_reach == 0 or len(bbox) == 0:
        return empty

    # Only reaches with a vertex near a lake are sampled
    cell = 0.1
    near = np.zeros((3602, 1802), dtype=bool)
    is_shore = np.ones(len(bbox), dtype=bool)
    is_shore[1:] = ring_lake[1:] != ring_lake[:-1]
    for x0, y0, x1, y1 in bbox[is_shore].astype(np.float64):
        cx0, cx1 = int(math.floor((x0 + 180.0) / cell)), int(math.floor((x1 + 180.0) / cell))
        cy0, cy1 = int(math.floor((y0 + 90.0) / cell)), int(math.floor((y1 + 90.0) / cell))
        near[max(cx0, 0) : cx1 + 3, max(cy0, 0) : cy1 + 3] = True  # (the grid is offset by one cell)
    owner = np.repeat(np.arange(n_reach), np.diff(off))
    vx = np.clip(np.floor((xy[:, 0] + 180.0) / cell).astype(np.int64) + 1, 0, 3601)
    vy = np.clip(np.floor((xy[:, 1] + 90.0) / cell).astype(np.int64) + 1, 0, 1801)
    cand = np.zeros(n_reach, dtype=bool)
    cand[owner[near[vx, vy]]] = True

    seg = np.diff(xy, axis=0)
    seg_km = np.hypot(seg[:, 0] * np.cos(np.radians(xy[:-1, 1])), seg[:, 1]) * 111.2
    cum = np.concatenate([[0.0], np.cumsum(seg_km)])
    reach_km = cum[np.maximum(off[1:] - 1, off[:-1])] - cum[off[:-1]]

    # ---- Sample the candidates: position, place along the reach in vertices, and in km
    s_off = np.zeros(n_reach + 1, dtype=np.int64)
    par_l, pts_l, km_l = [], [], []
    for r in np.nonzero(cand)[0]:
        v = xy[off[r] : off[r + 1]]
        if len(v) < 2:
            par = np.zeros(len(v))
        else:
            d = np.abs(np.diff(v, axis=0)).max(axis=1)
            k = np.maximum(1, np.ceil(d / LAKE_GAP_STEP_DEG)).astype(np.int64)
            frac = (np.arange(int(k.sum())) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k, k)
            par = np.append(np.repeat(np.arange(len(d)), k) + frac, float(len(d)))
        at = np.arange(len(v), dtype=np.float64)
        par_l.append(par)
        pts_l.append(np.stack([np.interp(par, at, v[:, 0]), np.interp(par, at, v[:, 1])], axis=1) if len(v) else np.zeros((0, 2)))
        km_l.append(np.interp(par, at, cum[off[r] : off[r + 1]] - cum[off[r]]) if len(v) else np.zeros(0))
        s_off[r + 1] = len(par)
    s_off = np.cumsum(s_off)
    if s_off[-1] == 0:
        return empty
    par, pts, km = np.concatenate(par_l), np.concatenate(pts_l), np.concatenate(km_l)
    del par_l, pts_l, km_l

    # ---- Which lake's water each sample is in (-1: none; an island is not water)
    key = (np.floor(pts[:, 0] / cell).astype(np.int64) + 4000) * 10000 + np.floor(pts[:, 1] / cell).astype(np.int64) + 2000
    order = np.argsort(key, kind="stable")
    uniq, start = np.unique(key[order], return_index=True)
    bins = {int(k): order[a:b] for k, a, b in zip(uniq, start, np.append(start[1:], len(order)))}
    lab = np.full(len(pts), -1, dtype=np.int64)
    for ring in range(len(bbox)):
        x0, y0, x1, y1 = (float(v) for v in bbox[ring])
        hit = [
            bins[k]
            for cx in range(int(math.floor(x0 / cell)), int(math.floor(x1 / cell)) + 1)
            for cy in range(int(math.floor(y0 / cell)), int(math.floor(y1 / cell)) + 1)
            if (k := (cx + 4000) * 10000 + cy + 2000) in bins
        ]
        if not hit:
            continue
        idx = np.concatenate(hit)
        lake = int(ring_lake[ring])
        if not is_shore[ring]:
            idx = idx[lab[idx] == lake]
        idx = idx[(pts[idx, 0] >= x0) & (pts[idx, 0] <= x1) & (pts[idx, 1] >= y0) & (pts[idx, 1] <= y1)]
        if len(idx):
            inside = MplPath(lakes["xy"][l_off[ring] : l_off[ring + 1]].astype(np.float64)).contains_points(pts[idx])
            lab[idx[inside]] = lake if is_shore[ring] else -1

    # ---- From each visit to a lake's water, down the river until that water comes back
    hide = np.zeros(len(pts), dtype=bool)
    whole = np.zeros(n_reach, dtype=bool)
    wet = np.zeros(n_reach, dtype=bool)
    wet[np.unique(np.repeat(np.arange(n_reach), np.diff(s_off))[lab >= 0])] = True
    for w in np.nonzero(wet)[0]:
        a, b = int(s_off[w]), int(s_off[w + 1])
        own = lab[a:b]
        for lake in np.unique(own[own >= 0]):
            at_lake = np.nonzero(own == lake)[0]
            first, last = int(at_lake[0]), int(at_lake[-1])
            hide[a + first : a + last + 1] |= own[first : last + 1] < 0
            gone = float(km[b - 1] - km[a + last])
            path: list[int] = []
            d = int(down[w])
            while d >= 0 and gone <= LAKE_GAP_MAX_KM and d not in path and d != w:
                da, db = int(s_off[d]), int(s_off[d + 1])
                back = np.nonzero(lab[da:db] == lake)[0]
                if len(back):
                    hide[a + last + 1 : b] |= own[last + 1 :] < 0
                    for mid in path:
                        ma, mb = int(s_off[mid]), int(s_off[mid + 1])
                        if mb > ma:
                            hide[ma:mb] |= lab[ma:mb] < 0
                        else:
                            whole[mid] = True
                    hide[da : da + int(back[0])] |= lab[da : da + int(back[0])] < 0
                    break
                path.append(d)
                gone += float(reach_km[d])
                d = int(down[d])

    # ---- As stretches of each reach
    gap_off = np.zeros(n_reach + 1, dtype=np.int64)
    gaps: list[tuple[float, float]] = []
    for r in np.nonzero(whole | cand)[0]:
        a, b = int(s_off[r]), int(s_off[r + 1])
        if whole[r]:
            gaps.append((0.0, float(max(off[r + 1] - off[r] - 1, 0))))
            gap_off[r + 1] = 1
            continue
        h = hide[a:b]
        if not h.any():
            continue
        edges = np.flatnonzero(np.diff(np.concatenate([[0], h.astype(np.int8), [0]])))
        p = par[a:b]
        for i0, i1 in zip(edges[0::2], edges[1::2] - 1):  # h[i0 : i1 + 1] is one stretch
            lo = 0.5 * (p[i0 - 1] + p[i0]) if i0 > 0 else float(p[0])
            hi = 0.5 * (p[i1] + p[i1 + 1]) if i1 + 1 < len(p) else float(p[-1])
            gaps.append((float(lo), float(hi)))
        gap_off[r + 1] = len(edges) // 2
    return np.cumsum(gap_off), np.asarray(gaps, dtype=np.float32).reshape(-1, 2)


def _with_lake_gaps(net: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """`net` with `gap_off` and `gap` (see lake_gaps), from a cache beside the network's."""
    cache = HYDRO_DIR / "rivers_lake_gaps.npz"
    mark = np.array([len(net["q"]), int(net["id"].sum())], dtype=np.int64)
    if cache.exists():
        with np.load(cache) as z:
            if np.array_equal(z["rules"], _GAP_RULES) and np.array_equal(z["network"], mark):
                return {**net, "gap_off": z["gap_off"], "gap": z["gap"]}
    gap_off, gap = lake_gaps(net, load_lakes())
    print(f"  river network: {len(gap)} stretches between two visits to a lake are not drawn", flush=True)
    np.savez(cache, rules=_GAP_RULES, network=mark, gap_off=gap_off, gap=gap)
    return {**net, "gap_off": gap_off, "gap": gap}


def _full_network() -> dict[str, np.ndarray]:
    """Every reach of HydroRIVERS as a network, with the summer warmth and ice at its head. Slow
    (millions of reaches): callers cache what they keep of it."""
    import shapefile

    paths = sorted(HYDRO_DIR.glob("HydroRIVERS_*/*.shp"))
    if not paths:
        raise SystemExit(f"Unpack HydroRIVERS (https://data.hydrosheds.org/file/HydroRIVERS/HydroRIVERS_v10_shp.zip) under {HYDRO_DIR}")
    shapes, q, ids, nxt = [], [], [], []
    for shp in paths:
        sf = shapefile.Reader(str(shp))
        for sr in sf.iterShapeRecords(fields=["HYRIV_ID", "NEXT_DOWN", "DIS_AV_CMS"]):
            shapes.append(np.asarray(sr.shape.points, dtype=np.float32))
            q.append(sr.record["DIS_AV_CMS"])
            ids.append(sr.record["HYRIV_ID"])
            nxt.append(sr.record["NEXT_DOWN"])
        print(f"  read {shp.name}: {len(shapes)} reaches so far", flush=True)
    full = build_network(shapes, q, ids, nxt)
    del shapes
    heads = full["xy"][full["off"][:-1]]
    full["summer_c"] = _summer_temperature(heads)
    full["ice"] = _ice_fraction(heads)
    return full


def load_rivers() -> dict[str, np.ndarray]:
    """The rivers the close-ups start from (glaciers have no say in them; the map draws
    `load_map_rivers`), as a network: vertices running downstream, `down` the index
    of the reach each one flows into (-1 at a mouth), `up_off` / `up_idx` the reaches flowing
    into each one. Built once from the whole of HydroRIVERS (see `drawn_reaches`) and cached;
    changing a rule in _DRAWN_RULES rebuilds it."""
    global _RIVERS
    if _RIVERS is not None:
        return _RIVERS
    cache = HYDRO_DIR / "rivers_drawn.npz"
    if cache.exists():
        with np.load(cache) as z:
            if np.array_equal(z["drawn_rules"], _DRAWN_RULES):
                _RIVERS = _with_lake_gaps({k: z[k] for k in z.files})
                return _RIVERS
    full = _full_network()
    keep = drawn_reaches(full, load_lakes())
    out = _subset(full, keep)
    out["drawn_rules"] = _DRAWN_RULES
    print(f"  river network: {int(keep.sum())} of {len(keep)} reaches are drawn", flush=True)
    np.savez(cache, **out)
    _RIVERS = _with_lake_gaps(out)
    return _RIVERS


def _map_rules(shares: Shares) -> np.ndarray:
    """What the map's network and its lake gaps depend on: their rules and the outlines the glacier
    shares were built from."""
    return np.concatenate([_MAP_RULES, _GAP_RULES, np.frombuffer(shares.identity, dtype=np.uint8)])


def _replace_npz(path: Path, **arrays: np.ndarray) -> None:
    """Write an .npz whole or not at all, whatever stops it and whoever else writes or reads it."""
    tmp = path.with_name(f"{path.stem}.{os.getpid()}.tmp.npz")
    np.savez(tmp, **arrays)
    tmp.replace(path)


def _gaps_differ(old: np.ndarray, old_gaps: tuple, new: np.ndarray, new_gaps: tuple) -> np.ndarray:
    """Which reaches have other lake gaps in one subset of the network than in the other. `old` and
    `new` are the masks of the subsets' reaches, and the gaps are what lake_gaps gave for each."""

    def stretches(keep: np.ndarray, gap_off: np.ndarray, gap: np.ndarray) -> set[tuple[int, float, float]]:
        reach = np.repeat(np.nonzero(keep)[0], np.diff(gap_off))
        return set(zip(reach.tolist(), gap[:, 0].tolist(), gap[:, 1].tolist()))

    out = np.zeros(len(old), dtype=bool)
    out[[r for r, _, _ in stretches(old, *old_gaps) ^ stretches(new, *new_gaps)]] = True
    return out


def _build_map_rivers(shares: Shares) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray]]:
    """The map's network with `changed_bbox`, and its lake gaps (see load_map_rivers)."""
    full = _full_network()
    full["on_glacier"] = _on_glacier(full, shares)
    full["tail_summer_c"] = _summer_temperature(full["xy"][full["off"][1:] - 1])
    lakes = load_lakes()
    old, new = drawn_reaches(full, lakes, glaciers=False), drawn_reaches(full, lakes)
    net = _subset(full, new)
    gaps = lake_gaps(net, lakes)
    changed = (old != new) | _gaps_differ(old, lake_gaps(_subset(full, old), lakes), new, gaps)
    net["changed_bbox"] = full["bbox"][changed]
    print(f"  the map's rivers: {int(new.sum())} of {len(new)} reaches are drawn, {int(changed.sum())} changed by glaciers", flush=True)
    return net, {"gap_off": gaps[0], "gap": gaps[1]}


def load_map_rivers() -> dict[str, np.ndarray]:
    """The rivers the map draws: a network like `load_rivers`, with mapped glaciers deciding which
    reaches are under ice too (see `_frozen`), and `changed_bbox` (k, 4), the lon/lat boxes of the
    reaches that this changes: drawn by one of the two rules and not by the other, or by both but
    with other lake gaps, since those follow the river through its neighbours. Cached in two files,
    built together and used only together; changing a rule in _MAP_RULES or _GAP_RULES or the
    glacier outlines rebuilds them. Stops when the glacier shares are not built."""
    global _MAP_RIVERS
    if _MAP_RIVERS is not None:
        return _MAP_RIVERS
    from earth_glaciers import load_shares

    shares = load_shares()
    rules = _map_rules(shares)
    net_cache, gap_cache = HYDRO_DIR / "rivers_map.npz", HYDRO_DIR / "rivers_map_lake_gaps.npz"
    if net_cache.exists() and gap_cache.exists():
        with np.load(net_cache) as z, np.load(gap_cache) as g:
            if np.array_equal(z["drawn_rules"], rules) and np.array_equal(g["rules"], rules):
                _MAP_RIVERS = {**{k: z[k] for k in z.files}, "gap_off": g["gap_off"], "gap": g["gap"]}
                return _MAP_RIVERS
    net, gaps = _build_map_rivers(shares)
    net["drawn_rules"] = rules
    _replace_npz(net_cache, **net)
    _replace_npz(gap_cache, rules=rules, **gaps)
    _MAP_RIVERS = {**net, **gaps}
    return _MAP_RIVERS


def stream_reaches(full: dict[str, np.ndarray], drawn_ids: np.ndarray, frozen: np.ndarray, min_cms: float) -> np.ndarray:
    """Which reaches of `full` are streams: not drawn on the map (`drawn_ids`), not frozen, of at least `min_cms`."""
    return (full["q"] >= min_cms) & ~frozen & ~np.isin(full["id"], drawn_ids)


def load_streams() -> dict[str, np.ndarray]:
    """The streams as a network like `load_rivers` (a stream that flows into a drawn river ends
    with `down` -1), without lake gaps. Cached; changing _STREAM_RULES or _DRAWN_RULES rebuilds it."""
    global _STREAMS
    if _STREAMS is not None:
        return _STREAMS
    cache = HYDRO_DIR / "rivers_streams.npz"
    if cache.exists():
        with np.load(cache) as z:
            # The drawn rules too: they say which reaches are the map's, and the streams are the others
            if np.array_equal(z["stream_rules"], _STREAM_RULES) and "drawn_rules" in z.files and np.array_equal(z["drawn_rules"], _DRAWN_RULES):
                _STREAMS = {k: z[k] for k in z.files}
                return _STREAMS
    full = _full_network()
    drawn = drawn_reaches(full, load_lakes())
    have = load_rivers()["id"]
    if set(full["id"][drawn].tolist()) != set(have.tolist()):
        raise SystemExit(f"HydroRIVERS now draws {int(drawn.sum())} reaches but rivers_drawn.npz holds {len(have)}: the streams must not overlap the map's")
    keep = stream_reaches(full, full["id"][drawn], _frozen(full), STREAMS_MIN_CMS)
    out = _subset(full, keep)
    out["stream_rules"] = _STREAM_RULES
    out["drawn_rules"] = _DRAWN_RULES
    print(f"  streams: {int(keep.sum())} of {len(keep)} reaches", flush=True)
    np.savez(cache, **out)
    _STREAMS = out
    return _STREAMS


def load_lakes() -> dict[str, np.ndarray]:
    """Lake rings of at least LAKE_MIN_KM2. `ring_lake` maps a ring to its lake; the first ring
    of a lake is its shore and the rest are islands."""
    cache = HYDRO_DIR / "lakes_index.npz"
    if cache.exists():
        with np.load(cache) as z:
            return {k: z[k] for k in z.files}
    import shapefile

    ensure_data()
    rings, ring_lake, elev, depth = [], [], [], []
    sf = shapefile.Reader(str(next(HYDRO_DIR.glob("HydroLAKES_*/*.shp"))))
    for i, rec in enumerate(sf.iterRecords(fields=["Lake_area", "Depth_avg", "Elevation"])):
        if rec["Lake_area"] < LAKE_MIN_KM2:
            continue
        shape = sf.shape(i)
        pts = np.asarray(shape.points, dtype=np.float64)
        parts = list(shape.parts) + [len(pts)]
        for a, b in zip(parts[:-1], parts[1:]):
            if b - a >= 4:
                rings.append(_thin(pts[a:b]))
                ring_lake.append(len(elev))
        elev.append(rec["Elevation"])
        depth.append(rec["Depth_avg"])
    off, xy, bbox = _pack(rings)
    out = {
        "off": off,
        "xy": xy,
        "bbox": bbox,
        "ring_lake": np.asarray(ring_lake, np.int32),
        "elev": np.asarray(elev, np.float32),
        "depth": np.asarray(depth, np.float32),
    }
    np.savez(cache, **out)
    print(f"  indexed {len(elev)} lakes", flush=True)
    return out


def _hits(bbox: np.ndarray, bounds: tuple[float, float, float, float]) -> np.ndarray:
    west, south, east, north = bounds
    rows = (bbox[:, 3] >= south) & (bbox[:, 1] <= north)
    cols = (bbox[:, 2] >= west) & (bbox[:, 0] <= east)
    # A tile at the 180 degree join reaches past it (west of -180 or east of 180): shapes on the
    # far side of the join lie there, at longitudes a full turn away
    if west < -180.0:
        cols |= bbox[:, 2] >= west + 360.0
    if east > 180.0:
        cols |= bbox[:, 0] <= east - 360.0
    return np.nonzero(rows & cols)[0]


def drop_thin_lake_parts(mask: np.ndarray) -> np.ndarray:
    """`mask` without its parts under 3 pixels wide (about 600 m on Earth's tiles).

    The explorer draws lake water on a grid half the tile's size, so a strip that thin is not
    drawn as water. Kept as lake, it was neither water nor river: HydroLAKES outlines Lake Havasu
    up the Colorado as a ragged strip a pixel wide, the river was not cut there, and the shore
    raised beside the strip stood as land down the middle of the river (34.55N 114.37W).
    Dropped, the river's own course runs through it and is cut like the rest of the river.
    Each pixel depends on its 5x5 neighbourhood alone, so tiles agree where they overlap."""
    return binary_opening(mask, structure=np.ones((3, 3), dtype=bool)) & mask


def real_lakes(
    elev: np.ndarray,
    frame: TileFrame,
    n: int,
    margin: int,
    v_scale: float,
    ice: np.ndarray | None = None,
    relief_at: Callable[[float, float], float] | None = None,
    *,
    inland_lake: Callable[[int], bool],
    in_sea: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Cut the real lakes of a padded tile into `elev` (world metres): a basin at each lake's
    real surface height. Returns (elev, lake mask, lake surface level).

    `ice` is BedMachine's ice fraction (grounded and floating) at each padded pixel, a function
    of position alone (earth_ice.ice_at; NaN or None where it does not speak). No lake is cut or
    drawn where it is LAKE_MAX_ICE or more: HydroLAKES outlines melt ponds on the ice shelves,
    and a basin cut there would read as sea through the ice.

    `frame` places the tile on the globe (earth_frame.TileFrame).

    `relief_at(lon, lat)` is the factor the ground's heights were stretched by at a point
    (TileFrame.relief_at), or None for 1 everywhere. A lake takes it at the first vertex of its
    shore, whichever tile reads it, so its level and depth are the same in every tile.

    `inland_lake(lake)` says whether a lake at or below sea level is inland (it keeps its own
    level, as the Dead Sea does) or a coastal lagoon (it takes the sea's).

    `in_sea[lake]` marks the lakes that lie in our sea (earth_bake.lakes_in_sea; None for none): they
    are left out whole. Their water is not drawn, and their raised shores would stand as islets."""
    from PIL import Image, ImageDraw

    pad_n = elev.shape[0]
    bounds = frame.bounds(n, margin)
    out = elev.astype(np.float32, copy=True)

    # ---- Lakes: a basin at the real surface height, shelving from the shore
    lakes = load_lakes()
    mask_img = Image.new("L", (pad_n, pad_n), 0)
    level_img = Image.new("F", (pad_n, pad_n), 0.0)
    depth_img = Image.new("F", (pad_n, pad_n), 0.0)
    draw_m, draw_l, draw_d = ImageDraw.Draw(mask_img), ImageDraw.Draw(level_img), ImageDraw.Draw(depth_img)
    min_px_area = 24.0  # ~6 cells of the 1K grid the solver works on
    for r in _hits(lakes["bbox"], bounds):
        px = frame.to_px(lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]], n, margin)
        lake = int(lakes["ring_lake"][r])
        if in_sea is not None and in_sea[lake]:
            continue
        shore = r == 0 or lakes["ring_lake"][r - 1] != lake
        poly = [(float(x), float(y)) for x, y in px]
        if not shore:
            draw_m.polygon(poly, fill=0)  # an island
            continue
        area = 0.5 * abs(float(np.dot(px[:-1, 0], px[1:, 1]) - np.dot(px[1:, 0], px[:-1, 1])))
        if area < min_px_area:
            continue
        real_level = float(lakes["elev"][lake])
        scale = v_scale
        if relief_at is not None:
            lon, lat = lakes["xy"][lakes["off"][r]]
            scale = v_scale * float(relief_at(float(lon), float(lat)))
        level = real_level * scale if real_level > 0.0 else max(real_level * 0.05, -55.0)
        if real_level <= 0.0 and inland_lake(lake):
            # An inland lake (the Dead Sea, Chott Melrhir): its shore keeps its true
            # height there, so the lake keeps its own. On the coast it is a lagoon at the sea's.
            level = real_level * scale
        draw_m.polygon(poly, fill=255)
        draw_l.polygon(poly, fill=level)
        draw_d.polygon(poly, fill=float(np.clip(float(lakes["depth"][lake]) * scale * 2.0, 1.5, 12.0)))
    lake_mask = np.asarray(mask_img) > 0
    if ice is not None:
        lake_mask &= ~(np.nan_to_num(ice, nan=0.0) >= LAKE_MAX_ICE)  # per pixel, so tiles agree
    lake_mask = drop_thin_lake_parts(lake_mask)
    lake_level = np.asarray(level_img, dtype=np.float32).copy()
    if lake_mask.any():
        inward = distance_transform_edt(lake_mask)
        bed = lake_level - np.clip(0.35 * inward, 0.3, np.asarray(depth_img, dtype=np.float32))
        out = np.where(lake_mask, bed, out).astype(np.float32)
        # The shore must stand above the water: lift ground beside the lake that the surface
        # detail left below it. A river mouth is cut back through this when its bed is carved.
        outward, nearest = distance_transform_edt(~lake_mask, return_indices=True)
        band = (~lake_mask) & (outward <= 6.0)
        near_level = lake_level[nearest[0], nearest[1]]
        out = np.where(band, np.maximum(out, near_level + 0.12), out).astype(np.float32)
        lake_level = np.where(lake_mask, lake_level, 0.0).astype(np.float32)

    return out, lake_mask, lake_level


# ---- Rivers from the network ---------------------------------------------------------------
#
# Everything below is local: what is worked out for a point of a river uses the network (which
# is global) and the ground within NETWORK_REACH_PX of it. A tile bakes with a margin wider than
# that, so two tiles work out the same river where they meet.

def _lasting_ice(ice: np.ndarray) -> np.ndarray:
    """Pixels under lasting ice, from the ice fraction carve_block takes (NaN, where nothing is known, is none)."""
    return np.nan_to_num(ice, nan=0.0) >= CARVE_MAX_ICE


def carve_block(lake: np.ndarray, ice: np.ndarray | None) -> np.ndarray | None:
    """Pixels no river bed is cut into (river_carve.carve_channels): lakes with a pixel around them,
    and lasting ice. A reach is drawn or not by the ice at its head, so one that starts on open ground
    runs on over a glacier or an ice shelf, and its bed there would be a slot of sea in the shelf.
    `ice` is the larger of BedMachine's fraction and the mapped glaciers' share per pixel (NaN or None
    where neither speaks), so tiles agree."""
    block = binary_dilation(lake, iterations=1) if lake.any() else np.zeros(lake.shape, dtype=bool)
    if ice is not None:
        block = block | _lasting_ice(ice)
    return block if block.any() else None


RIVER_WINDOW_PX = 32  # a river's bed is the lowest ground along this much of its course upstream
SNAP_PX = 3  # the lines sit on a coarser grid than the ground: move each point to the valley floor
SNAP_COST_M = 0.25  # per pixel moved, so a line on flat ground stays where it is
SMOOTH_CONTEXT = 8  # points of the reaches before and after that a reach is smoothed with
# A river's slope at a point is its water's fall over this many points either side. Taken over a
# whole reach instead, it would depend on how much of the reach a tile sees, and two tiles would
# cut the same river to different widths at their shared edge.
SLOPE_CONTEXT = 12
MAX_RIVER_WIDTH_M = 60.0
RIVER_RECESS_M = 0.15  # the drawn water sits this far below the bed's rim
VALLEY_SCAN_M = 72.0
# HydroRIVERS runs some rivers on over what our ground has as sea: down fjords, across bays, along beds
# that glaciers have left. The sea is drawn there already, so a river's water goes only this many points
# (about pixels) of its course out from open ground, and starts again at the next shore; it runs on over
# a stretch of sea no more than SEA_GAP_PX longer than that. See out_at_sea.
SEA_MOUTH_PX = 16
SEA_GAP_PX = 16


def out_at_sea(open_ground: np.ndarray, sea: np.ndarray) -> np.ndarray:
    """Which points of a course, in order downstream, are in the sea too far from land for the river's
    water to be drawn. `open_ground` and `sea` mark points; one that is neither (ice, a lake in the sea,
    a stretch not drawn for another reason) stops the river, so nothing starts in the water beyond it.
    A point's answer goes by the SEA_MOUTH_PX + SEA_GAP_PX points before it and SEA_GAP_PX after."""
    k = np.arange(len(sea))
    last = lambda where: np.maximum.accumulate(np.where(where, k, -1))  # noqa: E731
    shore, stop = last(open_ground), last(~open_ground & ~sea)
    fed = (shore >= 0) & (shore > stop)  # the water comes from open ground without a break
    out = sea & ~(fed & (k - shore <= SEA_MOUTH_PX))
    # A crossing is drawn whole when it is short: the next point that is not sea is open ground
    ahead = len(k) - 1 - last(~sea[::-1])[::-1]  # len(k) where there is none
    lands = np.append(open_ground, False)[ahead]
    return out & ~(fed & lands & (ahead - shore - 1 <= SEA_MOUTH_PX + SEA_GAP_PX))


def network_reach_px(world_m_per_px: float) -> int:
    """Pixels of ground around a tile that its rivers depend on (see MARGIN_PX in earth_bake)."""
    from river_carve import reach_px

    scan = int(math.ceil(VALLEY_SCAN_M / world_m_per_px))
    along = RIVER_WINDOW_PX + 3 * SMOOTH_CONTEXT + SLOPE_CONTEXT
    bank = reach_px(MAX_RIVER_WIDTH_M, world_m_per_px)
    at_sea = SEA_MOUTH_PX + SEA_GAP_PX + SMOOTH_CONTEXT  # out_at_sea, of points smoothed with their neighbours
    return bank + max(along, at_sea) + max(SNAP_PX, scan // 4) + 2


def river_width_m(q_cms: float, slope):
    """(width by discharge alone, width on this slope), world metres. Far wider than true scale:
    at a hundred metres a pixel a real river would not show. Steep rivers run narrow. `slope`
    may be an array (one per point), and the second width is then one too."""
    w_q = 2.2 + 1.3 * q_cms**0.38
    slope_factor = np.clip((0.045 / np.clip(slope, 0.004, 0.38)) ** 0.24, 0.62, 2.35)
    return w_q, w_q * slope_factor


def network_rivers(
    ground: np.ndarray,
    lake_mask: np.ndarray,
    lake_level: np.ndarray,
    frame: TileFrame,
    n: int,
    margin: int,
    world_m_per_px: float,
    ice: np.ndarray | None = None,
    land: np.ndarray | None = None,
    filled: np.ndarray | None = None,
) -> tuple[list[tuple[np.ndarray, np.ndarray, np.ndarray]], list[dict], list[tuple[np.ndarray, np.ndarray, np.ndarray]]]:
    """The rivers of a padded tile placed on the globe by `frame` (earth_frame.TileFrame), from
    the global network.

    Returns (courses for river_carve.carve_channels, smallest first; the tile's rivers for the
    explorer to draw as water, in tile world coordinates; the courses again, with no water where the
    sea hides it, for the river mask: the first list itself when that is nowhere).
    `ice`: the larger of BedMachine's fraction and the mapped glaciers' share per pixel. No water is drawn on lasting ice, as no bed is cut there
    (carve_block): a river that runs onto a glacier ends at its edge.
    `land`: what is not sea (final_land; ground below sea level that the sea does not reach is land).
    With it no water is drawn in the sea but for a short mouth (out_at_sea). The bed is still cut
    there, under the sea: a lake half in the sea keeps its raised shore, and one that no river cuts
    through would stand in it as a ring of land with a lake inside.
    `filled`: pixels of that sea the finished tile has as dry ground (dry_landlocked_basins). Water is
    drawn on them, but they feed no mouth beyond: only this tile knows them, and a neighbour would not
    see why a river goes on.
    """
    net = load_map_rivers()
    off, xy, q, down, up_off, up_idx = (net[k] for k in ("off", "xy", "q", "down", "up_off", "up_idx"))
    pad_n = ground.shape[0]
    # Which reaches exist is decided by the network alone, never by the tile
    # load_map_rivers has already left out what is not drawn; a network built by hand has not
    drawn = np.ones(len(q), dtype=bool) if "drawn_rules" in net else drawn_reaches(net, None)
    hits = _hits(net["bbox"], frame.bounds(n, margin))
    hits = hits[drawn[hits]]
    if len(hits) == 0:
        return [], [], []
    level_or_ground = np.where(lake_mask, lake_level, ground).astype(np.float32)

    dy, dx = np.mgrid[-SNAP_PX : SNAP_PX + 1, -SNAP_PX : SNAP_PX + 1]
    dist = np.hypot(dy, dx).ravel()
    keep = np.argsort(dist, kind="stable")[: int((dist <= SNAP_PX + 0.01).sum())]
    snap_off = np.stack([dy.ravel()[keep], dx.ravel()[keep]], axis=1)
    snap_cost = (dist[keep] * SNAP_COST_M).astype(np.float32)

    def ups(r: int) -> np.ndarray:
        u = up_idx[up_off[r] : up_off[r + 1]]
        return u[drawn[u]]

    def main_up(r: int) -> int:
        u = ups(r)
        return -1 if len(u) == 0 else int(u[int(np.argmax(q[u]))])

    def dn(r: int) -> int:
        d = int(down[r])
        return d if d >= 0 and drawn[d] else -1

    memo: dict[tuple[str, int], object] = {}

    def cached(name: str, r: int, make):
        key = (name, r)
        if key not in memo:
            memo[key] = make(r)
        return memo[key]

    def with_context(r: int, fn, reach: int = SMOOTH_CONTEXT) -> tuple[np.ndarray, int, int]:
        """`fn` of the reach with `reach` points of the course before and after it (the reaches
        share their end points). Smoothing reaches no further than that, so a reach and the
        next one are smoothed alike where they join."""
        own = fn(r)
        before: list[np.ndarray] = []
        need, u = reach, main_up(r)
        while need > 0 and u >= 0:
            part = fn(u)[:-1][-need:]
            before.insert(0, part)
            need -= len(part)
            u = main_up(u)
        after: list[np.ndarray] = []
        need, d = reach, dn(r)
        while need > 0 and d >= 0:
            part = fn(d)[1:][:need]
            after.append(part)
            need -= len(part)
            d = dn(d)
        start = sum(len(p) for p in before)
        return np.concatenate(before + [own] + after), start, len(own)

    def _line(r: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """The reach's vertices in pixels, the distance along them, and where its points sit along it."""
        px = frame.to_px(xy[off[r] : off[r + 1]], n, margin)
        s = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(px[:, 0]), np.diff(px[:, 1])))])
        return px, s, np.linspace(0.0, s[-1], max(2, int(math.ceil(s[-1])) + 1))

    gap_off, gap = net.get("gap_off"), net.get("gap")

    def _skipped(r: int) -> np.ndarray:
        """The reach's points that lie between two visits to one lake's water (lake_gaps), and
        two more either side: the tile's lake pixels and the lake's outline differ by about one."""
        _, s, t = _line(r)
        out = np.zeros(len(t), dtype=bool)
        if gap_off is None or gap_off[r] == gap_off[r + 1]:
            return out
        along = np.interp(t, s, np.arange(len(s), dtype=np.float64)) if s[-1] > 0.0 else np.zeros(len(t))
        # A point on a stretch's end is in it: each tile places the points from its own pixel
        # coordinates, a rounding error apart, and neighbours must hide the same ones
        for a, b in gap[gap_off[r] : gap_off[r + 1]]:
            out |= (along >= a - LAKE_GAP_END_SLACK) & (along <= b + LAKE_GAP_END_SLACK) if s[-1] > 0.0 else True
        return binary_dilation(out, iterations=2)

    iced = None if ice is None else _lasting_ice(ice)
    sea = None if land is None else ~land & ~lake_mask  # a lake is a lake wherever it lies
    open_ground = land if iced is None or land is None else land & ~iced

    def _drawn_at(r: int, where: np.ndarray) -> np.ndarray:
        """`where` at the pixel of each of the reach's points; False on a stretch lake_gaps marks and
        outside the tile's view."""
        # Halves round up, the same way in every tile (see carve_channels)
        rc = np.floor(course(r) + (0.5 + 1e-6)).astype(np.int64)
        ok = ((rc >= 0) & (rc < pad_n)).all(axis=1)
        out = np.zeros(len(rc), dtype=bool)
        out[ok] = where[rc[ok, 0], rc[ok, 1]]
        return out & ~_skipped(r)

    def in_sea(r: int) -> np.ndarray:
        return cached("sea", r, lambda r: _drawn_at(r, sea))

    def ashore(r: int) -> np.ndarray:
        return cached("ashore", r, lambda r: _drawn_at(r, open_ground))

    def _hidden(r: int) -> np.ndarray:
        """The reach's points where the sea hides the river (out_at_sea)."""
        if sea is None or not in_sea(r).any():
            return np.zeros(len(course(r)), dtype=bool)
        reach = SEA_MOUTH_PX + SEA_GAP_PX + 1
        wet, i0, m = with_context(r, in_sea, reach)
        dry, _, _ = with_context(r, ashore, reach)
        out = out_at_sea(dry, wet)[i0 : i0 + m]
        return out if filled is None else out & ~_drawn_at(r, filled)

    def hidden(r: int) -> np.ndarray:
        return cached("hidden", r, _hidden)

    def cut_water(r: int) -> np.ndarray:
        return cached("cut", r, lambda r: np.where(_skipped(r), np.inf, water(r)))

    def shown_water(r: int) -> np.ndarray:
        return np.where(hidden(r), np.inf, cut_water(r))

    def _snapped(r: int) -> np.ndarray:
        px, s, t = _line(r)
        if s[-1] <= 0.0:
            rc = np.repeat(px[:1, ::-1], 2, axis=0).astype(np.float64)
        else:
            rc = np.stack([np.interp(t, s, px[:, 1]), np.interp(t, s, px[:, 0])], axis=1)
        ir, ic = np.rint(rc[:, 0]).astype(np.int64), np.rint(rc[:, 1]).astype(np.int64)
        ok = (ir >= SNAP_PX) & (ir < pad_n - SNAP_PX) & (ic >= SNAP_PX) & (ic < pad_n - SNAP_PX)
        if ok.any():
            a, b = ir[ok], ic[ok]
            best = np.argmin(ground[a[:, None] + snap_off[:, 0], b[:, None] + snap_off[:, 1]] + snap_cost, axis=1)
            in_lake = lake_mask[a, b]
            rc[ok, 0] = np.where(in_lake, rc[ok, 0], a + snap_off[best, 0])
            rc[ok, 1] = np.where(in_lake, rc[ok, 1], b + snap_off[best, 1])
        return rc

    def snapped(r: int) -> np.ndarray:
        return cached("snap", r, _snapped)

    def _course(r: int) -> np.ndarray:
        ext, i0, m = with_context(r, snapped)
        return gaussian_filter1d(ext, sigma=2.0, axis=0, mode="nearest", truncate=3.0)[i0 : i0 + m]

    def course(r: int) -> np.ndarray:
        return cached("course", r, _course)

    def _floor(r: int) -> np.ndarray:
        """Ground under each point (a lake's surface inside a lake); inf outside the tile's view."""
        rc = course(r)
        ir, ic = np.rint(rc[:, 0]).astype(np.int64), np.rint(rc[:, 1]).astype(np.int64)
        ok = (ir >= 0) & (ir < pad_n) & (ic >= 0) & (ic < pad_n)
        g = np.full(len(rc), np.inf)
        g[ok] = level_or_ground[ir[ok], ic[ok]]
        return g

    def floor(r: int) -> np.ndarray:
        return cached("floor", r, _floor)

    win = RIVER_WINDOW_PX

    low_memo: dict[int, np.ndarray] = {}

    def lowest_upstream(r: int, need: int) -> np.ndarray:
        """[j]: the lowest floor over the last j + 1 points of the course ending where `r` ends,
        for j < need. Looks only as far upstream as `need` asks: a long river is thousands of
        short reaches."""
        have = low_memo.get(r)
        if have is not None and len(have) >= need:
            return have[:need]
        g = floor(r)
        rev = np.minimum.accumulate(g[::-1])
        out = np.full(need, rev[-1])
        out[: min(need, len(g))] = rev[:need]
        if len(g) < need:
            rem = need - len(g)
            best = np.full(rem, np.inf)
            for u in ups(r):
                best = np.minimum(best, lowest_upstream(int(u), rem))
            out[len(g) :] = np.minimum(rev[-1], best)
        low_memo[r] = out
        return out

    def _bed(r: int) -> np.ndarray:
        g = floor(r)
        padded = np.concatenate([np.full(win, np.inf), g])
        b = np.lib.stride_tricks.sliding_window_view(padded, win + 1).min(axis=1)
        head = min(win, len(g))
        for u in ups(r):
            # Point k looks win - k points past the start of the reach
            b[:head] = np.minimum(b[:head], lowest_upstream(int(u), win)[::-1][:head])
        return b

    def bed(r: int) -> np.ndarray:
        return cached("bed", r, _bed)

    def _water(r: int) -> np.ndarray:
        ext, i0, m = with_context(r, bed)
        fin = np.isfinite(ext)
        num = gaussian_filter1d(np.where(fin, ext, 0.0), sigma=1.5, mode="nearest", truncate=3.0)
        den = gaussian_filter1d(fin.astype(np.float64), sigma=1.5, mode="nearest", truncate=3.0)
        sm = np.where(den > 1e-6, num / np.maximum(den, 1e-6), np.inf)[i0 : i0 + m]
        wy = np.minimum(sm, bed(r))
        # Never under the sea's surface, except in a basin below sea level: where the ground all
        # along this stretch of the course is. (A hole in the source a few pixels long is not one.)
        ext, i0, m = with_context(r, floor)
        highest = maximum_filter1d(ext, size=2 * SMOOTH_CONTEXT + 1, mode="nearest")[i0 : i0 + m]
        return np.maximum(wy, np.minimum(highest, -0.25))

    def water(r: int) -> np.ndarray:
        return cached("water", r, _water)

    scan_steps = np.arange(1, max(4, int(round(VALLEY_SCAN_M / world_m_per_px))) + 1, dtype=np.float64)[None, :]

    def _slope(r: int) -> np.ndarray:
        """At each point: the water's fall over SLOPE_CONTEXT points either side (fewer at a
        spring or a mouth), per metre along the course; 0 where the tile cannot see both ends."""
        wy, i0, m = with_context(r, water, SLOPE_CONTEXT)
        rc, _, _ = with_context(r, course, SLOPE_CONTEXT)
        along = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(rc[:, 0]), np.diff(rc[:, 1])))]) * world_m_per_px
        k = np.arange(i0, i0 + m)
        a, b = np.maximum(k - SLOPE_CONTEXT, 0), np.minimum(k + SLOPE_CONTEXT, len(wy) - 1)
        with np.errstate(invalid="ignore"):
            fall = np.where(np.isfinite(wy[a]) & np.isfinite(wy[b]), wy[a] - wy[b], 0.0)
        return np.clip(fall / np.maximum(along[b] - along[a], world_m_per_px), 0.0, 1.0)

    def _width_raw(r: int) -> np.ndarray:
        wy, rc = water(r), course(r)
        m = len(rc)
        w_q, w_phys = river_width_m(float(q[r]), cached("slope", r, _slope))
        # How wide the valley floor is here: rays to either side until the ground stands well
        # above the water. A river fills a broad valley but does not climb a canyon's walls.
        i0, i1 = np.maximum(np.arange(m) - 1, 0), np.minimum(np.arange(m) + 1, m - 1)
        dr, dc = rc[i1, 0] - rc[i0, 0], rc[i1, 1] - rc[i0, 1]
        tl = np.maximum(np.hypot(dr, dc), 1e-6)
        nr, nc = -dc / tl, dr / tl
        tol = 1.8 + 3.2 * float(np.clip(q[r] / 20000.0, 1e-5, 1.0)) ** 0.35
        valley = np.zeros(m)
        for sign in (-1.0, 1.0):
            sr = np.rint(rc[:, 0:1] + sign * nr[:, None] * scan_steps).astype(np.int64)
            sc = np.rint(rc[:, 1:2] + sign * nc[:, None] * scan_steps).astype(np.int64)
            oob = (sr < 0) | (sr >= pad_n) | (sc < 0) | (sc >= pad_n)
            blocked = oob | ((ground[np.clip(sr, 0, pad_n - 1), np.clip(sc, 0, pad_n - 1)] - wy[:, None]) > tol)
            clear = np.where(blocked.any(axis=1), np.maximum(np.argmax(blocked, axis=1), 1), scan_steps.shape[1])
            valley += clear * world_m_per_px
        w = np.minimum(w_phys, np.maximum(valley * 0.72, w_q * 0.62))
        return np.clip(np.where(np.isfinite(wy), w, w_q), 1.6, MAX_RIVER_WIDTH_M)

    def width_raw(r: int) -> np.ndarray:
        return cached("wraw", r, _width_raw)

    def _width(r: int) -> np.ndarray:
        ext, i0, m = with_context(r, width_raw)
        return np.clip(gaussian_filter1d(ext, sigma=2.2, mode="nearest", truncate=3.0)[i0 : i0 + m], 1.6, MAX_RIVER_WIDTH_M)

    def width(r: int) -> np.ndarray:
        return cached("width", r, _width)

    order = hits[np.lexsort((net["id"][hits], q[hits]))]  # the biggest stamped last, on top
    courses = [(course(int(r)), cut_water(int(r)), width(int(r))) for r in order]
    masked = courses
    if any(hidden(int(r)).any() for r in order):
        masked = [(rc, shown_water(int(r)), w) for r, (rc, _, w) in zip(order, courses)]

    # ---- The water the explorer draws: reaches joined into long runs, cut to this tile
    in_tile = set(int(r) for r in hits)

    def carries_on(r: int) -> int:
        d = dn(r)
        return d if d in in_tile and main_up(d) == r else -1

    continued = {carries_on(r) for r in in_tile}
    lo, hi = margin - 1.0, margin + n
    span = world_m_per_px * (n - 1)
    rivers: list[dict] = []
    for start in sorted(in_tile - continued, key=lambda r: (-float(q[r]), int(net["id"][r]))):
        chain, r = [], start
        while r >= 0:
            chain.append(r)
            r = carries_on(r)
        rc = np.concatenate([course(r)[(1 if k else 0) :] for k, r in enumerate(chain)])
        wy = np.concatenate([shown_water(r)[(1 if k else 0) :] for k, r in enumerate(chain)])
        wd = np.concatenate([width(r)[(1 if k else 0) :] for k, r in enumerate(chain)])
        sl = np.concatenate([cached("slope", r, _slope)[(1 if k else 0) :] for k, r in enumerate(chain)])
        at_sea = np.concatenate([hidden(r)[(1 if k else 0) :] for k, r in enumerate(chain)])
        ir = np.clip(np.rint(rc[:, 0]).astype(np.int64), 0, pad_n - 1)
        ic = np.clip(np.rint(rc[:, 1]).astype(np.int64), 0, pad_n - 1)
        inside = (rc[:, 0] >= lo) & (rc[:, 0] <= hi) & (rc[:, 1] >= lo) & (rc[:, 1] <= hi) & np.isfinite(wy)
        if iced is not None:
            inside &= ~iced[ir, ic]
        in_lake = inside & lake_mask[ir, ic]
        show = inside & ~in_lake
        y = np.where(in_lake, lake_level[ir, ic], wy - RIVER_RECESS_M)
        edges = np.flatnonzero(np.diff(np.concatenate([[0], show.astype(np.int8), [0]])))
        for a, b in zip(edges[0::2], edges[1::2]):  # show[a:b] is one run
            from_lake = a > 0 and in_lake[a - 1]
            to_lake = b < len(show) and in_lake[b]
            a2, b2 = (a - 1 if from_lake else a), (b + 1 if to_lake else b)
            if b2 - a2 < 2:
                continue
            if from_lake:
                source = "lake"
            elif a == 0 and len(ups(start)) == 0:
                source = "spring"
            else:
                source = "inflow"
            if to_lake:
                dest = "lake"
            elif b == len(show):
                # A tributary whose river is hidden where it joins it ends in the sea as well
                d = dn(chain[-1])
                ends_at_sea = wy[-1] <= 0.0 if d < 0 else hidden(d)[0]
                dest = "sea" if ends_at_sea else "confluence"
            else:
                dest = "sea" if at_sea[b] else "edge"
            pts = [
                [
                    round(((rc[i, 1] - margin) / (n - 1) - 0.5) * span, 2),
                    round(((rc[i, 0] - margin) / (n - 1) - 0.5) * span, 2),
                    round(float(y[i]), 2),
                    round(float(wd[i]), 2),
                    round(float(sl[i]), 3),
                ]
                for i in range(a2, b2)
            ]
            rivers.append({"source": source, "dest": dest, "startLake": 0, "destLake": 0, "q": round(float(q[chain[-1]]), 1), "points": pts})
    return courses, rivers, masked


def seeded_lakes(
    ground: np.ndarray,
    lake_mask: np.ndarray,
    lake_level: np.ndarray,
    world_span_m: float,
    grid: int = 1024,
    inland: np.ndarray | None = None,
) -> tuple[np.ndarray, list[dict], int]:
    """The explorer's lakes for a (cropped) tile whose lakes are known in advance: the lake
    mask at the tile's size, and each lake's flat surface as cells of a `grid`-sized raster, in
    the form solve_physical_hydrology writes them."""
    n = ground.shape[0]
    g = min(n, grid)
    f = g / float(n)
    elev = zoom(ground, f, order=1).astype(np.float32) if g != n else ground
    mask = zoom(lake_mask.astype(np.uint8), f, order=0) > 0 if g != n else lake_mask
    level = zoom(lake_level.astype(np.float32), f, order=0) if g != n else lake_level
    conn8 = np.ones((3, 3), dtype=int)
    sea_lbl, _ = label(elev <= 0.0, structure=conn8)
    border = set(np.unique(np.concatenate([sea_lbl[0], sea_lbl[-1], sea_lbl[:, 0], sea_lbl[:, -1]])))
    border.discard(0)
    is_ocean = np.isin(sea_lbl, list(border))
    if inland is not None:  # dry ground below sea level is not ocean, though it may reach the edge
        is_ocean &= ~(zoom(inland.astype(np.uint8), f, order=0) > 0 if g != n else inland)
    lbl, count = label(mask & ~is_ocean, structure=conn8)
    lake_id = np.zeros((g, g), dtype=np.int32)
    lakes: list[dict] = []
    for cid in range(1, count + 1):
        comp = lbl == cid
        # A piece on the tile's edge is the end of a lake whose body is next door, and the two tiles
        # must agree on the row they share: it is kept however small
        on_edge = comp[0].any() or comp[-1].any() or comp[:, 0].any() or comp[:, -1].any()
        if int(comp.sum()) < 4 and not on_edge:
            continue
        lid = len(lakes) + 1
        lake_id[comp] = lid
        lvl = float(np.percentile(level[comp], 25))
        lakes.append({"id": lid, "level": round(lvl, 2), "comp": comp})
    out: list[dict] = []
    for lake in lakes:
        comp, lvl, lid = lake["comp"], lake["level"], lake["id"]
        others = (lake_id > 0) & (lake_id != lid)
        ring = binary_dilation(comp, iterations=1, structure=conn8) & ~comp & ~is_ocean & ~others & (elev >= lvl - 0.15)
        cells = [[int(r), int(c), round(max(lvl - float(elev[r, c]), 0.0), 2)] for r, c in np.argwhere(comp | ring)]
        rc = np.argwhere(comp)
        out.append(
            {
                "id": lid,
                "level": lvl,
                "areaCells": int(comp.sum()),
                "maxDepth": round(float(np.maximum(lvl - elev[comp], 0.06).max()), 2),
                "cx": round((float(rc[:, 1].mean()) / (g - 1) - 0.5) * world_span_m, 2),
                "cz": round((float(rc[:, 0].mean()) / (g - 1) - 0.5) * world_span_m, 2),
                "cells": cells,
            }
        )
    lake_u8 = (lake_id > 0).astype(np.float32) * 255.0
    if g != n:
        lake_u8 = zoom(lake_u8, n / float(g), order=1)
    return np.clip(lake_u8, 0, 255).astype(np.uint8), out, g
