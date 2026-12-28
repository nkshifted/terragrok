"""Bake a close-up of one place on Earth as a world of its own. A prototype.

An Earth tile (earth_bake.py) shows some 350-500 km, so the explorer stands 130 m tall beside
its mountains and crosses the Matterhorn in two seconds. A close-up is the same 4800 world
units wide but shows a few tens of kilometres, from elevation data that much finer, so a
mountain is as big against the explorer as it should feel.

A close-up is not part of the seamless planet: it has no neighbours, so its rivers are solved
on the tile alone, the way a demo world's are. Its lakes are the real ones (HydroLAKES).

    uv run --extra diffusion python experiments/earth_closeup.py --all            # the kept ones (CLOSEUPS)
    uv run --extra diffusion python experiments/earth_closeup.py matterhorn       # one of them
    uv run --extra diffusion python experiments/earth_closeup.py k2 35.88,76.51 --km 45   # try a new place

The baked close-ups and their list (earth_closeups.json) are tracked in git, unlike the planet's
tiles: there are few of them, and the Earth map links to them.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from scipy.ndimage import distance_transform_edt, gaussian_filter, map_coordinates, zoom

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_bake import (  # noqa: E402
    CACHE_DIR,
    CHELSA_URL,
    DETAIL_SEED,
    MAX_SLOPE_DEG,
    INLAND_MASK,
    SEA_MIN_DEPTH,
    final_land,
)
import det_math  # noqa: E402
import earth_copernicus  # noqa: E402
import closeup_glaciers  # noqa: E402
from earth_glaciers import load_shares  # noqa: E402
from earth_grid import EARTH_CIRCUMFERENCE_M, MAX_LAT_DEG, WORLD_SPAN_M  # noqa: E402
from earth_ice import apply_ice, ice_at  # noqa: E402
import earth_source  # noqa: E402
from earth_hydro import RIVER_MIN_CMS, _hits, load_lakes, load_rivers, load_streams, q_min_cms  # noqa: E402
from paths import VIEWER_WORLDS_DIR  # noqa: E402
from tile_pack import pack_heights, pack_planes  # noqa: E402

TILE_PX = 2048
MARGIN_PX = 64
# Heights against ground distance. The planet's tiles draw mountains 2-3x taller than true;
# close up they need far less help, and steep faces must stay climbable.
VERTICAL_EXAGGERATION = 1.5
LAPSE_C_PER_M = -0.0065  # the climate data is a kilometre coarse: refine it by height
# Heights are stored in 16-bit steps of this from just under the lowest ground: 3 cm, and room
# for 2 km of world units (Everest's close-up spans 940)
HEIGHT_STEP = 1.0 / 32.0
MANIFEST_NAME = "earth_closeups.json"  # what the Earth map lists; tracked in git with the worlds

# The close-ups that are kept. `--all` bakes them; add one here to keep it.
CLOSEUPS: dict[str, dict] = {
    "matterhorn": {"title": "Matterhorn", "lat": 45.9766, "lon": 7.6585, "km": 45.0},
    "everest": {"title": "Everest", "lat": 27.9881, "lon": 86.9250, "km": 45.0},
    "grand_canyon": {"title": "Grand Canyon", "lat": 36.10, "lon": -112.10, "km": 45.0, "red_rock": 0.9},
    "fuji": {"title": "Mount Fuji", "lat": 35.3606, "lon": 138.7274, "km": 45.0},
    "kilimanjaro": {"title": "Kilimanjaro", "lat": -3.0674, "lon": 37.3556, "km": 60.0},
    "lake_como": {"title": "Lake Como", "lat": 45.99, "lon": 9.26, "km": 45.0},  # first made from the explorer
    "mt_ranier": {"title": "Mt. Ranier", "lat": 46.51894705193738, "lon": -121.8313941279955, "km": 140.0},  # made from the explorer
}


def window_centre(lon: float, lat: float) -> tuple[float, float]:
    """earth_grid.lonlat_to_merc, with det_math's log and sin / cos so the browser bake gets the same
    bits (the map tiles keep earth_grid's)."""
    u = ((lon + 180.0) / 360.0) % 1.0
    return u, float(det_math.merc_v(max(-MAX_LAT_DEG, min(MAX_LAT_DEG, lat))))


def _lonlat(u: float, v: float) -> tuple[float, float]:
    """earth_grid.merc_to_lonlat, with det_math's latitude."""
    return float(u) * 360.0 - 180.0, float(det_math.merc_lat(float(v)))


def read_ground(u: np.ndarray, v: np.ndarray, real_m_per_px: float) -> tuple[np.ndarray, np.ndarray]:
    """`(elev_m float32, land bool)` at Mercator positions u (columns) x v (rows), from the prepared ground
    (GLO-30 where a pixel is under FINE_BELOW_M across, else GLO-90) and depth, as the map tiles read them."""
    which = "30" if real_m_per_px < earth_copernicus.FINE_BELOW_M else "90"
    lons = np.asarray(u, dtype=np.float64) * 360.0 - 180.0
    lats = det_math.merc_lat(np.asarray(v, dtype=np.float64))
    lon, lat = np.meshgrid(lons, lats)
    earth_source.ensure_cut(which, lon, lat, real_m_per_px)
    elev, land = earth_source.sample(lon.ravel(), lat.ravel(), real_m_per_px, earth_source.ground(which), earth_source.depth(), det=True)
    print(f"  ground: the {which} m set, {real_m_per_px:.1f} m per pixel", flush=True)
    return elev.reshape(lat.shape), land.reshape(lat.shape)


def closeup_heights(elev_m: np.ndarray, land: np.ndarray, units_per_m: float) -> np.ndarray:
    """World heights: land to scale; the sea bed at half its real depth, always clear of the surface."""
    scaled = elev_m * units_per_m
    return np.where(land, scaled, np.minimum(scaled * 0.5, -SEA_MIN_DEPTH)).astype(np.float32)


class ReliefTooGreat(ValueError):
    """The window's heights do not fit the 16-bit height file."""


SEA_TOO_DEEP = "the sea here is too deep for a close-up this small: try a larger one"


def check_relief(carved: np.ndarray, land: np.ndarray | None = None) -> float:
    """The height offset the file starts from (just under the lowest ground), or ReliefTooGreat.

    `land` (the window's land mask) says whether the lowest point is sea: then a larger close-up,
    with more world units per metre to spare, is what helps, and the message says so."""
    height_offset = float(math.floor(float(carved.min())) - 8.0)
    if float(carved.max()) - height_offset >= 65535 * HEIGHT_STEP:
        if land is not None and not bool(np.asarray(land).ravel()[int(np.argmin(carved))]):
            raise ReliefTooGreat(SEA_TOO_DEEP)
        raise ReliefTooGreat("relief too great for the packed heights")
    return height_offset


def _read_wrapped(ds, win) -> tuple[np.ndarray, int]:
    """Band 1 in a window that may leave the raster: `(values, first row)`. The columns past the -180
    or +180 edge are read from the other side, where the raster goes round the globe; rows past its
    top or bottom are left out (CHELSA stops at 84 N), so the first row may be below the window's."""
    from rasterio.windows import Window

    row0 = min(max(int(win.row_off), 0), ds.height - 1)
    row1 = max(min(int(win.row_off + win.height), ds.height), row0 + 1)
    cols = np.arange(int(win.col_off), int(win.col_off + win.width))
    cols = cols % ds.width if round(ds.width * ds.transform.a) == 360 else np.clip(cols, 0, ds.width - 1)
    cut = np.flatnonzero(np.diff(cols) < 0) + 1  # where the window crosses the join
    parts = [ds.read(1, window=Window(int(c[0]), row0, int(c[-1] - c[0]) + 1, row1 - row0))[:, c - c[0]] for c in np.split(cols, cut)]
    return np.concatenate(parts, axis=1), row0


def read_climate(u: np.ndarray, v: np.ndarray) -> dict[str, np.ndarray]:
    """CHELSA temperature, precipitation and seasonality at Mercator positions u (columns) x v (rows),
    bilinear. North of the raster's top (84 N) its top row is held."""
    import rasterio
    from rasterio.windows import from_bounds

    lons = np.asarray(u, dtype=np.float64) * 360.0 - 180.0
    lats = det_math.merc_lat(v)
    out: dict[str, np.ndarray] = {}
    for key, name in (("temp", "bio1"), ("precip", "bio12"), ("season", "bio4")):
        url = CHELSA_URL.format(name=name)
        local = CACHE_DIR / "chelsa" / url.rsplit("/", 1)[1]
        with rasterio.open(str(local) if local.exists() else "/vsicurl/" + url) as ds:
            west, east, south, north = lons[0] - 0.1, lons[-1] + 0.1, lats[-1] - 0.1, lats[0] + 0.1
            win = from_bounds(west, south, east, north, ds.transform).round_offsets().round_lengths()
            raw, row0 = _read_wrapped(ds, win)
            val = raw.astype(np.float32) * float(ds.scales[0]) + float(ds.offsets[0])
            tr = ds.window_transform(win)
            top = tr.f + (row0 - win.row_off) * tr.e  # of the first row read
            rr, cc = np.meshgrid((lats - top) / tr.e - 0.5, (lons - tr.c) / tr.a - 0.5, indexing="ij")
            out[key] = map_coordinates(val, [rr, cc], order=1, mode="nearest").astype(np.float32)
    return out


def real_lakes(elev: np.ndarray, u: np.ndarray, v: np.ndarray, units_per_m: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Cut the HydroLAKES lakes inside the window into `elev` (world units), as earth_hydro does."""
    from PIL import Image, ImageDraw

    lakes = load_lakes()
    n = elev.shape[0]
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])
    mask_img, level_img, depth_img = Image.new("L", (n, n), 0), Image.new("F", (n, n), 0.0), Image.new("F", (n, n), 0.0)
    dm, dl, dd = ImageDraw.Draw(mask_img), ImageDraw.Draw(level_img), ImageDraw.Draw(depth_img)
    for r in _hits(lakes["bbox"], (west, south, east, north)):
        ll = lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64)
        mu = (ll[:, 0] + 180.0) / 360.0
        mv = det_math.merc_v(np.clip(ll[:, 1], -85.0, 85.0))
        poly = [(float(x), float(y)) for x, y in zip((mu - u[0]) / (u[1] - u[0]), (mv - v[0]) / (v[1] - v[0]))]
        lake = int(lakes["ring_lake"][r])
        if r > 0 and lakes["ring_lake"][r - 1] == lake:
            dm.polygon(poly, fill=0)  # an island
            continue
        dm.polygon(poly, fill=255)
        dl.polygon(poly, fill=float(lakes["elev"][lake]) * units_per_m)
        dd.polygon(poly, fill=float(np.clip(float(lakes["depth"][lake]) * units_per_m, 1.5, 40.0)))
    mask = np.asarray(mask_img) > 0
    level = np.asarray(level_img, dtype=np.float32).copy()
    out = elev.astype(np.float32, copy=True)
    if mask.any():
        inward = distance_transform_edt(mask)
        out = np.where(mask, level - np.clip(0.35 * inward, 0.3, np.asarray(depth_img, dtype=np.float32)), out)
        outward, nearest = distance_transform_edt(~mask, return_indices=True)
        band = (~mask) & (outward <= 6.0)
        out = np.where(band, np.maximum(out, level[nearest[0], nearest[1]] + 0.12), out)
        level = np.where(mask, level, 0.0).astype(np.float32)
    return out.astype(np.float32), mask, level


ENTRY_DEPTH_PX = 48  # how far inside the window an arriving river is fed in
ENTRY_SNAP_PX = 28  # the river lines are about 500 m coarse: look this far for the valley floor
DAM_PX = 192  # the window's edge is closed at least this far around where a river comes in (edge_dam),
DAM_M = 4200  # and at least this far on the ground: a small window's pixels are finer, the bars in a river's way are not
STREAM_SNAP_M = 250  # a stream's start is moved to the lowest ground this near (in pixels: ceil(STREAM_SNAP_M / m per px))
SECONDS_PER_YEAR = 3.156e7


def _reach_px(net: dict, r: int, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Reach r's vertices as (x, y) window pixels (float64; x along u, y along v)."""
    ll = net["xy"][net["off"][r] : net["off"][r + 1]].astype(np.float64)
    mu = (ll[:, 0] + 180.0) / 360.0
    mv = det_math.merc_v(np.clip(ll[:, 1], -85.0, 85.0))
    return np.stack([(mu - u[0]) / (u[1] - u[0]), (mv - v[0]) / (v[1] - v[0])], axis=1)


def _depth(p: np.ndarray, n: int) -> np.ndarray:
    """How many pixels inside an n-pixel window each (x, y) is; negative outside."""
    return np.minimum(np.minimum(p[:, 0], n - 1 - p[:, 0]), np.minimum(p[:, 1], n - 1 - p[:, 1]))


def _snap_low(elev: np.ndarray, x: float, y: float, reach: int) -> tuple[int, int]:
    """(row, column) of the lowest ground in the (2 reach + 1)-pixel square about (round(y), round(x)).

    round() is Python's (halves to the even neighbour). The centre is clipped to [reach, n - 1 - reach]
    so the square stays in the grid. The square is scanned row by row, top to bottom and left to right,
    and the first lowest cell wins."""
    n = elev.shape[0]
    yy, xx = np.mgrid[-reach : reach + 1, -reach : reach + 1]
    r0 = int(np.clip(round(y), reach, n - 1 - reach))
    c0 = int(np.clip(round(x), reach, n - 1 - reach))
    k = int(np.argmin(elev[r0 + yy, c0 + xx]))
    return r0 + int(yy.ravel()[k]), c0 + int(xx.ravel()[k])


def entering_rivers(
    elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_unit: float, min_cms: float = RIVER_MIN_CMS, net: dict | None = None,
    on_ice: closeup_glaciers.OnIce | None = None,
) -> list[dict]:
    """Real rivers that flow into the window from outside, as points for the solver to feed
    their real discharge in at: {r, c (0..1), q (the solver's units), cms}.

    A close-up is solved on its own, and the rain inside 45 km makes a creek of the Colorado.
    Each river is followed from where it crosses the edge until it is ENTRY_DEPTH_PX inside
    (water fed in at the edge itself would run straight back out), then moved to the lowest
    ground nearby, since the lines do not sit in the valleys at this scale.

    `net` defaults to the map's rivers (load_rivers) and `min_cms` to theirs. Given a network
    (the streams, load_streams), one more rule applies: a stream whose next reach is -1 (it joins
    a drawn river, or ends) before it is ENTRY_DEPTH_PX inside is fed in at the deepest vertex of
    the reaches followed from the edge (first such vertex on a tie, in downstream order), with that
    vertex's reach's discharge, if that vertex is at least 1 px inside.

    In full, for porting: reaches r whose bbox meets the window, in ascending index order, with
    q[r] >= min_cms, first vertex outside (depth < 0) and some vertex inside (depth > 0), are
    followed through `down` (at most 400 reaches): the first vertex at depth >= ENTRY_DEPTH_PX
    feeds in, keyed by its reach (a reach reached twice feeds in once, at the first point found);
    a next reach of -1 ends the walk (with the rule above when `net` is given); a next reach
    wholly outside the window ends it with nothing. The points then go through _snap_low with
    ENTRY_SNAP_PX, in the order they were first found.

    With `on_ice` (the mapped glaciers), vertices on ice are passed over as if they were not deep enough,
    and a reach that ends on ice with no point found yet ends the walk: the one after it starts at the
    ice's edge (stream_starts, river_starts).
    """
    feed_at_end = net is not None
    if net is None:
        net = load_rivers()
    n = elev.shape[0]
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])

    def px(r: int) -> np.ndarray:
        return _reach_px(net, r, u, v)

    def depth(p: np.ndarray) -> np.ndarray:  # pixels inside the window; negative outside
        return _depth(p, n)

    found: dict[int, dict] = {}
    for r in _hits(net["bbox"], (west, south, east, north)):
        if net["q"][r] < min_cms:
            continue
        p = px(int(r))
        d = depth(p)
        if d[0] >= 0.0 or not (d > 0.0).any():
            continue  # starts inside, or never comes in
        # Follow it downstream, through the reaches after it, until it is well inside
        cur, guard = int(r), 0
        best = (-np.inf, 0.0, 0.0, -1)  # the deepest vertex so far: depth, x, y, reach
        while guard < 400:
            guard += 1
            p = px(cur)
            dp = depth(p)
            if on_ice is not None:
                ice = on_ice(p)
                dp = np.where(ice, -np.inf, dp)
            deep = np.nonzero(dp >= ENTRY_DEPTH_PX)[0]
            if len(deep):
                x, y = p[deep[0]]
                found.setdefault(cur, {"x": float(x), "y": float(y), "cms": float(net["q"][cur])})
                break
            if on_ice is not None and ice[-1]:
                break
            i = int(np.argmax(dp))
            if dp[i] > best[0]:
                best = (float(dp[i]), float(p[i, 0]), float(p[i, 1]), cur)
            nxt = int(net["down"][cur])
            if nxt < 0 and feed_at_end and best[0] >= 1.0:
                # A stream that joins a drawn river (or ends) before it is well inside
                found.setdefault(best[3], {"x": best[1], "y": best[2], "cms": float(net["q"][best[3]])})
            cur = nxt
            if cur < 0 or depth(px(cur)).max() < 0.0:
                break  # reached the sea, or clipped a corner and left again
    out = []
    for f in found.values():
        rr, cc = _snap_low(elev, f["x"], f["y"], ENTRY_SNAP_PX)
        out.append(
            {
                "r": rr / (n - 1),
                "c": cc / (n - 1),
                # the solver counts discharge in world metres cubed a year
                "q": f["cms"] * SECONDS_PER_YEAR / real_m_per_unit**2,
                "cms": f["cms"],
            }
        )
    return out


