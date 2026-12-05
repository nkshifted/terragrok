"""Real rivers and lakes for the Earth world, from HydroRIVERS and HydroLAKES.

The Earth baker does not invent water. Real lakes are cut into the ground as basins at their
real surface height and handed to the hydrology solver as the only lakes (`lake_seed`). Real
river courses are cut as shallow trenches, so the solver's water runs along them, and where a
real river enters a tile its real discharge is fed in at that edge. Every tile works from the
same lines and outlines, so a river or lake that crosses a tile edge agrees on both sides.

Data (unpacked under out/earth_cache/hydro/, see `ensure_data`):
  HydroRIVERS v1.0  https://www.hydrosheds.org/products/hydrorivers  (lines, flow order)
  HydroLAKES v1.0   https://www.hydrosheds.org/products/hydrolakes   (outlines, level, depth)
The shapefiles are slow to read, so the parts that matter are indexed once into .npz files.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import GRID, equator_m_per_px, merc_to_lonlat, node_merc  # noqa: E402
from paths import OUT_DIR  # noqa: E402

HYDRO_DIR = OUT_DIR / "earth_cache" / "hydro"
RIVER_MIN_CMS = 8.0  # smaller rivers are left to the solver
LAKE_MIN_KM2 = 1.0
SECONDS_PER_YEAR = 3.156e7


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


def load_rivers() -> dict[str, np.ndarray]:
    """Reaches of at least RIVER_MIN_CMS: vertices run downstream."""
    cache = HYDRO_DIR / "rivers_index.npz"
    if cache.exists():
        with np.load(cache) as z:
            return {k: z[k] for k in z.files}
    import shapefile

    ensure_data()
    shapes, q, upland = [], [], []
    for shp in sorted(HYDRO_DIR.glob("HydroRIVERS_*/*.shp")):
        sf = shapefile.Reader(str(shp))
        for i, rec in enumerate(sf.iterRecords(fields=["DIS_AV_CMS", "UPLAND_SKM"])):
            if rec["DIS_AV_CMS"] >= RIVER_MIN_CMS:
                shapes.append(np.asarray(sf.shape(i).points, dtype=np.float64))
                q.append(rec["DIS_AV_CMS"])
                upland.append(rec["UPLAND_SKM"])
        print(f"  indexed {shp.name}: {len(shapes)} reaches so far", flush=True)
    off, xy, bbox = _pack(shapes)
    out = {"off": off, "xy": xy, "bbox": bbox, "q": np.asarray(q, np.float32), "upland": np.asarray(upland, np.float32)}
    np.savez(cache, **out)
    return out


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


def _to_px(lonlat: np.ndarray, gi: int, gj: int, n: int, margin: int) -> np.ndarray:
    """(lon, lat) -> (x, y) in the padded tile's pixels."""
    u = (lonlat[:, 0].astype(np.float64) + 180.0) / 360.0
    lat = np.radians(np.clip(lonlat[:, 1].astype(np.float64), -85.0, 85.0))
    v = 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)
    return np.stack([(u * GRID - gi) * (n - 1) + margin, (v * GRID - gj) * (n - 1) + margin], axis=1)


def _tile_bounds(gi: int, gj: int, n: int, margin: int) -> tuple[float, float, float, float]:
    west, north = merc_to_lonlat(node_merc(gi, -margin, n), node_merc(gj, -margin, n))
    east, south = merc_to_lonlat(node_merc(gi, n - 1 + margin, n), node_merc(gj, n - 1 + margin, n))
    return west, south, east, north


def _hits(bbox: np.ndarray, bounds: tuple[float, float, float, float]) -> np.ndarray:
    west, south, east, north = bounds
    return np.nonzero((bbox[:, 2] >= west) & (bbox[:, 0] <= east) & (bbox[:, 3] >= south) & (bbox[:, 1] <= north))[0]


def river_trench_depth(q_cms: float) -> float:
    """World metres: enough to lead the solver's water along the real course."""
    return 0.5 + 0.45 * math.log10(1.0 + q_cms)


def edge_entry(p0: np.ndarray, p1: np.ndarray, lo: float, hi: float) -> tuple[str, float] | None:
    """Where the step p0 -> p1 enters the square [lo, hi]^2 from outside: (edge, t along it)."""
    inside0 = lo <= p0[0] <= hi and lo <= p0[1] <= hi
    inside1 = lo < p1[0] < hi and lo < p1[1] < hi
    if inside0 or not inside1:
        return None
    best = None
    d = p1 - p0
    for edge, axis, bound in (("W", 0, lo), ("E", 0, hi), ("N", 1, lo), ("S", 1, hi)):
        if d[axis] == 0.0:
            continue
        s = (bound - p0[axis]) / d[axis]
        if 0.0 <= s <= 1.0:
            other = p0[1 - axis] + s * d[1 - axis]
            if lo - 1e-6 <= other <= hi + 1e-6 and (best is None or s > best[0]):
                best = (s, edge, (other - lo) / (hi - lo))
    return None if best is None else (best[1], float(np.clip(best[2], 0.0, 1.0)))


