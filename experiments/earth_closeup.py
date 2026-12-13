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
import io
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter, label, map_coordinates, zoom

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_bake import (  # noqa: E402
    CACHE_DIR,
    CHELSA_URL,
    DETAIL_SEED,
    MAX_SLOPE_DEG,
    INLAND_MASK,
    SEA_MIN_DEPTH,
    TERRARIUM_URL,
    _fetch,
    area_boxes,
    coarse_on_mosaic,
    sea_level_water,
)
import det_math  # noqa: E402
import earth_copernicus  # noqa: E402
import earth_dateline  # noqa: E402
from earth_grid import EARTH_CIRCUMFERENCE_M, MAX_LAT_DEG, WORLD_SPAN_M  # noqa: E402
from earth_ice import apply_ice, ice_at  # noqa: E402
from earth_ocean import dry_weight  # noqa: E402
from earth_hydro import RIVER_MIN_CMS, _hits, load_lakes, load_rivers  # noqa: E402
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
    # Baikal is 636 km long: no single close-up holds it. This is its middle, with Olkhon Island.
    "baikal_olkhon": {"title": "Lake Baikal · Olkhon", "lat": 53.15, "lon": 107.40, "km": 140.0},
    "geirangerfjord": {"title": "Geirangerfjord", "lat": 62.10, "lon": 7.00, "km": 45.0},
    "naeroyfjord": {"title": "Sognefjord · Nærøyfjord", "lat": 60.93, "lon": 6.95, "km": 45.0},
    "lake_como": {"title": "Lake Como", "lat": 45.99, "lon": 9.26, "km": 45.0},  # first made from the explorer
}


def _source_tile(z: int, x: int, y: int) -> np.ndarray:
    from PIL import Image

    n = 2**z
    dest = CACHE_DIR / "terrarium" / str(z) / str(x % n) / f"{y}.png"
    _fetch(TERRARIUM_URL.format(z=z, x=x % n, y=y), dest)
    rgb = np.asarray(Image.open(io.BytesIO(dest.read_bytes())).convert("RGB")).astype(np.float32)
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def window_centre(lon: float, lat: float) -> tuple[float, float]:
    """earth_grid.lonlat_to_merc, with det_math's log and sin / cos so the browser bake gets the same
    bits (the map tiles keep earth_grid's)."""
    u = ((lon + 180.0) / 360.0) % 1.0
    return u, float(det_math.merc_v(max(-MAX_LAT_DEG, min(MAX_LAT_DEG, lat))))


def _lonlat(u: float, v: float) -> tuple[float, float]:
    """earth_grid.merc_to_lonlat, with det_math's latitude."""
    return float(u) * 360.0 - 180.0, float(det_math.merc_lat(float(v)))