def edge_crossings(n: int, u: np.ndarray, v: np.ndarray, min_cms: float, net: dict) -> tuple[list, list]:
    """Where the rivers of `net` that carry min_cms cross the edge of the n-pixel window: (in, out), each a
    list of (x, y, cms): window pixels and the reach's discharge.

    In full, for porting: reaches whose bbox meets the window, in ascending index order; each pair of
    neighbouring vertices of which one is inside (depth >= 0, as _depth) and the other outside is a
    crossing, in when it is the second that is inside. With a the inside one and b the other, the point is
    a + (b - a) * t, t the least of sa / (sa - sb) over the edges that b is beyond (sb < 0), where s is
    the distance inside that edge: x, n - 1 - x, y or n - 1 - y."""
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])
    come: list[tuple[float, float, float]] = []
    go: list[tuple[float, float, float]] = []
    for r in _hits(net["bbox"], (west, south, east, north)):
        if net["q"][r] < min_cms:
            continue
        p = _reach_px(net, int(r), u, v)
        d = _depth(p, n)
        for i in np.nonzero((d[:-1] >= 0.0) != (d[1:] >= 0.0))[0]:
            enters = bool(d[i + 1] >= 0.0)
            a, b = (p[i + 1], p[i]) if enters else (p[i], p[i + 1])
            sides = ((a[0], b[0]), (n - 1 - a[0], n - 1 - b[0]), (a[1], b[1]), (n - 1 - a[1], n - 1 - b[1]))
            t = min(sa / (sa - sb) for sa, sb in sides if sb < 0.0)
            (come if enters else go).append((float(a[0] + (b[0] - a[0]) * t), float(a[1] + (b[1] - a[1]) * t), float(net["q"][r])))
    return come, go