def real_water(
    elev: np.ndarray, gi: int, gj: int, n: int, margin: int, world_m_per_px: float, v_scale: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[dict]]:
    """Cut the real lakes and rivers of a padded tile into `elev` (world metres).

    Returns (elev, lake mask, lake surface level, river inflows). The inflows are those of
    stage2_server.solve_hydrology_multires: {edge, t, q}, q in the solver's units (runoff of
    1.0 standing for a metre of water a year).
    """
    from PIL import Image, ImageDraw

    pad_n = elev.shape[0]
    bounds = _tile_bounds(gi, gj, n, margin)
    lat_mid = merc_to_lonlat(0.5, (gj + 0.5) / GRID)[1]
    real_m_per_px = equator_m_per_px(n) * math.cos(math.radians(lat_mid))
    out = elev.astype(np.float32, copy=True)

    # ---- Lakes: a basin at the real surface height, shelving from the shore
    lakes = load_lakes()
    mask_img = Image.new("L", (pad_n, pad_n), 0)
    level_img = Image.new("F", (pad_n, pad_n), 0.0)
    depth_img = Image.new("F", (pad_n, pad_n), 0.0)
    draw_m, draw_l, draw_d = ImageDraw.Draw(mask_img), ImageDraw.Draw(level_img), ImageDraw.Draw(depth_img)
    min_px_area = 24.0  # ~6 cells of the 1K grid the solver works on
    for r in _hits(lakes["bbox"], bounds):
        px = _to_px(lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]], gi, gj, n, margin)
        lake = int(lakes["ring_lake"][r])
        shore = r == 0 or lakes["ring_lake"][r - 1] != lake
        poly = [(float(x), float(y)) for x, y in px]
        if not shore:
            draw_m.polygon(poly, fill=0)  # an island
            continue
        area = 0.5 * abs(float(np.dot(px[:-1, 0], px[1:, 1]) - np.dot(px[1:, 0], px[:-1, 1])))
        if area < min_px_area:
            continue
        real_level = float(lakes["elev"][lake])
        level = real_level * v_scale if real_level > 0.0 else max(real_level * 0.05, -55.0)
        draw_m.polygon(poly, fill=255)
        draw_l.polygon(poly, fill=level)
        draw_d.polygon(poly, fill=float(np.clip(float(lakes["depth"][lake]) * v_scale * 2.0, 1.5, 12.0)))
    lake_mask = np.asarray(mask_img) > 0
    lake_level = np.asarray(level_img, dtype=np.float32).copy()
    if lake_mask.any():
        inward = distance_transform_edt(lake_mask)
        bed = lake_level - np.clip(0.35 * inward, 0.3, np.asarray(depth_img, dtype=np.float32))
        out = np.where(lake_mask, bed, out).astype(np.float32)
        # The shore must stand above the water: lift ground beside the lake that the surface
        # detail left below it. A river mouth is cut back through this by its trench below.
        outward, nearest = distance_transform_edt(~lake_mask, return_indices=True)
        band = (~lake_mask) & (outward <= 6.0)
        near_level = lake_level[nearest[0], nearest[1]]
        out = np.where(band, np.maximum(out, near_level + 0.12), out).astype(np.float32)
        lake_level = np.where(lake_mask, lake_level, 0.0).astype(np.float32)

    # ---- Rivers: trenches along the real courses, deeper for bigger rivers
    rivers = load_rivers()
    trench_img = Image.new("F", (pad_n, pad_n), 0.0)
    draw_t = ImageDraw.Draw(trench_img)
    idx = _hits(rivers["bbox"], bounds)
    idx = idx[np.argsort(rivers["q"][idx], kind="stable")]  # the biggest drawn last, on top
    lo, hi = float(margin), float(margin + n - 1)
    inflows: list[dict] = []
    scale2 = (world_m_per_px / real_m_per_px) ** 2
    for r in idx:
        px = _to_px(rivers["xy"][rivers["off"][r] : rivers["off"][r + 1]], gi, gj, n, margin)
        q_cms = float(rivers["q"][r])
        draw_t.line([(float(x), float(y)) for x, y in px], fill=river_trench_depth(q_cms), width=4)
        for a, b in zip(px[:-1], px[1:]):
            hit = edge_entry(a, b, lo, hi)
            if hit is not None:
                inflows.append({"edge": hit[0], "t": round(hit[1], 5), "q": round(q_cms * SECONDS_PER_YEAR * scale2, 1), "cms": q_cms})
                break
    trench = gaussian_filter(np.asarray(trench_img, dtype=np.float32), sigma=1.6)
    # Not inside lakes, whose beds are already set (the trench reaches the shore from both sides)
    keep = ~binary_dilation(lake_mask, iterations=1) if lake_mask.any() else np.ones_like(lake_mask)
    out = np.where(keep, out - trench, out).astype(np.float32)
    return out, lake_mask, lake_level, inflows