def read_elevation(u: np.ndarray, v: np.ndarray, real_m_per_px: float) -> np.ndarray:
    """Real elevation (m) at Mercator positions u (columns) x v (rows)."""
    lat = float(det_math.merc_lat(float(v[len(v) // 2])))
    # The coarsest zoom whose pixels are no bigger than ours
    z = det_math.ceil_log2(EARTH_CIRCUMFERENCE_M * float(det_math.cos(lat * det_math.RAD)) / (256.0 * real_m_per_px))
    z = min(max(z, 0), 15)
    world_px = 256 * 2**z
    sx, sy = u * world_px - 0.5, v * world_px - 0.5
    tx0, tx1 = int(math.floor(sx[0] / 256)) - 1, int(math.floor(sx[-1] / 256)) + 1
    ty0, ty1 = int(math.floor(sy[0] / 256)) - 1, int(math.floor(sy[-1] / 256)) + 1
    jobs = [(z, tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]
    with ThreadPoolExecutor(max_workers=16) as pool:
        tiles = list(pool.map(lambda j: _source_tile(*j), jobs))
    w = tx1 - tx0 + 1
    mosaic = np.vstack([np.hstack(tiles[r * w : (r + 1) * w]) for r in range(ty1 - ty0 + 1)])
    mosaic = sea_level_water(mosaic, coarse_on_mosaic(tx0, ty0, mosaic.shape, z))  # flat sea in the source
    step = float(sx[1] - sx[0])
    if step > 1.0:
        mosaic = gaussian_filter(mosaic, sigma=0.42 * step)
    yy, xx = np.meshgrid(sy - ty0 * 256, sx - tx0 * 256, indexing="ij")
    print(f"  elevation: zoom {z}, {len(jobs)} source tiles, {step:.2f} source px per pixel", flush=True)
    elev = map_coordinates(mosaic, [yy, xx], order=1, mode="nearest").astype(np.float32)
    # Near 180 degrees Terrarium is misplaced: the ground there comes from earth_dateline
    lons = np.asarray(u, dtype=np.float64) * 360.0 - 180.0
    lats = det_math.merc_lat(v)
    # North of 60 N and in the source's bad boxes the ground comes from Copernicus: GLO-30 where a
    # pixel is under FINE_BELOW_M across. Then the 180-degree strip, which wins.
    elev = earth_copernicus.blend_copernicus(
        elev, lons, lats, real_m_per_px, real_m_per_px < earth_copernicus.FINE_BELOW_M, area_boxes(), det=True
    )
    return earth_dateline.blend_dateline(elev, lons, lats, real_m_per_px, det=True)


def read_climate(u: np.ndarray, v: np.ndarray) -> dict[str, np.ndarray]:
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
            val = ds.read(1, window=win).astype(np.float32) * float(ds.scales[0]) + float(ds.offsets[0])
            tr = ds.window_transform(win)
            rr, cc = np.meshgrid((lats - tr.f) / tr.e - 0.5, (lons - tr.c) / tr.a - 0.5, indexing="ij")
            out[key] = map_coordinates(val, [rr, cc], order=1, mode="nearest").astype(np.float32)
    return out


DRY_REACH_M = 3000.0  # dry basin ground spreads this far over low ground the coarse field misses


def dry_ground(elev_m: np.ndarray, dry: np.ndarray | None, real_m_per_px: float) -> np.ndarray | None:
    """Where the close-up's ground below sea level is dry land (or a lake of its own), not sea:
    earth_ocean's dry basins (`dry`, its dry_weight here, or None), spread up to DRY_REACH_M over
    neighbouring ground below sea level. The basins are found on cells of about 2 km, so a shore
    strip of a low lake (the Sea of Galilee's east shore) can fall outside them; the reach stops
    a nearby real coast from being taken in. Low ground walled off from the window's edge by dry
    ground joins it. None when no ground here is in a dry basin."""
    if dry is None:
        return None
    seed = dry >= 0.5
    if not seed.any():
        return None
    below = elev_m < 0.0
    conn8 = np.ones((3, 3), dtype=bool)
    steps = int(math.ceil(DRY_REACH_M / real_m_per_px))
    inland = binary_dilation(seed, structure=conn8, iterations=steps, mask=below)
    # Low ground the sea could reach only across dry ground (a gully into the Dead Sea's shore)
    # is dry ground too; low ground that reaches the window's edge by itself stays sea
    lbl, count = label(below & ~inland, structure=conn8)
    if count:
        edge = np.unique(np.concatenate([lbl[0], lbl[-1], lbl[:, 0], lbl[:, -1]]))
        touching = np.unique(lbl[binary_dilation(inland, structure=conn8) & (lbl > 0)])
        enclosed = np.setdiff1d(touching, edge)
        if enclosed.size:
            inland |= np.isin(lbl, enclosed)
    return inland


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
SECONDS_PER_YEAR = 3.156e7


def entering_rivers(elev: np.ndarray, u: np.ndarray, v: np.ndarray, real_m_per_unit: float) -> list[dict]:
    """Real rivers that flow into the window from outside, as points for the solver to feed
    their real discharge in at: {r, c (0..1), q (the solver's units), cms}.

    A close-up is solved on its own, and the rain inside 45 km makes a creek of the Colorado.
    Each river is followed from where it crosses the edge until it is ENTRY_DEPTH_PX inside
    (water fed in at the edge itself would run straight back out), then moved to the lowest
    ground nearby, since the lines do not sit in the valleys at this scale.
    """
    net = load_rivers()
    n = elev.shape[0]
    west, north = _lonlat(u[0], v[0])
    east, south = _lonlat(u[-1], v[-1])

    def px(r: int) -> np.ndarray:
        ll = net["xy"][net["off"][r] : net["off"][r + 1]].astype(np.float64)
        mu = (ll[:, 0] + 180.0) / 360.0
        mv = det_math.merc_v(np.clip(ll[:, 1], -85.0, 85.0))
        return np.stack([(mu - u[0]) / (u[1] - u[0]), (mv - v[0]) / (v[1] - v[0])], axis=1)  # x, y

    def depth(p: np.ndarray) -> np.ndarray:  # pixels inside the window; negative outside
        return np.minimum(np.minimum(p[:, 0], n - 1 - p[:, 0]), np.minimum(p[:, 1], n - 1 - p[:, 1]))

    found: dict[int, dict] = {}
    for r in _hits(net["bbox"], (west, south, east, north)):
        if net["q"][r] < RIVER_MIN_CMS:
            continue
        p = px(int(r))
        d = depth(p)
        if d[0] >= 0.0 or not (d > 0.0).any():
            continue  # starts inside, or never comes in
        # Follow it downstream, through the reaches after it, until it is well inside
        cur, guard = int(r), 0
        while guard < 400:
            guard += 1
            p = px(cur)
            deep = np.nonzero(depth(p) >= ENTRY_DEPTH_PX)[0]
            if len(deep):
                x, y = p[deep[0]]
                found.setdefault(cur, {"x": float(x), "y": float(y), "cms": float(net["q"][cur])})
                break
            cur = int(net["down"][cur])
            if cur < 0 or depth(px(cur)).max() < 0.0:
                break  # reached the sea, or clipped a corner and left again
    out = []
    yy, xx = np.mgrid[-ENTRY_SNAP_PX : ENTRY_SNAP_PX + 1, -ENTRY_SNAP_PX : ENTRY_SNAP_PX + 1]
    for f in found.values():
        r0 = int(np.clip(round(f["y"]), ENTRY_SNAP_PX, n - 1 - ENTRY_SNAP_PX))
        c0 = int(np.clip(round(f["x"]), ENTRY_SNAP_PX, n - 1 - ENTRY_SNAP_PX))
        k = int(np.argmin(elev[r0 + yy, c0 + xx]))
        rr, cc = r0 + int(yy.ravel()[k]), c0 + int(xx.ravel()[k])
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
    from stage2_server import _apply_biome_surface_refinement, _relax_angle_of_repose, solve_hydrology_multires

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

    elev_m = read_elevation(u, v, real_m_per_px)
    ice = ice_at(u, v)
    elev_m, _ice_land = apply_ice(elev_m, ice)
    # Ground below sea level that the sea cannot reach (the Jordan valley, the Dead Sea, Death
    # Valley: earth_ocean.py) is land at its true height, as in the planet's tiles
    inland_pad = dry_ground(elev_m, dry_weight(u, v), real_m_per_px)
    land = elev_m >= 0.0 if inland_pad is None else (elev_m >= 0.0) | inland_pad
    # Land to scale; the sea bed at half its real depth (a fjord is a kilometre deep), always
    # clear of the surface
    elev = np.where(land, elev_m * units_per_m, np.clip(elev_m * units_per_m * 0.5, -120.0, -SEA_MIN_DEPTH)).astype(np.float32)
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
    crop = slice(margin, margin + n)
    elev, lake_mask, lake_level, temp_c, precip_mm, t_season = (
        np.ascontiguousarray(a[crop, crop]) for a in (elev, lake_mask, lake_level, temp_c, precip_mm, t_season)
    )

    inland = None if inland_pad is None else np.ascontiguousarray(inland_pad[crop, crop])
    hydro_prof = compute_biome_hydrology_profile(elev, temp_c, precip_mm, (n / 512.0) ** 2)
    arriving = entering_rivers(elev, u[crop], v[crop], real_m_per_unit)
    carved, riv_u8, lak_u8, lakes_data, rivers_data, lake_grid = solve_hydrology_multires(
        elev=elev,
        world_span_m=WORLD_SPAN_M,
        hydro_prof=hydro_prof,
        min_lake_depth_m=0.55,
        lake_seed=(lake_mask, lake_level),
        inflow_points=arriving,
        inland=inland,
    )
    for f in arriving:
        print(f"  river arriving with {f['cms']:.0f} m3/s, fed in at row {f['r']:.2f}, column {f['c']:.2f}", flush=True)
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
    height_offset = float(math.floor(float(carved.min())) - 8.0)
    assert float(carved.max()) - height_offset < 65535 * HEIGHT_STEP, "relief too great for the packed heights"
    ice_frac = ice_cover = None
    if ice is not None:  # finite only: a NaN would pack as full ice
        ice_cover = np.nan_to_num(np.ascontiguousarray(ice.cover[crop, crop]), nan=0.0)
        ice_frac = np.nan_to_num(np.ascontiguousarray(ice.ice[crop, crop]), nan=0.0)
    clim_rgba = pack_climate(temp_c, precip_mm, t_season, climate_n, ice=ice_frac, cover=ice_cover).reshape(climate_n, climate_n, 4)
    (worlds_dir / f"{world_id}.height.u16z").write_bytes(pack_heights(carved, height_offset, HEIGHT_STEP))
    (worlds_dir / f"{world_id}.masks.u8z").write_bytes(pack_planes(masks))
    (worlds_dir / f"{world_id}.climate.u8z").write_bytes(pack_planes(clim_rgba))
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
    if not (-85.0 <= lat <= 85.0 and -180.0 <= lon <= 180.0):
        raise ValueError("that is not a place on the map")
    if not (MIN_KM <= km <= MAX_KM):
        raise ValueError(f"a close-up shows between {MIN_KM:.0f} and {MAX_KM:.0f} km")
    meta = bake_closeup(name, lat, lon, km, red_rock, title.strip()[:60], worlds_dir)
    write_manifest(worlds_dir)
    return meta


# A close-up's files: earth_closeup_<name> plus each of these (the last three from older, unpacked bakes)
CLOSEUP_SUFFIXES = (".json", ".height.u16z", ".masks.u8z", ".climate.u8z", ".rivers.json", ".lakes.json", ".height.f32", ".masks.u8", ".climate.u8")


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