def edge_dam(come: list, go: list, n: int, hydro_n: int, reach: float) -> list[tuple[int, int]]:
    """The cells (row, col) of the solver's hydro_n grid's border that the water may not leave by.

    A river is fed in a little inside the window, and on its way down it may have to rise over a bar, a
    rapid or the elevation data's noise, higher than the ground between it and the edge it came in by: it
    would run straight back out (the Colorado did, and left the Grand Canyon dry). So the edge is closed
    within `reach` pixels of each (x, y, cms) of `come`, but not where one of `go` is as near or nearer.
    A way out within DAM_PX of the way in counts only if it carries at least half as much: a brook's must
    not let the river out. Farther off it does count, or the brook's own water could not leave.

    A cell's place in window pixels is (col, row) * (n - 1) / (hydro_n - 1); distances are compared squared."""
    if not come:
        return []
    k = np.arange(hydro_n)
    lo, hi = np.zeros(hydro_n, dtype=int), np.full(hydro_n, hydro_n - 1)
    rc = np.unique(np.concatenate([np.stack(s, axis=1) for s in ((lo, k), (hi, k), (k, lo), (k, hi))]), axis=0)
    xy = rc[:, ::-1] * ((n - 1) / (hydro_n - 1))

    def away(p: tuple) -> np.ndarray:
        dx, dy = xy[:, 0] - p[0], xy[:, 1] - p[1]
        return dx * dx + dy * dy

    out = [(away(p), p) for p in go]
    closed = np.zeros(len(rc), dtype=bool)
    for p in come:
        d = away(p)
        shut = d <= reach * reach
        for d_out, o in out:
            dx, dy = o[0] - p[0], o[1] - p[1]
            if 2.0 * o[2] >= p[2] or dx * dx + dy * dy > DAM_PX * DAM_PX:
                shut &= d < d_out
        closed |= shut
    return [(int(r), int(c)) for r, c in rc[closed]]


def arrivals(
    elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_unit: float, real_m_per_px: float, qm: float, streams: dict | None, hydro_n: int,
    on_ice: closeup_glaciers.OnIce | None = None,
) -> tuple[list[dict], list[tuple[int, int]]]:
    """What the solver is told of the rivers from outside: where each is fed in (entering_rivers), the
    map's rivers first and then `streams` (None from 180 km), and the edge_dam that keeps them in. The
    dam is laid about where they cross the edge and about where they are fed in, which for a river that
    comes in at a slant is far along the edge."""
    # The drawn rivers set also holds reaches under RIVER_MIN_CMS (lake-outlet chains, heads run on to
    # a lake): those arrive at q_min too, or a drawn river they feed is neither fed in nor started.
    least = min(qm, RIVER_MIN_CMS)
    n = elev.shape[0]
    arriving = entering_rivers(elev, u, v, real_m_per_unit, min_cms=least, on_ice=on_ice)
    come, go = edge_crossings(n, u, v, least, load_rivers())
    if streams is not None:
        arriving += entering_rivers(elev, u, v, real_m_per_unit, min_cms=qm, net=streams, on_ice=on_ice)
        small_in, small_out = edge_crossings(n, u, v, qm, streams)
        come, go = come + small_in, go + small_out
    come += [(f["c"] * (n - 1), f["r"] * (n - 1), f["cms"]) for f in arriving]
    return arriving, edge_dam(come, go, n, hydro_n, max(float(DAM_PX), DAM_M / real_m_per_px))


def _start_point(p: np.ndarray, n: int, fed: bool, on_ice: closeup_glaciers.OnIce | None) -> tuple[float, float] | None:
    """Where a reach of vertices `p` starts a river in the n-pixel window, or None. Off the ice that is its
    head, unless another reach has `fed` it. On a mapped glacier it is where the reach comes off
    the ice, fed or not (what feeds it is under the ice too), and nowhere when it ends on it. The head, and the
    point, must be in the window."""
    q = p[0]
    if on_ice is not None and on_ice(p[:1])[0]:
        if not (0.0 <= q[0] <= n - 1 and 0.0 <= q[1] <= n - 1):
            return None
        q = closeup_glaciers.leaves_ice(p, on_ice)
        if q is None:
            return None
    elif fed:
        return None
    x, y = float(q[0]), float(q[1])
    return (x, y) if 0.0 <= x <= n - 1 and 0.0 <= y <= n - 1 else None


def stream_starts(
    elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_px: float, min_cms: float, net: dict, on_ice: closeup_glaciers.OnIce | None = None
) -> list[dict]:
    """Where the real streams of `net` begin in the window, as {r, c (0..1), cms}, largest cms first.

    A start is the head (first vertex) of a reach r with q[r] >= min_cms that no reach s with
    q[s] >= min_cms flows into (down[s] == r, over the whole network, inside the window or not):
    where the real stream first carries min_cms. Reaches are those whose bbox meets the window's,
    taken in ascending index order. The head is in the window when 0 <= x <= n - 1 and
    0 <= y <= n - 1 (x, y in window pixels, as entering_rivers places them); a head outside is not
    a start (that stream arrives through entering_rivers). The head is moved to the lowest ground
    within ceil(STREAM_SNAP_M / real_m_per_px) px (_snap_low: the same clipping and scan order as
    the entering rivers). Starts are then sorted by cms, largest first, with a stable sort (ties
    keep ascending reach order); cms is the reach's q as stored (float32) widened to a float.
    Starts in lakes or the sea are left in: the solver skips them. On mapped glaciers (`on_ice`), see
    _start_point.
    """
    n = elev.shape[0]
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])
    reach = math.ceil(STREAM_SNAP_M / real_m_per_px)
    q, up_off, up_idx = net["q"], net["up_off"], net["up_idx"]
    out = []
    for r in _hits(net["bbox"], (west, south, east, north)):
        r = int(r)
        if q[r] < min_cms:
            continue
        fed = bool((q[up_idx[up_off[r] : up_off[r + 1]]] >= min_cms).any())
        if fed and on_ice is None:
            continue
        at = _start_point(_reach_px(net, r, u, v), n, fed, on_ice)
        if at is None:
            continue
        rr, cc = _snap_low(elev, *at, reach)
        out.append({"r": rr / (n - 1), "c": cc / (n - 1), "cms": float(q[r])})
    return sorted(out, key=lambda s: -s["cms"])


def river_starts(
    elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_px: float, min_cms: float, rivers: dict, streams: dict | None = None,
    on_ice: closeup_glaciers.OnIce | None = None,
) -> list[dict]:
    """Where the map's drawn rivers (`rivers`, load_rivers) begin in the window, as {r, c (0..1), cms},
    in ascending reach order (not sorted: real_starts sorts).

    The rule of stream_starts, on the rivers set: the head of a reach r with q[r] >= min_cms that no
    rivers reach s with q[s] >= min_cms flows into, the head in the window, snapped the same way. One
    more rule when `streams` (load_streams, loaded only when min_cms < RIVER_MIN_CMS) is given: r is
    not a start when a stream t with q[t] >= min_cms and down[t] == -1 ends (its last vertex) exactly
    at r's head, as float32 lon and lat. That stream's own head upstream is the start already. The
    test is over the whole streams network; the browser asks it over the window's streams pieces,
    which agree, as a stream ending at a head in the window meets the window. A head on a mapped glacier
    (`on_ice`) is not asked this: that stream ends under the ice (_start_point).
    """
    n = elev.shape[0]
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])
    reach = math.ceil(STREAM_SNAP_M / real_m_per_px)
    q, up_off, up_idx = rivers["q"], rivers["up_off"], rivers["up_idx"]
    cand: list[tuple[int, float, float]] = []
    under: set[int] = set()  # those whose head is on ice
    for r in _hits(rivers["bbox"], (west, south, east, north)):
        r = int(r)
        if q[r] < min_cms:
            continue
        fed = bool((q[up_idx[up_off[r] : up_off[r + 1]]] >= min_cms).any())
        if fed and on_ice is None:
            continue
        p = _reach_px(rivers, r, u, v)
        at = _start_point(p, n, fed, on_ice)
        if at is None:
            continue
        cand.append((r, *at))
        if on_ice is not None and on_ice(p[:1])[0]:
            under.add(r)
    if streams is not None and cand:
        # A float32 (lon, lat) pair as one 64-bit key; + 0 makes -0.0 the same key as 0.0, as == has it
        def key(ll: np.ndarray) -> np.ndarray:
            return np.ascontiguousarray(ll.astype(np.float32) + np.float32(0.0)).view(np.uint64).ravel()

        t = np.nonzero((streams["q"] >= min_cms) & (streams["down"] < 0))[0]
        ends = key(streams["xy"][streams["off"][t + 1] - 1])
        heads = key(rivers["xy"][rivers["off"][[r for r, _, _ in cand]]])
        cand = [c for c, joined in zip(cand, np.isin(heads, ends)) if not joined or c[0] in under]
    out = []
    for r, x, y in cand:
        rr, cc = _snap_low(elev, x, y, reach)
        out.append({"r": rr / (n - 1), "c": cc / (n - 1), "cms": float(q[r])})
    return out


def real_starts(
    elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_px: float, min_cms: float, rivers: dict, streams: dict | None = None,
    on_ice: closeup_glaciers.OnIce | None = None,
) -> list[dict]:
    """Every real start in the window: stream_starts (when `streams` is given) then river_starts,
    sorted by cms, largest first, with a stable sort. On a tie the stream starts come first (in
    their own order, ascending reach), then the rivers starts (ascending reach). Never None: Earth
    invents no streams, so with q_min 8 (no streams) these are the drawn rivers' heads alone."""
    out = stream_starts(elev, u, v, real_m_per_px, min_cms, streams, on_ice) if streams is not None else []
    out += river_starts(elev, u, v, real_m_per_px, min_cms, rivers, streams, on_ice)
    return sorted(out, key=lambda s: -s["cms"])


def bake_closeup(
    name: str,
    lat: float,
    lon: float,
    km: float,
    red_rock: float = 0.0,
    title: str | None = None,
    worlds_dir: Path = VIEWER_WORLDS_DIR,
) -> dict:
    from basins import dry_landlocked_basins
    from biome_profile import compute_biome_hydrology_profile
    from chart import CLIMATE_PRECIP_RANGE, CLIMATE_TEMP_RANGE, CLIMATE_VERSION, pack_climate
    from export_viewer_worlds import compute_curvature_ao, find_landmarks
    from stage2_server import HYDRO_N, _apply_biome_surface_refinement, _relax_angle_of_repose, solve_hydrology_multires

    t0 = time.perf_counter()
    n, margin = TILE_PX, MARGIN_PX
    world_id = f"earth_closeup_{name}"
    real_m_per_px = km * 1000.0 / (n - 1)
    real_m_per_unit = km * 1000.0 / WORLD_SPAN_M
    units_per_m = VERTICAL_EXAGGERATION / real_m_per_unit
    cu, cv = window_centre(lon, lat)
    # Mercator stretches the ground by 1 / cos(latitude): `km` is real ground
    half = 0.5 * km * 1000.0 / (EARTH_CIRCUMFERENCE_M * float(det_math.cos(lat * det_math.RAD)))
    k = (np.arange(-margin, n + margin, dtype=np.float64) / (n - 1) - 0.5) * 2.0 * half
    u, v = cu + k, cv + k

    src_elev_m, src_land = read_ground(u, v, real_m_per_px)
    ice = ice_at(u, v, det=True)
    elev_m, ice_land = apply_ice(src_elev_m, ice)
    # Ground below sea level that is land (the Jordan valley, the Dead Sea, Death Valley: the prepared
    # ground says which) is land at its true height, as in the planet's tiles
    land = final_land(src_land, ice, ice_land)
    inland_pad = land & (elev_m < 0.0)
    if not inland_pad.any():
        inland_pad = None
    elev = closeup_heights(elev_m, land, units_per_m)
    elev = _relax_angle_of_repose(elev, cell_size_m=WORLD_SPAN_M / n, max_slope_deg=MAX_SLOPE_DEG, iterations=6)

    clim = read_climate(u, v)
    # The climate grid is about a kilometre: a summit and the valley under it share a cell.
    # Shift the temperature by each pixel's height above its cell's average ground.
    coarse = gaussian_filter(elev_m, sigma=450.0 / real_m_per_px)
    temp_c = (clim["temp"] + LAPSE_C_PER_M * (elev_m - coarse)).astype(np.float32)
    precip_mm, t_season = clim["precip"], clim["season"]

    pad_n = n + 2 * margin
    elev = _apply_biome_surface_refinement(
        elev, np.maximum(temp_c, -2.5), precip_mm, world_span_m=WORLD_SPAN_M * pad_n / n, seed=DETAIL_SEED, origin_px=(0.0, 0.0)
    )
    elev, lake_mask, lake_level = real_lakes(elev, u, v, units_per_m)
    glacier = closeup_glaciers.glacier_share(u, v, land, lake_mask, ice, load_shares())
    on_ice = None if glacier is None else closeup_glaciers.on_ice(glacier, margin)
    crop = slice(margin, margin + n)
    elev, lake_mask, lake_level, temp_c, precip_mm, t_season = (
        np.ascontiguousarray(a[crop, crop]) for a in (elev, lake_mask, lake_level, temp_c, precip_mm, t_season)
    )

    inland = None if inland_pad is None else np.ascontiguousarray(inland_pad[crop, crop])
    hydro_prof = compute_biome_hydrology_profile(elev, temp_c, precip_mm, (n / 512.0) ** 2)
    # Big rivers arrive from the map's network; the real streams (load_streams) down to q_min_cms(km)
    # arrive from the streams. The real starts are the heads of both (real_starts), so a drawn river
    # that begins in the window is drawn from its head. Earth invents no streams: when q_min is 8 the
    # streams are not loaded and the starts are the drawn rivers' heads alone.
    qm = q_min_cms(km)
    streams = load_streams() if qm < RIVER_MIN_CMS else None
    arriving, dam = arrivals(elev, u[crop], v[crop], real_m_per_unit, real_m_per_px, qm, streams, min(n, HYDRO_N), on_ice)
    starts = real_starts(elev, u[crop], v[crop], real_m_per_px, qm, load_rivers(), streams, on_ice)
    carved, riv_u8, lak_u8, lakes_data, rivers_data, lake_grid = solve_hydrology_multires(
        elev=elev,
        world_span_m=WORLD_SPAN_M,
        hydro_prof=hydro_prof,
        min_lake_depth_m=0.55,
        lake_seed=(lake_mask, lake_level),
        inflow_points=arriving,
        dam=dam,
        inland=inland,
        start_points=starts,
    )
    if glacier is not None:
        carved, riv_u8, rivers_data = closeup_glaciers.clear_ice(elev, carved, riv_u8, lak_u8, rivers_data, glacier[crop, crop], WORLD_SPAN_M)
    big = sum(1 for f in arriving if f["cms"] >= RIVER_MIN_CMS)
    print(
        f"  {big} big rivers and {len(arriving) - big} small streams arriving; "
        f"{len(starts)} real starts (streams and drawn rivers) of at least {qm:.2f} m3/s",
        flush=True,
    )
    if inland is not None:  # tells the explorer the sea is not here (INLAND_MASK in earth_bake.py)
        lak_u8 = np.maximum(lak_u8, np.where(inland, INLAND_MASK, 0).astype(np.uint8))
    carved, _salt = dry_landlocked_basins(carved, lak_u8)

    curv = compute_curvature_ao(zoom(carved, 1024.0 / n, order=1).astype(np.float32))
    curv_u8 = np.clip(zoom(curv.astype(np.float32), n / float(curv.shape[0]), order=1), 0, 255).astype(np.uint8)
    wet = np.clip((riv_u8.astype(np.float32) + lak_u8.astype(np.float32)) / 255.0, 0.0, 1.0)
    halo = zoom(gaussian_filter(zoom(wet, 1024.0 / n, order=1), sigma=10.0), n / 1024.0, order=1) if wet.max() > 0.01 else 0.0
    moisture = np.clip(hydro_prof["abs_moist"] + halo * 0.75, 0.0, 1.0)
    masks = np.stack([riv_u8, lak_u8, curv_u8, (moisture * 255.0).astype(np.uint8)], axis=-1).astype(np.uint8)

    worlds_dir.mkdir(parents=True, exist_ok=True)
    climate_n = 512
    height_offset = check_relief(carved, land[crop, crop])
    ice_frac = ice_cover = None
    if ice is not None:  # finite only: a NaN would pack as full ice
        ice_cover = np.nan_to_num(np.ascontiguousarray(ice.cover[crop, crop]), nan=0.0)
        ice_frac = np.nan_to_num(np.ascontiguousarray(ice.ice[crop, crop]), nan=0.0)
    clim_rgba = pack_climate(temp_c, precip_mm, t_season, climate_n, ice=ice_frac, cover=ice_cover).reshape(climate_n, climate_n, 4)
    (worlds_dir / f"{world_id}.height.u16z").write_bytes(pack_heights(carved, height_offset, HEIGHT_STEP))
    (worlds_dir / f"{world_id}.masks.u8z").write_bytes(pack_planes(masks))
    (worlds_dir / f"{world_id}.climate.u8z").write_bytes(pack_planes(clim_rgba))
    codes = None if glacier is None else closeup_glaciers.ice_codes(glacier[crop, crop], ice_cover, ice_frac)
    if codes is None:
        (worlds_dir / f"{world_id}.ice.u8z").unlink(missing_ok=True)
    else:
        (worlds_dir / f"{world_id}.ice.u8z").write_bytes(pack_planes(codes[..., None]))
    for old in ("climate.u8", "height.f32", "masks.u8"):  # an earlier, unpacked bake
        (worlds_dir / f"{world_id}.{old}").unlink(missing_ok=True)
    (worlds_dir / f"{world_id}.rivers.json").write_text(json.dumps(rivers_data))
    (worlds_dir / f"{world_id}.lakes.json").write_text(json.dumps(lakes_data))
    where = f"{abs(lat):.2f}°{'N' if lat >= 0 else 'S'} {abs(lon):.2f}°{'E' if lon >= 0 else 'W'}"
    meta = {
        "id": world_id,
        "title": f"Earth close-up · {title or name.replace('_', ' ').title()}",
        "subtitle": f"{where} · {km:.0f} km across, {real_m_per_px:.0f} m/px, heights x{VERTICAL_EXAGGERATION}",
        "size": n,
        "climateSize": climate_n,
        **({} if codes is None else {"iceSize": len(codes)}),
        "mappedIce": True,  # the glacier outlines were asked: without an ice file there are none
        "lakeGridSize": lake_grid,
        "resolution": f"{n // 1024}K",
        "biome": hydro_prof["biome"],
        "worldSpan": WORLD_SPAN_M,
        "minElev": round(float(carved.min()), 2),
        "maxElev": round(float(carved.max()), 2),
        "seaLevel": 0.0,
        "hasClimate": True,
        "climateVersion": CLIMATE_VERSION,
        "hasRock": False,
        "packed": {"heightOffset": height_offset, "heightStep": HEIGHT_STEP},
        "tempRange": list(CLIMATE_TEMP_RANGE),
        "precipRange": list(CLIMATE_PRECIP_RANGE),
        "riverCount": len(rivers_data),
        "lakeCount": len(lakes_data),
        # One world unit of height in real metres, for a readout in metres
        # redRock: the explorer colours bedrock as red sandstone (it has no geology to go by)
        "closeup": {
            "name": title or name.replace("_", " ").title(),
            "latDeg": lat,
            "lonDeg": lon,
            "km": km,
            "realMetresPerUnit": round(1.0 / units_per_m, 3),
            "seaMetresPerUnit": round(2.0 / units_per_m, 3),  # the sea floor is at half scale
            "redRock": red_rock,
        },
        "landmarks": find_landmarks(carved, riv_u8, lak_u8, lakes_data, rivers_data, WORLD_SPAN_M),
    }
    (worlds_dir / f"{world_id}.json").write_text(json.dumps(meta, indent=1))
    print(
        f"  {world_id}: heights {carved.min():.0f}..{carved.max():.0f} units ({elev_m.min():.0f}..{elev_m.max():.0f} m real), "
        f"{len(rivers_data)} rivers, {len(lakes_data)} lakes, {time.perf_counter() - t0:.1f}s",
        flush=True,
    )
    return meta


MIN_KM, MAX_KM = 8.0, 400.0


def slug(name: str) -> str:
    """A world id's tail from a name someone typed: 'Lake Como!' -> 'lake_como'."""
    import re
    import unicodedata

    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z0-9]+", "_", plain).strip("_")[:40]


def create_closeup(title: str, lat: float, lon: float, km: float, red_rock: float = 0.0, worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    """Bake a close-up asked for from the explorer and list it. Its own JSON records what was
    asked, so `--all` can bake it again."""
    name = slug(title)
    if not name:
        raise ValueError("the close-up needs a name with letters or digits in it")
    if abs(lat) > 85.0:
        raise ValueError("close-ups stop at 85°")
    if not (-85.0 <= lat <= 85.0 and -180.0 <= lon <= 180.0):
        raise ValueError("that is not a place on the map")
    if not (MIN_KM <= km <= MAX_KM):
        raise ValueError(f"a close-up shows between {MIN_KM:.0f} and {MAX_KM:.0f} km")
    meta = bake_closeup(name, lat, lon, km, red_rock, title.strip()[:60], worlds_dir)
    write_manifest(worlds_dir)
    return meta


# A close-up's files: earth_closeup_<name> plus each of these (the last three from older, unpacked bakes)
CLOSEUP_SUFFIXES = (".json", ".height.u16z", ".masks.u8z", ".climate.u8z", ".ice.u8z", ".rivers.json", ".lakes.json", ".height.f32", ".masks.u8", ".climate.u8")


def write_manifest(worlds_dir: Path = VIEWER_WORLDS_DIR) -> list[dict]:
    """List the close-ups that are baked, for the Earth map. `kept` marks the ones in CLOSEUPS,
    which ship with the project; the others were made from the explorer and may be deleted."""
    out = []
    for p in sorted(worlds_dir.glob("earth_closeup_*.json")):
        if p.name.endswith((".rivers.json", ".lakes.json")):
            continue
        c = json.loads(p.read_text()).get("closeup")
        if c:
            entry = {"id": p.stem, "name": c.get("name", p.stem), "lat": c["latDeg"], "lon": c["lonDeg"], "km": c["km"]}
            if p.stem[len("earth_closeup_") :] in CLOSEUPS:
                entry["kept"] = True
            out.append(entry)
    (worlds_dir / MANIFEST_NAME).write_text(json.dumps(out, indent=1))
    return out


def delete_closeup(world_id: str, worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    """Delete a close-up made from the explorer: its files, and its line in the list. The ones in
    CLOSEUPS ship with the project and are refused."""
    import re

    m = re.fullmatch(r"earth_closeup_([a-z0-9_]{1,40})", world_id)
    if not m:
        raise ValueError(f"{world_id!r} is not a close-up")
    if m.group(1) in CLOSEUPS:
        raise ValueError(f"{CLOSEUPS[m.group(1)]['title']} ships with the project and is not deleted from here")
    if not (worlds_dir / f"{world_id}.json").exists():
        raise FileNotFoundError(f"there is no close-up {world_id}")
    deleted = []
    for suffix in CLOSEUP_SUFFIXES:
        f = worlds_dir / f"{world_id}{suffix}"
        if f.exists():
            f.unlink()
            deleted.append(f.name)
    write_manifest(worlds_dir)
    return {"ok": True, "id": world_id, "deleted": deleted}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("name", nargs="?", help="short name, e.g. matterhorn: the world is earth_closeup_<name>")
    ap.add_argument("place", nargs="?", help="lat,lon of its centre (not needed for a name in CLOSEUPS)")
    ap.add_argument("--all", action="store_true", help="bake every close-up in CLOSEUPS")
    ap.add_argument("--km", type=float, default=45.0, help="how much ground it shows, edge to edge")
    ap.add_argument("--red-rock", type=float, default=0.0, help="0..1: draw the bedrock as red sandstone (canyon country)")
    args = ap.parse_args()
    if args.all:
        for name, c in CLOSEUPS.items():
            bake_closeup(name, c["lat"], c["lon"], c["km"], c.get("red_rock", 0.0), c["title"])
        # ...and the ones made from the explorer, from what their own JSON records
        for p in sorted(VIEWER_WORLDS_DIR.glob("earth_closeup_*.json")):
            name = p.stem[len("earth_closeup_") :]
            c = None if p.name.endswith((".rivers.json", ".lakes.json")) or name in CLOSEUPS else json.loads(p.read_text()).get("closeup")
            if c:
                bake_closeup(name, c["latDeg"], c["lonDeg"], c["km"], c.get("redRock", 0.0), c.get("name"))
    elif args.name in CLOSEUPS and not args.place:
        c = CLOSEUPS[args.name]
        bake_closeup(args.name, c["lat"], c["lon"], c["km"], c.get("red_rock", 0.0), c["title"])
    elif args.name and args.place:
        lat, lon = (float(x) for x in args.place.split(","))
        bake_closeup(args.name, lat, lon, args.km, args.red_rock)
    else:
        ap.error("give --all, a name from CLOSEUPS, or a name and lat,lon")
    print(f"listed {len(write_manifest())} close-ups in {MANIFEST_NAME}")


if __name__ == "__main__":
    main()
