"""Reference fixtures for the browser port of the Earth close-up bake (earth_closeup.py).

Each section is one function that computes results in Python from small seeded inputs and
writes viewer/tests/fixtures/closeup/<section>.json. The JS ports are pinned against these
files, so later tasks add their own section here.

    uv run --extra diffusion python experiments/closeup_fixtures.py [section ...]

With no section name, every section is written. Arrays are encoded {dtype, shape, b64}
(little-endian, C order); viewer/tests/closeupFixtures.mjs decodes them.
"""
import base64
import json
import sys
from pathlib import Path

import numpy as np
from scipy import ndimage

OUT_DIR = Path(__file__).resolve().parent.parent / "viewer" / "tests" / "fixtures" / "closeup"

SECTIONS = {}
CONSTANTS_JS = Path(__file__).resolve().parent.parent / "viewer" / "src" / "closeupBake" / "constants.js"


def section(fn):
    """Register fn under its name minus the leading 'write_'."""
    SECTIONS[fn.__name__.removeprefix("write_")] = fn
    return fn


def enc(a):
    """numpy array -> {dtype, shape, b64}, little-endian, C order."""
    a = np.ascontiguousarray(a)
    a = a.astype(a.dtype.newbyteorder("<"), copy=False)
    return {"dtype": a.dtype.name, "shape": list(a.shape), "b64": base64.b64encode(a.tobytes()).decode("ascii")}


def write_json(name, obj):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"{name}.json"
    path.write_text(json.dumps(obj, separators=(",", ":")))
    print(f"wrote {path} ({path.stat().st_size / 1024:.0f} KB)")


@section
def write_ndimage():
    rng = np.random.default_rng(7)
    ny, nx = 48, 40
    field = rng.random((ny, nx)).astype(np.float32)

    # Two blobs and a hole in one of them; the blobs touch only diagonally elsewhere
    yy, xx = np.mgrid[0:ny, 0:nx]
    mask = ((yy - 14) ** 2 + (xx - 12) ** 2 <= 8**2) | ((yy - 32) ** 2 + (xx - 28) ** 2 <= 9**2)
    mask &= ~((yy - 14) ** 2 + (xx - 12) ** 2 <= 2**2)  # hole
    mask[40:42, 4:6] = True  # a tiny blob, to exercise opening
    mask[24, 20] = True  # an isolated pixel
    mask[25, 21] = True  # diagonal neighbour: separate under 4-connectivity

    # Query points: mostly inside, a few outside the field (mode='nearest' clamps them)
    rows = rng.uniform(-3, ny + 2, 200)
    cols = rng.uniform(-3, nx + 2, 200)
    sampled = ndimage.map_coordinates(field, [rows, cols], order=1, mode="nearest")

    # The bake's real zoom ratios (1024/n down, n/1024 up) at half scale, in scipy's default mode
    big = rng.random((68, 68)).astype(np.float32)
    small = rng.random((32, 32)).astype(np.float32)

    dist, idx = ndimage.distance_transform_edt(mask, return_indices=True)
    lab, count = ndimage.label(mask)
    full = np.ones((3, 3), bool)

    write_json("ndimage", {
        "field": enc(field),
        "mask": enc(mask.astype(np.uint8)),
        "gaussian1": enc(ndimage.gaussian_filter(field, 1.0, mode="nearest")),
        "gaussian35": enc(ndimage.gaussian_filter(field, 3.5, mode="nearest")),
        # scipy's default mode, which the bake's gaussian_filter calls use; sigma 12 reflects past the far edge
        "gaussian1Reflect": enc(ndimage.gaussian_filter(field, 1.0)),
        "gaussian35Reflect": enc(ndimage.gaussian_filter(field, 3.5)),
        "gaussian12Reflect": enc(ndimage.gaussian_filter(field, 12.0)),
        "mapRows": enc(rows),
        "mapCols": enc(cols),
        "mapped": enc(sampled),
        # mode='nearest': scipy's default 'constant' can return 0 on the last row or column, when
        # rounding puts a coordinate a hair past n-1 (seen at x0.5 of this field). That is an
        # artifact, not behaviour the port copies; everywhere else the two modes agree.
        "zoomHalf": enc(ndimage.zoom(field, 0.5, order=1, mode="nearest")),
        "zoom23": enc(ndimage.zoom(field, 2.3, order=1, mode="nearest")),
        "zoomHalfDefault": enc(ndimage.zoom(field, 0.5, order=1)),
        "zoomBig": enc(big),
        "zoomBigDown": enc(ndimage.zoom(big, 32 / 68, order=1)),
        "zoomSmall": enc(small),
        "zoomSmallUp": enc(ndimage.zoom(small, 68 / 32, order=1)),
        "edt": enc(dist.astype(np.float32)),
        "edt64": enc(dist),  # scipy's own float64, which real_lakes computes with
        "edtRow": enc(idx[0].astype(np.int32)),
        "edtCol": enc(idx[1].astype(np.int32)),
        "label": enc(lab.astype(np.int32)),
        "labelCount": int(count),
        "dilateCross": enc(ndimage.binary_dilation(mask).astype(np.uint8)),
        "dilateFull": enc(ndimage.binary_dilation(mask, structure=full).astype(np.uint8)),
        "openCross": enc(ndimage.binary_opening(mask).astype(np.uint8)),
        "openFull": enc(ndimage.binary_opening(mask, structure=full).astype(np.uint8)),
        "laplace": enc(ndimage.laplace(field, mode="reflect")),
    })


@section
def write_elevation():
    """earth_closeup.read_elevation and the earth_bake helpers under it, on synthetic tiles.

    The world is one smooth function of Mercator position: hills, a flat 0 m sea (coarse sea 60 m
    deep), a flat 5 m plateau that is sea where the coarse source says so, a sea of -20 m with
    soundings, and a flat 3 m plateau that stays land. Tiles at any zoom sample it, so the z9 and
    COARSE_Z tiles agree. Tiles are kept as int16 eighths of a metre to keep the fixture small."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import earth_bake
    import earth_closeup
    from earth_grid import EARTH_CIRCUMFERENCE_M, lonlat_to_merc, merc_to_lonlat

    world9 = 256.0 * 2**9
    u0, v0 = lonlat_to_merc(-100.0, 45.0)
    tx_base, ty_base = int(u0 * 2**9), int(v0 * 2**9)
    # Window starts 40 px into the middle tile column/row, so its 3x3 mosaic is exactly 9 tiles
    ox, oy = (tx_base + 1) * 256.0 + 40.0, (ty_base + 1) * 256.0 + 40.0

    def disc(px, py, cx, cy, r):
        return (px - ox - cx) ** 2 + (py - oy - cy) ** 2 <= r * r

    def world(z, x, y, coarse):
        n = 256 * 2**z
        px = (x * 256 + np.arange(256) + 0.5) / n * world9
        py = (y * 256 + np.arange(256) + 0.5) / n * world9
        px, py = np.meshgrid(px, py)
        h = 150.0 + 60.0 * np.sin(px / 61.0) + 50.0 * np.cos(py / 47.0) + 40.0 * np.sin((px + py) / 29.0)
        h = np.maximum(h, 40.0)
        h = np.where(disc(px, py, 30, 30, 45), -60.0 if coarse else 0.0, h)
        h = np.where(disc(px, py, 110, 40, 30), -30.0 if coarse else 5.0, h)
        sea = -20.0 + 3.0 * np.sin(px / 9.0) * np.cos(py / 7.0)
        h = np.where(disc(px, py, 70, 110, 35), sea, h)
        h = np.where(disc(px, py, 130, 120, 25), 3.0, h)
        return np.round(h * 8.0) / 8.0

    served = {}

    def serve(z, x, y):
        key = f"{z}/{x}/{y}"
        if key not in served:
            served[key] = world(z, x, y, z < 9).astype(np.float32)
        return served[key]

    step = 1.5
    u = (ox + 0.5 + np.arange(96) * step) / world9
    v = (oy + 0.5 + np.arange(96) * step) / world9
    lat = merc_to_lonlat(0.5, float(v[48]))[1]
    real_m = EARTH_CIRCUMFERENCE_M * np.cos(np.radians(lat)) / (256.0 * 2**8.5)

    earth_closeup._source_tile = lambda z, x, y: serve(z, x, y)
    earth_bake._terrarium_tile = lambda x, y, z=earth_bake.TERRARIUM_Z: serve(z, x % 2**z, y)
    elev = earth_closeup.read_elevation(u, v, real_m)

    # The pieces, on the same 3x3 mosaic
    mosaic = np.vstack([np.hstack([serve(9, tx_base + c, ty_base + r) for c in range(3)]) for r in range(3)])
    coarse = earth_bake.coarse_on_mosaic(tx_base, ty_base, mosaic.shape, 9)
    water = earth_bake.sea_level_water(mosaic, coarse)
    crop = (slice(270, 450), slice(270, 450))
    # Off Pag: soundings that stop on a straight line beside flat 0 m sea, with a strip of land
    # between them for half the way (the easing of SOUNDED_BLEND_PX, which the real crop lacks)
    rng = np.random.default_rng(9)
    ease = np.full((40, 80), 40.0, dtype=np.float32)
    ease[:, 5:25] = (-7.0 + 2.0 * rng.random((40, 20))).astype(np.float32)
    ease[:, 25:] = 0.0
    ease[:20, 23:25] = 40.0
    ease_coarse = np.full(ease.shape, 5.0, dtype=np.float32)
    ease_coarse[:, 70:] = -63.5  # and a deeper coarse floor further out

    write_json("elevation", {
        "u": enc(u), "v": enc(v), "realMPerPx": float(real_m), "step": step,
        "tx0": tx_base, "ty0": ty_base,
        "tiles": {k: enc(np.round(t * 8.0).astype(np.int16)) for k, t in served.items()},
        "elevation": enc(elev),
        "mosaicCrop": enc(mosaic[crop]), "coarseCrop": enc(coarse[crop]), "waterCrop": enc(water[crop]),
        "cropStart": 270, "cropSize": 180,
        "easeMosaic": enc(ease), "easeCoarse": enc(ease_coarse), "easeWater": enc(earth_bake.sea_level_water(ease, ease_coarse)),
    })


@section
def write_sources():
    """earth_closeup.read_climate, real_lakes and entering_rivers on a synthetic 128 x 128 window.

    The window is 20 km across at 46N, 8E. Its sources are cut into pieces with closeup_pieces'
    own writers and the Python functions read the very same data: lakes and rivers through
    monkeypatched load_lakes / load_rivers, climate from a real GeoTIFF per band in a temporary
    CHELSA cache, so only the resampling is under test. The pieces are stored as bytes."""
    import tempfile

    import rasterio
    from PIL import Image, ImageDraw
    from rasterio.transform import from_origin

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import closeup_pieces as cp
    import earth_closeup
    from earth_grid import EARTH_CIRCUMFERENCE_M, WORLD_SPAN_M, lonlat_to_merc
    from earth_hydro import _pack

    n = 128
    km = 20.0
    lat0, lon0 = 46.0, 8.0
    uc, vc = lonlat_to_merc(lon0, lat0)
    du = km * 1000.0 / (EARTH_CIRCUMFERENCE_M * np.cos(np.radians(lat0))) / (n - 1)
    u = uc + (np.arange(n) - (n - 1) / 2) * du
    v = vc + (np.arange(n) - (n - 1) / 2) * du
    real_m_per_unit = km * 1000.0 / WORLD_SPAN_M
    units_per_m = 1.0 / real_m_per_unit
    rng = np.random.default_rng(11)

    def lonlat(xy):
        """window pixels (x, y) -> (lon, lat)"""
        xy = np.asarray(xy, np.float64)
        mu, mv = u[0] + xy[:, 0] * du, v[0] + xy[:, 1] * du
        return np.stack([mu * 360.0 - 180.0, np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * mv))))], axis=1)

    def blob(cx, cy, rx, ry, k, wobble):
        a = np.linspace(0.0, 2 * np.pi, k, endpoint=False)
        r = 1.0 + wobble * rng.uniform(-1, 1, k)
        return np.stack([cx + rx * r * np.cos(a), cy + ry * r * np.sin(a)], axis=1)

    # Lakes: a shore with an island in it, one across the east edge, and one far outside the window
    rings = [blob(40, 45, 22, 15, 160, 0.15), blob(40, 45, 5, 5, 9, 0.2), blob(125, 100, 18, 14, 90, 0.2), blob(-300, -300, 4, 4, 6, 0.1)]
    lake_of_ring = [0, 0, 1, 2]
    off, xy, bbox = _pack([lonlat(r) for r in rings])
    lakes = {
        "off": off, "xy": xy, "bbox": bbox, "ring_lake": np.array(lake_of_ring, np.int32),
        "elev": np.array([600.0, 700.0, 100.0], np.float32), "depth": np.array([40.0, 300.0, 5.0], np.float32),
    }
    # Rivers: R0 -> R1 arrive from the west across two reaches; R2 starts inside; R3 is under 8 m3/s;
    # R4 arrives from the north but ends before it is 48 px in and flows to the sea
    reaches = [
        [(-20, 60), (30, 64)], [(30, 64), (55, 66), (80, 68), (110, 70)], [(50, 10), (62, 60), (60, 120)],
        [(-30, 100), (40, 100)], [(60, -30), (64, 30)],
    ]
    roff, rxy, rbbox = _pack([lonlat(r) for r in reaches])
    rivers = {
        "off": roff, "xy": rxy, "bbox": rbbox, "q": np.array([20.0, 25.0, 30.0, 4.0, 50.0], np.float32),
        "down": np.array([1, -1, -1, -1, -1], np.int64),
    }

    # Climate: three integer rasters of 0.02 degree cells around the window, each cut into two pieces
    d = 0.02
    west, north, w, h = 7.5, 46.5, 50, 50
    rr, cc = np.mgrid[0:h, 0:w]
    smooth = np.sin(cc / 7.0) * np.cos(rr / 5.0)
    raster = {
        "bio1": ((2830 + 80 * smooth + rng.integers(0, 12, (h, w))).astype(np.uint16), 0.1, -273.15),
        "bio12": ((9000 + 3000 * smooth + rng.integers(0, 300, (h, w))).astype(np.uint16), 0.1, 0.0),
        "bio4": ((50000 + 4000 * smooth + rng.integers(0, 500, (h, w))).astype(np.uint16), 0.01, 0.0),  # past int16's top
    }

    def read_band(name, w_, s_, e_, n_):
        raw = raster[name][0]
        c0, c1 = max(0, int(np.floor((w_ - west) / d))), min(w, int(np.ceil((e_ - west) / d)))
        r0, r1 = max(0, int(np.floor((north - n_) / d))), min(h, int(np.ceil((north - s_) / d)))
        return raw[r0:r1, c0:c1], west + c0 * d, north - r0 * d, d, d, raster[name][1], raster[name][2]

    pieces = {
        "lakes": cp.pack_lakes(lakes, np.arange(len(rings))),
        "rivers": cp.pack_rivers(rivers, np.arange(len(reaches))),
        "climate0": cp.pack_climate(read_band, (7.5, 45.5, 8.0, 46.5)),
        "climate1": cp.pack_climate(read_band, (8.0, 45.5, 8.5, 46.5)),
    }

    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "chelsa").mkdir()
        for name, (raw, scale, offset) in raster.items():
            with rasterio.open(Path(tmp) / "chelsa" / f"{name}.tif", "w", driver="GTiff", height=h, width=w, count=1,
                               dtype="uint16", crs="EPSG:4326", transform=from_origin(west, north, d, d)) as dst:
                dst.write(raw, 1)
                dst.scales, dst.offsets = (scale,), (offset,)
        earth_closeup.CACHE_DIR = Path(tmp)
        earth_closeup.CHELSA_URL = "https://example.invalid/{name}.tif"
        climate = earth_closeup.read_climate(u, v)
    earth_closeup.load_lakes = lambda: lakes
    earth_closeup.load_rivers = lambda: rivers

    # Ground in world units: rolling, higher to the east, with a valley where R1 comes in
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float64)
    elev_in = (150.0 + 0.15 * xx + 25.0 * np.sin(xx / 9.0) * np.cos(yy / 11.0) - 30.0 * np.exp(-((xx - 62) ** 2 + (yy - 80) ** 2) / 200.0)).astype(np.float32)
    elev_out, mask, level = earth_closeup.real_lakes(elev_in, u, v, units_per_m)
    arriving = earth_closeup.entering_rivers(elev_in, u, v, real_m_per_unit)

    # ImageDraw.polygon itself, on a 96 px canvas: stars, and dense noisy circles like real shores,
    # one of them with its vertices snapped to half pixels
    polys, masks = [], []

    def draw_poly(pts):
        img = Image.new("L", (96, 96), 0)
        ImageDraw.Draw(img).polygon([(float(x), float(y)) for x, y in pts], fill=255)
        polys.append(pts)
        masks.append(np.asarray(img) > 0)

    for k in range(8):
        a = np.linspace(0.0, 2 * np.pi, 5 + 2 * k, endpoint=False)
        r = rng.uniform(5.0, 40.0, len(a))
        draw_poly(np.stack([48.0 + r * np.cos(a), 48.0 + r * np.sin(a)], axis=1) + rng.uniform(-0.6, 0.6, 2))
    for k in range(6):
        m = int(rng.integers(150, 600))
        a = np.sort(rng.uniform(0.0, 2 * np.pi, m))
        r = np.maximum(rng.uniform(15, 38) * (1 + 0.25 * np.sin(a * rng.integers(2, 7)) + 0.05 * rng.uniform(-1, 1, m)), 3.0)
        pts = np.stack([48.0 + r * np.cos(a), 48.0 + r * np.sin(a)], axis=1)
        draw_poly(np.round(pts * 2) / 2 if k % 2 else pts)

    write_json("sources", {
        "n": n, "unitsPerM": units_per_m, "realMPerUnit": real_m_per_unit,
        "u": enc(u), "v": enc(v), "elevIn": enc(elev_in),
        "pieces": {k: enc(np.frombuffer(b, np.uint8)) for k, b in pieces.items()},
        "climate": {k: enc(a) for k, a in climate.items()},
        "lakeElev": enc(elev_out), "lakeMask": enc(mask.astype(np.uint8)), "lakeLevel": enc(level),
        "arriving": arriving,
        "polygons": [{"pts": enc(p), "mask": enc(m.astype(np.uint8))} for p, m in zip(polys, masks)],
    })


@section
def write_constants():
    """The Python constants the JS port reads, as fixtures/closeup/constants.json and as the generated
    viewer/src/closeupBake/constants.js, so the two sides cannot drift."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import basins
    import chart
    import earth_bake
    import earth_closeup
    import earth_copernicus
    import earth_source
    import ground_pieces

    consts = {
        # earth_bake
        "MAX_SLOPE_DEG": earth_bake.MAX_SLOPE_DEG,
        "DETAIL_SEED": earth_bake.DETAIL_SEED,
        "SEA_MIN_DEPTH": earth_bake.SEA_MIN_DEPTH,
        "INLAND_MASK": earth_bake.INLAND_MASK,
        # chart
        "CLIMATE_TEMP_RANGE": list(chart.CLIMATE_TEMP_RANGE),
        "CLIMATE_PRECIP_RANGE": list(chart.CLIMATE_PRECIP_RANGE),
        "CLIMATE_SEASON_MAX": chart.CLIMATE_SEASON_MAX,
        "CLIMATE_VERSION": chart.CLIMATE_VERSION,
        # basins
        "PAN_LEVEL_M": basins.PAN_LEVEL_M,
        "LAKE_MASK_MIN": basins.LAKE_MASK_MIN,
        # earth_closeup
        "HEIGHT_STEP": earth_closeup.HEIGHT_STEP,
        # dry.js still reads this until it goes (earth_closeup no longer has it)
        "DRY_REACH_M": 3000.0,
        # earth_copernicus
        "NORTH_LAT": earth_copernicus.NORTH_LAT,
        "NORTH_BLEND_DEG": earth_copernicus.NORTH_BLEND_DEG,
        "BOX_BLEND_DEG": earth_copernicus.BOX_BLEND_DEG,
        "FINE_BELOW_M": earth_copernicus.FINE_BELOW_M,
        "QUANT_M": earth_copernicus.QUANT_M,
        "SEA_REACH_PX": earth_copernicus.SEA_REACH_PX,
        "OWN_SEA_M": earth_copernicus.OWN_SEA_M,
        "FAKE_LAND_MAX_M": earth_copernicus.FAKE_LAND_MAX_M,
        "FAKE_BLOCK_PX": earth_copernicus.FAKE_BLOCK_PX,
        "FAKE_RIM_PX": earth_copernicus.FAKE_RIM_PX,
        # earth_source
        "LAND_FRAC": earth_source.LAND_FRAC,
        "ZERO_NOISE_M": earth_source.ZERO_NOISE_M,
        # ground_pieces
        "SEA_VALUE": ground_pieces.SEA_VALUE,
        "OFFSET_Q": ground_pieces.OFFSET_Q,
    }
    write_json("constants", consts)
    lines = [
        "// GENERATED by experiments/closeup_fixtures.py (section constants): do not edit by hand.",
        "// The Python constants the close-up bake reads. Regenerate after changing any of them:",
        "//   uv run --extra diffusion python experiments/closeup_fixtures.py constants",
        "",
    ]
    lines += [f"export const {k} = {json.dumps(v)};" for k, v in consts.items()]
    path = CONSTANTS_JS
    path.write_text("\n".join(lines) + "\n")
    print(f"wrote {path}")


@section
def write_surface():
    """stage2_server._relax_angle_of_repose and _apply_biome_surface_refinement, biome_profile's
    compute_biome_hydrology_profile, basins.dry_landlocked_basins, export_viewer_worlds'
    compute_curvature_ao and find_landmarks, chart.pack_climate and tile_pack's packers, on small
    seeded inputs (the refinement on 1100 px, grown from 64 px seed fields: a real bake is 2176 px,
    and only nx > 1024 skips the FastNoiseLite micro detail)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import gzip

    import basins
    import biome_profile
    import chart
    import export_viewer_worlds as ev
    import stage2_server
    import tile_pack
    from earth_bake import DETAIL_SEED, MAX_SLOPE_DEG
    from earth_grid import WORLD_SPAN_M

    rng = np.random.default_rng(23)
    yy, xx = np.mgrid[0:64, 0:64].astype(np.float64)
    out = {}

    # relax: steep land with a sea, then a gentle field the loop leaves alone
    hills = 120.0 + 60.0 * np.sin(xx / 6.0) * np.cos(yy / 5.0) + 90.0 * (rng.random((64, 64)) > 0.93)
    hills = np.where((xx - 20) ** 2 + (yy - 40) ** 2 < 100, -15.0, hills).astype(np.float32)
    gentle = (30.0 + 0.2 * xx + 0.1 * yy).astype(np.float32)
    out["relax"] = {
        "in": enc(hills), "cellSizeM": 10.0, "iterations": 6,
        "out": enc(stage2_server._relax_angle_of_repose(hills, cell_size_m=10.0, max_slope_deg=MAX_SLOPE_DEG, iterations=6)),
        "gentleIn": enc(gentle),
        "gentleOut": enc(stage2_server._relax_angle_of_repose(gentle, cell_size_m=10.0, max_slope_deg=MAX_SLOPE_DEG, iterations=6)),
    }

    # refinement: 1100 px fields grown from 64 px seeds (JS regrows them the same way, mode 'nearest')
    big = 1100
    seed_elev = (60.0 + 140.0 * np.sin(xx / 9.0) * np.cos(yy / 8.0) + 20.0 * rng.random((64, 64))).astype(np.float32)
    seed_elev[:14, :14] = -8.0  # sea in one corner (not land: no refinement there)
    seed_temp = (-9.0 + 40.0 * xx / 63.0 + 4.0 * np.sin(yy / 7.0)).astype(np.float32)  # polar west, hot east
    seed_precip = (40.0 + 1500.0 * (1.0 - yy / 63.0) + 80.0 * rng.random((64, 64))).astype(np.float32)  # dry south
    grow = lambda a: ndimage.zoom(a, big / 64.0, order=1, mode="nearest").astype(np.float32)
    elev_b, temp_b, precip_b = grow(seed_elev), grow(seed_temp), grow(seed_precip)
    assert elev_b.shape == (big, big)
    span = WORLD_SPAN_M * big / 1024.0
    refined = stage2_server._apply_biome_surface_refinement(elev_b, temp_b, precip_b, world_span_m=span, seed=DETAIL_SEED)
    stride = 17
    out["refine"] = {
        "seedElev": enc(seed_elev), "seedTemp": enc(seed_temp), "seedPrecip": enc(seed_precip),
        "size": big, "worldSpanM": span, "seed": DETAIL_SEED,
        "stride": stride, "strided": enc(refined[::stride, ::stride]),
        "cropAt": 300, "crop": enc(refined[300:364, 800:864]),
        "maxChange": float(np.abs(refined - elev_b).max()),
    }

    # hydrology profile: one 24 px case per biome, from (mean temperature, mean precipitation) pairs
    cases = []
    sy, sx = np.mgrid[0:24, 0:24].astype(np.float64)
    land_elev = (20.0 + 15.0 * np.sin(sx / 4.0) * np.cos(sy / 5.0)).astype(np.float32)
    land_elev[:6, :6] = -3.0
    for t, p in [(-9.0, 900.0), (22.0, 150.0), (-1.0, 500.0), (10.0, 380.0), (12.0, 330.0), (24.0, 1900.0), (9.0, 1100.0)]:
        temp = (t + 3.0 * np.sin(sx / 5.0)).astype(np.float32)
        precip = (p * (1.0 + 0.3 * np.cos(sy / 6.0))).astype(np.float32)
        prof = biome_profile.compute_biome_hydrology_profile(land_elev, temp, precip, 0.7)
        cases.append({
            "temp": enc(temp), "precip": enc(precip), "resScale": 0.7,
            "runoff": enc(prof["runoff_map"]), "absMoist": enc(prof["abs_moist"]),
            "scalars": {k: v for k, v in prof.items() if k not in ("runoff_map", "abs_moist")},
        })
    out["hydrology"] = {"elev": enc(land_elev), "cases": cases}
    print("  biomes:", [c["scalars"]["biome"] for c in cases])

    # dry basins: sea along the west edge, a basin joined to it only diagonally, a big dry pan,
    # a speck of one, a pan under a lake, and a basin across the south edge
    def ground():
        g = np.full((64, 64), 40.0, np.float32)
        d = lambda cy, cx, r: (yy - cy) ** 2 + (xx - cx) ** 2 <= r * r
        g[:, :6] = -30.0
        g[30:34, 6:10] = 5.0
        g[d(20, 14, 3), ...] = 5.0  # a rim of ground...
        g[(yy >= 28) & (yy < 31) & (xx >= 6) & (xx < 9)] = -2.0  # ...a channel off the sea
        g[(yy == 31) & (xx == 9)] = -2.0  # diagonal link: 8-connected only
        g[(yy >= 32) & (yy < 36) & (xx >= 10) & (xx < 14)] = -2.0
        g[d(48, 40, 7)] = -9.0  # big pan
        g[d(12, 40, 1)] = -1.0  # speck
        g[d(30, 50, 5)] = -6.0  # under a lake
        g[60:, 20:30] = -4.0  # across the south edge
        return g

    g0 = ground()
    lake = np.zeros((64, 64), np.uint8)
    lake[(yy - 30) ** 2 + (xx - 50) ** 2 <= 36] = 200
    lake[12, 42] = 5  # below the threshold: no cover
    flat = np.full((64, 64), 40.0, np.float32)
    flat[:3, :] = -4.0
    cases = []
    for g, lk in [(g0, lake), (g0, None), (flat, None)]:
        e2, salt = basins.dry_landlocked_basins(g, lk)
        cases.append({"elev": enc(g), "lake": None if lk is None else enc(lk), "outElev": enc(e2), "salt": enc(salt.astype(np.uint8))})
    out["basins"] = cases

    # curvature
    cur = (50.0 + 30.0 * np.sin(xx / 5.0) * np.cos(yy / 4.0) + 6.0 * rng.random((64, 64))).astype(np.float32)
    out["curvature"] = {"elev": enc(cur), "out": enc(ev.compute_curvature_ao(cur))}

    # pack_climate
    def clim(shape):
        t = (8.0 + 25.0 * rng.random(shape) - 12.0).astype(np.float32)
        p = (2000.0 * rng.random(shape)).astype(np.float32)
        s = (1700.0 * rng.random(shape)).astype(np.float32)
        t[0, 0], p[0, 1], s[0, 2] = -40.0, 3000.0, -10.0  # beyond the ranges: clipped
        return t, p, s

    t, p, s = clim((80, 80))
    cover = rng.random((80, 80)).astype(np.float32)
    ice = (cover * rng.random((80, 80))).astype(np.float32)
    cover[:10, :10] = np.nan
    ice[5:15, 5:15] = np.nan
    cover[20:30, 20:30] = 0.2  # under the 0.5 threshold: not covered
    cover[40:45, 40:45] = 0.0  # zero cover: the 1e-6 floor
    ice[40:45, 40:45] = 0.0
    out["packClimate"] = {
        "temp": enc(t), "precip": enc(p), "season": enc(s), "ice": enc(ice), "cover": enc(cover),
        "ranges": [list(chart.CLIMATE_TEMP_RANGE), list(chart.CLIMATE_PRECIP_RANGE), chart.CLIMATE_SEASON_MAX],
        "zoomed": enc(chart.pack_climate(t, p, s, 64, ice=ice, cover=cover)),  # 80 -> 64
        "zoomedBare": enc(chart.pack_climate(t, p, s, 64)),
        "same": enc(chart.pack_climate(t[:64, :64], p[:64, :64], s[:64, :64], 64, ice=ice[:64, :64], cover=cover[:64, :64])),
    }

    # packing: heights (the default offset and step, and a close-up's own) and planes
    relief = (60.0 * np.sin(xx / 7.0) + 40.0 * np.cos(yy / 5.0) + 3.0 * rng.random((64, 64)) - 20.0).astype(np.float32)
    relief[0, 0], relief[0, 1], relief[1, 0] = -90.0, 400.0, 0.0078125 * 3.5  # clipped low, clipped high, an exact half step
    packs = []
    for off, step in [(tile_pack.HEIGHT_OFFSET, tile_pack.HEIGHT_STEP), (-37.0, 1.0 / 32.0)]:
        raw = gzip.decompress(tile_pack.pack_heights(relief, off, step))
        packs.append({
            "offset": off, "step": step, "raw": enc(np.frombuffer(raw, np.uint8)),
            "quantised": enc(tile_pack.quantise_heights(relief, off, step)),
        })
    planes = rng.integers(0, 256, (64, 64, 4)).astype(np.uint8)
    planes[:, :, 0] = np.cumsum(rng.integers(0, 3, (64, 64)), axis=1).astype(np.uint8)  # smooth, wrapping
    planes[:4, :, 3] = 255
    out["packing"] = {
        "heights": enc(relief), "packs": packs,
        "planes": enc(planes), "planesRaw": enc(np.frombuffer(gzip.decompress(tile_pack.pack_planes(planes)), np.uint8)),
    }

    # np.mean of float32 arrays (pairwise float32 sums), at lengths either side of the 8 and 128 blocks
    wide = (rng.random(5000) * 10.0 ** rng.integers(-2, 5, 5000)).astype(np.float32)
    lens = [5, 9, 100, 129, 300, 5000]
    out["mean32"] = {"values": enc(wide), "lengths": lens, "means": [float(np.mean(wide[:k])) for k in lens]}

    # landmarks
    lm = []
    span = 4800.0
    base = (30.0 + 25.0 * np.sin(xx / 11.0) * np.cos(yy / 9.0) + 2.0 * rng.random((64, 64)))
    for k in range(3):
        e = base.copy()
        e[:, :8] -= 40.0  # sea to the west
        e[(yy - 20) ** 2 + (xx - 45) ** 2 < 49] += 90.0  # a peak
        e = e.astype(np.float32)
        riv = np.zeros((64, 64), np.uint8)
        riv[(np.abs(yy - 30 - 0.2 * xx) < 1.2) & (xx > 8)] = 255
        lakm = np.zeros((64, 64), np.uint8)
        lakm[((yy - 40) ** 2 + (xx - 30) ** 2) < 25] = 255
        pts = [[float((x / 63.0 - 0.5) * span), float(((30 + 0.2 * x) / 63.0 - 0.5) * span)] for x in range(63, 7, -1)]
        lakes = [
            {"id": 0, "areaCells": 20, "level": 90.0, "cx": -400.0, "cz": 300.0},
            {"id": 1, "areaCells": 120, "level": 55.0, "cx": float((30 / 63.0 - 0.5) * span), "cz": float((40 / 63.0 - 0.5) * span)},
            {"id": 2, "areaCells": 150, "level": 55.0, "cx": 800.0, "cz": -900.0},
        ]
        rivers = [
            {"startLake": 1, "dest": "lake", "points": pts[:12]},
            {"startLake": 1, "dest": "sea", "points": pts},
            {"startLake": -1, "dest": "sea", "points": pts[::2]},
        ]
        if k == 1:
            lakes, rivers = [], []
        if k == 2:  # lakes but no river from the best one; only a short sea river
            rivers = [{"startLake": 0, "dest": "lake", "points": pts[:3]}, {"startLake": -1, "dest": "sea", "points": pts[:7]}]
        if k == 1:
            e[:, 8:] = np.where(e[:, 8:] > 6.5, 1.0, e[:, 8:])  # nothing high: no spawn tiers pass, a beach instead
        marks = ev.find_landmarks(e, riv, lakm, lakes, rivers, span)
        lm.append({
            "elev": enc(e), "rivers": enc(riv), "lakeMask": enc(lakm), "lakes": lakes, "riverData": rivers,
            "worldSpanM": span, "marks": marks,
        })
    out["landmarks"] = lm

    write_json("surface", out)


def _multires_at(hydro_n):
    """stage2_server.solve_hydrology_multires with its 1024 px solve size replaced by `hydro_n`, so a
    small fixture exercises the down-solve-and-delta path. The source is read from the file, not
    imported: importing stage2_server loads torch and Terrain Diffusion."""
    import ast

    import export_viewer_worlds as ev
    from scipy.ndimage import zoom

    path = Path(__file__).resolve().parent / "stage2_server.py"
    text = path.read_text()
    node = next(n for n in ast.parse(text).body if isinstance(n, ast.FunctionDef) and n.name == "solve_hydrology_multires")
    src = ast.get_source_segment(text, node)
    body_1024 = src.count("1024")
    src = src.replace("min(out_n, 1024)", f"min(out_n, {hydro_n})").replace("out_n <= 1024", f"out_n <= {hydro_n}")
    src = src.replace("hydro_n = 1024", f"hydro_n = {hydro_n}")
    assert src.count("1024") == body_1024 - 3, "solve_hydrology_multires changed: update the patch"
    ns = {"np": np, "zoom": zoom, "solve_physical_hydrology": ev.solve_physical_hydrology}
    exec(compile("from __future__ import annotations\n" + src, str(path), "exec"), ns)
    return ns["solve_hydrology_multires"]


@section
def write_hydrology():
    """export_viewer_worlds.solve_physical_hydrology and stage2_server.solve_hydrology_multires on two
    seeded 128 px landscapes, 600 world units across (the 4.7 m cells of the bake's 1024 px solve):

    - valley: ground falling to the south edge, a closed bowl in the valley floor (a lake), rivers
      arriving from the north, and a flat terrace at exactly one height (ties in the flood's queue);
    - coast: a slope down to a flat sea in the west, a landlocked hollow below sea level, a plateau
      at exactly one height and an inland bowl.

    The router's own fields (filled surface, receivers, discharge) are recorded from the run through
    a PriorityFloodFlowRouter subclass. Multires runs on the landscapes grown to 256 px (zoom x2,
    order 1, mode 'nearest'; JS grows them the same way) with a 128 px internal solve.
    Writes hydrology.json (the 128 px runs) and hydrology_multires.json."""
    import contextlib
    import io

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import export_viewer_worlds as ev

    floods = []

    class Recording(ev.PriorityFloodFlowRouter):
        def run_one_step(self):
            super().run_one_step()
            g = self.grid
            floods.append({
                "dep_free": np.array(g.at_node["depression_free_elevation"], dtype=np.float64),
                "rec": np.array(g.at_node["flow__receiver_node"], dtype=np.int32),
                "q": np.array(g.at_node["surface_water__discharge"], dtype=np.float64),
            })

    ev.PriorityFloodFlowRouter = Recording
    n, span = 128, 600.0
    rng = np.random.default_rng(31)
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float64)

    def bumps(scale, sigma):
        return ndimage.gaussian_filter(rng.standard_normal((n, n)), sigma) * scale

    # valley
    valley = 40.0 + 0.30 * (n - 1 - yy) + 30.0 * ((xx - 64.0) / 64.0) ** 2 + bumps(14.0, 3.0) + 0.6 * np.sin(xx / 3.0)
    bowl = (yy - 70.0) ** 2 + (xx - 62.0) ** 2
    valley -= np.where(bowl < 13.0**2, 9.0 * (1.0 - bowl / 13.0**2), 0.0)
    valley[30:44, 96:112] = 62.0  # a terrace
    valley = valley.astype(np.float32)
    # coast
    coast = 0.9 * (xx - 34.0) + 5.0 * np.sin(yy / 9.0) * np.cos(xx / 13.0) + bumps(10.0, 2.5)
    coast = np.where(xx < 22, -4.0, coast)  # flat sea floor
    coast[60:70, 50:58] = -1.5  # landlocked, below sea level
    coast[20:36, 90:110] = 55.0  # a plateau
    cb = (yy - 95.0) ** 2 + (xx - 92.0) ** 2
    coast -= np.where(cb < 11.0**2, 12.0 * (1.0 - cb / 11.0**2), 0.0)
    coast = coast.astype(np.float32)
    runoff = (0.55 + 0.35 * np.sin(xx / 17.0) * np.cos(yy / 23.0) + 0.1 * rng.random((n, n))).astype(np.float32)

    # Known lakes for the seeded runs: the valley's bowl and a pond on the slope, as a label map and levels
    seed_lbl = np.zeros((n, n), np.uint8)
    seed_lbl[bowl < 10.0**2] = 1
    seed_lbl[(yy - 100.0) ** 2 + (xx - 30.0) ** 2 < 4.0**2] = 2
    seed_levels = np.array([0.0, float(np.percentile(valley[seed_lbl == 1], 70)), float(valley[100, 30]) + 0.8], np.float32)

    def seed_of(lbl):
        return lbl > 0, seed_levels[lbl].astype(np.float32)

    prof = {"min_lake_cells": 20, "max_spring_rivers": 6, "max_lakes": 4, "min_lake_runoff": 0.3}
    cases = [
        ("valley", valley, dict(inflows=[(3, 50, 6.0), (2, 70, None)])),
        ("valley", valley, dict(inflows=[(3, 50, 6.0)], lake_seed=seed_of(seed_lbl))),
        ("coast", coast, dict()),
        ("coast", coast, dict(max_lakes=1, max_spring_rivers=3)),
        ("coast", coast, dict(runoff_map=None)),  # plain drainage area (landlab's all-ones branch)
    ]
    out_cases = []
    for land, elev, extra in cases:
        kw = dict(min_lake_cells=prof["min_lake_cells"], min_lake_depth_m=0.55, max_spring_rivers=prof["max_spring_rivers"],
                  runoff_map=runoff, max_lakes=prof["max_lakes"], min_lake_runoff=prof["min_lake_runoff"])
        kw.update(extra)
        with contextlib.redirect_stdout(io.StringIO()):
            carved, riv, lak, lakes, rivers = ev.solve_physical_hydrology(elev, span, **kw)
        fl = floods[-1]
        print(f"  {land}: {len(lakes)} lakes, {len(rivers)} rivers ({[r['source'] + '>' + r['dest'] for r in rivers]})")
        case = {
            "land": land,
            "noRunoff": kw["runoff_map"] is None,
            "opts": {
                "minLakeCells": kw["min_lake_cells"], "minLakeDepthM": kw["min_lake_depth_m"],
                "maxSpringRivers": kw["max_spring_rivers"], "maxLakes": kw["max_lakes"], "minLakeRunoff": kw["min_lake_runoff"],
                "inflows": [list(f) for f in kw.get("inflows") or []],
                "lakeSeed": "lake_seed" in kw,
            },
            "carved": enc(carved), "riverU8": enc(riv), "lakeU8": enc(lak), "lakes": lakes, "rivers": rivers,
        }
        if not any(c["land"] == land and "flood" in c for c in out_cases):
            case["flood"] = {"filled": enc(fl["dep_free"].reshape(n, n)), "receiver": enc(fl["rec"].reshape(n, n)),
                             "discharge": enc(fl["q"].reshape(n, n))}
        out_cases.append(case)

    write_json("hydrology", {
        "n": n, "worldSpanM": span, "valley": enc(valley), "coast": enc(coast), "runoff": enc(runoff),
        "seedLabels": enc(seed_lbl), "seedLevels": enc(seed_levels), "cases": out_cases,
    })

    # multires: 256 px in, 128 px solve
    multires = _multires_at(128)
    grow = lambda a: ndimage.zoom(a, 2.0, order=1, mode="nearest").astype(np.float32)
    big_lbl = np.repeat(np.repeat(seed_lbl, 2, axis=0), 2, axis=1)
    mcases = []
    for land, elev, seeded, points in [
        ("valley", valley, True, [{"r": 0.03, "c": 0.4, "q": 5.0}, {"r": 0.02, "c": 0.55, "q": None}]),
        ("coast", coast, False, []),
    ]:
        e2, r2 = grow(elev), grow(runoff)
        hp = dict(prof, runoff_map=r2)
        with contextlib.redirect_stdout(io.StringIO()):
            carved, riv, lak, lakes, rivers, grid_n = multires(
                elev=e2, world_span_m=span, hydro_prof=hp, min_lake_depth_m=0.55,
                lake_seed=seed_of(big_lbl) if seeded else None, inflow_points=points,
            )
        print(f"  multires {land}: {len(lakes)} lakes, {len(rivers)} rivers, solved at {grid_n}")
        mcases.append({
            "land": land, "seeded": seeded, "inflowPoints": points, "elevSum": float(e2.astype(np.float64).sum()),
            "carved": enc(carved), "riverU8": enc(riv), "lakeU8": enc(lak), "lakes": lakes, "rivers": rivers,
            "lakeGridSize": grid_n,
            "seedZoomed": enc(ndimage.zoom(big_lbl, 0.5, order=0)),
        })
    write_json("hydrology_multires", {"profile": prof, "cases": mcases})


ICE_PLACES = (  # (name, lat, lon, km): the Greenland ice edge, the Antarctic Peninsula, Nares Strait (cover < 1)
    ("greenland", 67.0, -50.0, 45.0),
    ("antarctica", -64.8, -63.5, 45.0),
    ("nares", 79.6, -71.0, 45.0),
)


@section
def write_ice():
    """earth_ice.ice_at and apply_ice on 64 x 64 windows of real BedMachine, with the chunks
    (closeup_pieces.pack_ice_chunk, as gzip bytes) the window reads, so ice.js reads the same cells.
    The chunks keep the bed near the sea only, as the real ones do; ice_at here reads the whole bed,
    so `bed` agrees where the sea is (ocean >= 0.5), the only place apply_ice reads it.

    The heights apply_ice corrects are synthetic: hills and sea from -300 to 900 m."""
    import math

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import closeup_pieces as cp
    import earth_ice
    from earth_grid import EARTH_CIRCUMFERENCE_M, lonlat_to_merc
    from rasterio.warp import transform

    grids = earth_ice.load_grids()
    n = 64
    out = {}
    for name, lat, lon, km in ICE_PLACES:
        cu, cv = lonlat_to_merc(lon, lat)
        half = 0.5 * km * 1000.0 / (EARTH_CIRCUMFERENCE_M * math.cos(math.radians(lat)))
        k = (np.arange(n, dtype=np.float64) / (n - 1) - 0.5) * 2.0 * half
        u, v = cu + k, cv + k
        s = earth_ice.ice_at(u, v, grids)
        rng = np.random.default_rng(11)
        yy, xx = np.mgrid[0:n, 0:n] / (n - 1)
        elev = (300.0 + 600.0 * np.sin(5.0 * xx) * np.cos(4.0 * yy) - 400.0 * yy + rng.normal(0, 20, (n, n))).astype(np.float32)
        elev_out, ice_land = earth_ice.apply_ice(elev, s)
        # The chunks the points weight: sample_grid's rows and columns, each read's 4 x 4 cells
        region, gi, proj = next((r, i, p) for r, i, p in cp.ICE_REGIONS if (lat > 0) == (p["lat0"] > 0))
        g = grids[gi]
        lon2 = np.broadcast_to(u[None, :] * 360.0 - 180.0, (n, n))
        lat2 = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * v))))[:, None] * np.ones((1, n))
        xs, ys = transform("EPSG:4326", g.crs, lon2.ravel().tolist(), lat2.ravel().tolist())
        r = np.floor((np.asarray(ys) - g.y0) / g.dy).astype(int)
        c = np.floor((np.asarray(xs) - g.x0) / g.dx).astype(int)
        rows, cols = g.mask.shape
        chunk = cp.ICE_CHUNK
        chunk_cols = -(-cols // chunk)
        keys = set()
        for dr in (-2, -1, 0, 1, 2, 3):  # a cell wider than the 4 x 4 read on each side
            for dc in (-2, -1, 0, 1, 2, 3):
                rr, cc = np.clip(r + dr, 0, rows - 1), np.clip(c + dc, 0, cols - 1)
                keys |= set((rr // chunk * chunk_cols + cc // chunk).tolist())
        chunks, written = {}, []
        for key in sorted(keys):
            a, b = key // chunk_cols * chunk, key % chunk_cols * chunk
            blob = cp.pack_ice_chunk(g.mask[a : a + chunk, b : b + chunk], g.surface[a : a + chunk, b : b + chunk], cp.bed_near_sea(g, a, a + chunk, b, b + chunk))
            if blob is not None:
                chunks[f"{key // chunk_cols}_{key % chunk_cols}"] = enc(np.frombuffer(blob, dtype=np.uint8))
                written.append(key)
        meta = {
            "path": f"ice/{region}", "crs": g.crs, "proj": proj, "x0": g.x0, "y0": g.y0, "dx": g.dx, "dy": g.dy,
            "rows": rows, "cols": cols, "chunk": chunk, "chunks": written,
        }
        free = s.cover - s.ice - s.ocean
        print(f"  {name}: {len(written)} chunks; cover<1 {(s.cover < 1).mean():.2f}, ice>.5 {(s.ice > 0.5).mean():.2f}, ocean>.5 {(s.ocean > 0.5).mean():.2f}, free>.5 {(free > 0.5).mean():.2f}")
        out[name] = {
            "lat": lat, "lon": lon, "km": km, "region": region, "meta": meta, "chunks": chunks,
            "u": enc(u), "v": enc(v),
            "cover": enc(s.cover), "ice": enc(s.ice), "ocean": enc(s.ocean), "surface": enc(s.surface_m), "bed": enc(s.bed_m),
            "elevIn": enc(elev), "elevOut": enc(elev_out), "iceLand": enc(ice_land.astype(np.uint8)),
        }
    # rasterio's projection at scattered points of each grid's hemisphere, for ice.js's port of PROJ
    rng = np.random.default_rng(12)
    proj_check = {}
    for region, gi, _proj in cp.ICE_REGIONS:
        sign = 1.0 if _proj["lat0"] > 0 else -1.0
        lon = rng.uniform(-180.0, 180.0, 200)
        lat = sign * rng.uniform(55.0, 89.9, 200)
        xs, ys = transform("EPSG:4326", grids[gi].crs, lon.tolist(), lat.tolist())
        proj_check[region] = {"lon": enc(lon), "lat": enc(lat), "x": enc(np.asarray(xs)), "y": enc(np.asarray(ys))}
    out["proj"] = proj_check
    write_json("ice", out)


DATELINE_WINDOWS = (("east", -16.85, 179.95, 45.0), ("west", -16.85, -179.95, 45.0))  # Taveuni, and its mirror


@section
def write_dateline():
    """earth_dateline.blend_dateline, and earth_closeup.read_climate, on 96 x 96 windows straddling
    180 degrees at Taveuni: one centred east of the line (its window runs past +180) and its mirror
    west of it (past -180). Each spans a 45 km close-up's padded window, subsampled.

    The ground: two synthetic Copernicus tiles (S17 E179 and S17 W180, 300 x 300 pixels, GLO-30's
    half-pixel offset), with islands, one across the 180 degree edge, a pixel below LAND_MIN_M, and
    every other tile missing (open ocean); synthetic Terrarium zoom-6 sea tiles (eighths of a metre,
    with a bank above sea level). Both monkeypatched into earth_dateline. The tiles are cut by
    closeup_pieces.cut_dateline into 128 px chunks, and the fixture holds its files, so the JS
    reads them as a bake does. The footprint is 1500 m (several tile pixels).

    The climate: a synthetic CHELSA raster from -180 to 180 degrees (0.1 degree cells) in a temporary
    cache, read by read_climate, and cut into pieces by closeup_pieces' own reader; and a window at
    83.5 N, 35 W, 90 km whose read passes the top of another such raster (its top at 83.95 N), as
    close-ups in north Greenland pass CHELSA's. climateGrids holds each raster's grid."""
    import math
    import tempfile

    import rasterio
    from rasterio.transform import Affine, from_origin

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import closeup_pieces as cp
    import earth_closeup
    import earth_dateline as ed
    from earth_grid import EARTH_CIRCUMFERENCE_M, GRID, lonlat_to_merc, merc_to_lonlat, tile_id

    n, side = 96, 300
    footprint = 1500.0

    def cop_tile(la, lo):
        if (la, lo) not in ((-17, 179), (-17, -180)):
            return None
        tr = Affine(1.0 / side, 0.0, lo - 0.5 / side, 0.0, -1.0 / side, la + 1 + 0.5 / side)
        cols, rows = np.meshgrid(np.arange(side) + 0.5, np.arange(side) + 0.5)
        lon = tr.c + cols * tr.a
        lon = np.where(lon > 0, lon - 360.0, lon)  # continuous across 180: degrees west of it are near -180
        lat = tr.f + rows * tr.e
        h = np.zeros((side, side), np.float64)
        for clon, clat, r, top in ((-180.1, -16.80, 0.06, 820.0), (-179.97, -16.90, 0.05, 430.0), (-180.25, -16.95, 0.03, 120.0), (-179.80, -16.75, 0.04, 260.0)):
            d2 = ((lon - clon) * math.cos(math.radians(clat))) ** 2 + (lat - clat) ** 2
            h += top * np.exp(-d2 / (r * r)) * (d2 < (2.2 * r) ** 2)
        h = h + 0.37 * np.sin(cols * 1.7) * (h > 0)  # not whole metres
        out = h.astype(np.float32)
        out[out < 0.5] = 0.0
        if lo == 179:
            out[250, 260:262] = 3.0  # a two-pixel islet
            out[270, 280] = 0.004  # under LAND_MIN_M once averaged
        return out, tr

    sea_tiles = {}

    def sea_tile(z, x, y):
        key = f"{z}/{x % 2**z}/{y}"
        if key not in sea_tiles:
            px, py = np.meshgrid((x % 2**z) * 256 + np.arange(256) + 0.5, y * 256 + np.arange(256) + 0.5)
            depth = -1500.0 - 700.0 * np.sin(px / 3.0) * np.cos(py / 2.3)
            depth = np.where((px % 40) < 6, 4.0, depth)  # a bank above sea level: the ceiling holds it under
            sea_tiles[key] = (np.round(depth * 8.0) / 8.0).astype(np.float32)
        return sea_tiles[key]

    ed.copernicus_tile = cop_tile
    ed._terrarium_tile = sea_tile

    with tempfile.TemporaryDirectory() as tmp:
        cp.cut_dateline(Path(tmp), cop_tile, chunk=128)
        files = _served_files(Path(tmp) / "copernicus")

    # Climate: integer rasters of 0.1 degree cells over the whole width of the map, -10 to -25 degrees
    d, west, north, h, w = 0.1, -180.0, -10.0, 150, 3600
    rng = np.random.default_rng(21)
    rr, cc = np.mgrid[0:h, 0:w]
    smooth = np.sin(cc / 3.0) * np.cos(rr / 2.0)
    raster = {
        "bio1": ((2950 + 60 * smooth + rng.integers(0, 12, (h, w))).astype(np.uint16), 0.1, -273.15),
        "bio12": ((20000 + 3000 * smooth + rng.integers(0, 300, (h, w))).astype(np.uint16), 0.1, 0.0),
        "bio4": ((50000 + 4000 * smooth + rng.integers(0, 500, (h, w))).astype(np.uint16), 0.01, 0.0),
    }

    out = {"footprint": footprint, "files": files}
    windows = {}
    # The north window has its own raster, whose top edge (83.95 N) the window reaches past, as
    # CHELSA's 83.99986 N is reached by close-ups in north Greenland: read_climate is clipped there
    rr_n, cc_n = np.mgrid[0:40, 0:w]
    smooth_n = np.sin(cc_n / 3.0) * np.cos(rr_n / 2.0) + rr_n / 10.0  # changes from row to row
    raster_n = {
        "bio1": ((2600 + 60 * smooth_n + rng.integers(0, 12, (40, w))).astype(np.uint16), 0.1, -273.15),
        "bio12": ((2000 + 300 * smooth_n + rng.integers(0, 30, (40, w))).astype(np.uint16), 0.1, 0.0),
        "bio4": ((50000 + 4000 * smooth_n + rng.integers(0, 500, (40, w))).astype(np.uint16), 0.01, 0.0),
    }
    cases = (
        ("south", raster, north, h, DATELINE_WINDOWS, True),
        ("north", raster_n, 83.95, 40, (("north", 83.5, -35.0, 90.0),), False),
    )
    grids = {}
    for case, rasters, r_north, r_h, case_windows, blend in cases:
      with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "chelsa").mkdir()
        for name, (raw, scale, offset) in rasters.items():
            with rasterio.open(Path(tmp) / "chelsa" / f"{name}.tif", "w", driver="GTiff", height=r_h, width=w, count=1,
                               dtype="uint16", crs="EPSG:4326", transform=from_origin(west, r_north, d, d)) as dst:
                dst.write(raw, 1)
                dst.scales, dst.offsets = (scale,), (offset,)
        earth_closeup.CACHE_DIR = Path(tmp)
        earth_closeup.CHELSA_URL = "https://example.invalid/{name}.tif"
        read_band = cp.chelsa_band_reader(Path(tmp))
        grids[case] = cp.climate_grid(Path(tmp))
        for key, lat, lon, km in case_windows:
            cu, cv = lonlat_to_merc(lon, lat)
            half = 0.5 * km * 1000.0 / (EARTH_CIRCUMFERENCE_M * math.cos(math.radians(lat)))
            pad = half * (2047 + 2 * 64) / 2047  # the bake's padded window
            k = (np.arange(n, dtype=np.float64) / (n - 1) - 0.5) * 2.0 * pad
            u, v = cu + k, cv + k
            lons = u * 360.0 - 180.0
            lats = np.array([merc_to_lonlat(0.5, float(b))[1] for b in v])
            win = {"lat": lat, "lon": lon, "km": km, "u": enc(u), "v": enc(v), "lons": enc(lons), "lats": enc(lats), "grid": case}
            if blend:
                rng2 = np.random.default_rng(5)
                terrarium = (40.0 * np.sin(np.arange(n)[None, :] / 7.0) + 30.0 * np.cos(np.arange(n)[:, None] / 5.0)
                             + rng2.normal(0, 3, (n, n)) - 20.0).astype(np.float32)
                win.update(terrarium=enc(terrarium), blended=enc(ed.blend_dateline(terrarium, lons, lats, footprint, det=True)),
                           weight=enc(ed.dateline_weight(lons)))
            climate = earth_closeup.read_climate(u, v)
            # The climate pieces of every tile the window (and read_climate's 0.1 degrees) can touch
            tiles = set()
            for la in np.linspace(lats[-1] - 0.2, min(lats[0] + 0.2, 85.0), 40):
                for lo_ in np.linspace(lons[0] - 0.2, lons[-1] + 0.2, 40):
                    gu, gv = lonlat_to_merc(lo_, la)
                    tiles.add((int(gu * GRID) % GRID, int(gv * GRID)))
            pieces = {}
            for gi, gj in sorted(tiles):
                blob = cp.pack_climate(read_band, cp.tile_lonlat_bounds(gi, gj))
                if blob is not None:
                    pieces[tile_id(gi, gj)] = enc(np.frombuffer(cp.gzip_piece(blob), np.uint8))
            win.update(climatePieces=pieces, climate={c: enc(a) for c, a in climate.items()})
            windows[key] = win
    out["climateGrids"] = grids
    out["windows"] = windows
    out["seaTiles"] = {k: enc(np.round(t * 8.0).astype(np.int16)) for k, t in sea_tiles.items()}
    probe = np.array([180.0, -180.0, 180.0 - ed.STRIP_DEG, -180.0 + ed.STRIP_DEG, 180.0 - ed.STRIP_DEG - ed.BLEND_DEG,
                      -(180.0 - ed.STRIP_DEG - ed.BLEND_DEG), 178.55, -178.55, 0.0, 540.0 - 0.05, -179.0 - 360.0])
    out["probe"] = {"lon": enc(probe), "weight": enc(ed.dateline_weight(probe))}
    out["touches"] = [[a, b, ed.touches_strip(a, b)] for a, b in ((178.0, 179.0), (178.5, 179.5), (-179.5, -178.0),
                                                                  (-178.4, 0.0), (179.0, -179.0), (178.49374, 178.49376))]
    write_json("dateline", out)


def _served_files(folder, entries=False):
    """The files a bake can fetch under a Copernicus set's folder (not the cutter's .entries, unless
    `entries`: a ground set's tile entries are fetched; depth's .bands never are)."""
    def served(rel):
        hidden = [p for p in rel.parts if p.startswith(".")]
        return not hidden or (entries and hidden == [".entries"] and rel.suffix == ".json")

    return {str(f.relative_to(folder)): enc(np.frombuffer(f.read_bytes(), np.uint8))
            for f in sorted(folder.rglob("*")) if f.is_file() and served(f.relative_to(folder))}


@section
def write_copernicus():
    """earth_copernicus.blend_copernicus (and, on the strip, earth_dateline.blend_dateline after it, as
    earth_closeup.read_elevation does) on 48 x 48 windows, from synthetic Copernicus tiles cut by
    closeup_pieces.cut_copernicus, synthetic Terrarium zoom-6 sea tiles and a synthetic Terrarium
    reading of the caller's own (some of it sea below OWN_SEA_M, some fake land).

      north  59.2..61.3 N at 10.2..10.8 E, 500 m footprint: GLO-90 ("90" set, i16), across the ramp;
             tile N60 E010 is missing (open ocean, so area_sea gives the sea there), with a 7 x 7
             block of fake land in the zoom-6 sea there (its rim takes the fill)
      box    a bad box south of 60 N (40.3..40.6 N, 5..6 E), 500 m footprint: GLO-90, the box's ramp
      strip  66.4..66.6 N, 179.2..180.3 E (past 180, as a close-up's columns run), 30 m footprint:
             GLO-30 ("30" set: f32 strip tiles, which the area reads quantised half to even), then the strip

    Tiles are 300 x 300 pixels a degree with GLO-30's half-pixel offset; heights have fractions,
    including exact quarter-metre ties (k + 0.125, k + 0.375), so the quantisation is exercised."""
    import math
    import tempfile

    from rasterio.transform import Affine

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import closeup_pieces as cp
    import earth_copernicus as ecp
    import earth_dateline as ed

    side, n = 300, 48
    boxes = [(5.0, 40.3, 6.0, 40.6)]
    present = {(59, 10), (61, 10), (40, 4), (40, 5), (40, 6), (66, 179), (66, -180)}

    def tile(la, lo):
        if (la, lo) not in present:
            return None
        tr = Affine(1.0 / side, 0.0, lo - 0.5 / side, 0.0, -1.0 / side, la + 1 + 0.5 / side)
        cols, rows = np.meshgrid(np.arange(side) + 0.5, np.arange(side) + 0.5)
        lon = tr.c + cols * tr.a
        lat = tr.f + rows * tr.e
        h = (300.0 * np.sin(lon * 37.0) * np.cos(lat * 23.0) + 40.0 * np.sin(cols / 3.1) + 0.37 * np.cos(rows * 1.3))
        h = np.where(h < 20.0, 0.0, h)  # sea in Copernicus: zero
        out = h.astype(np.float32)
        # Exact ties where the strip window samples (rows 115..185 are 66.38..66.62 N): half to even
        # takes 12.125 down and 12.375 up
        r_i, c_i = np.meshgrid(np.arange(side), np.arange(side), indexing="ij")
        ties = (r_i >= 115) & (r_i < 185) & ((c_i // 10) % 3 == 0)
        out[ties] = np.where(r_i[ties] % 2 == 0, np.float32(12.125), np.float32(12.375))
        out[13, 5:40] = np.float32(-0.125)
        return out, tr

    sea_tiles = {}
    rim_y0 = int(ed.sea_v(np.array([60.52]))[0] * 256 * 2**ed.SEA_Z)

    def sea_tile(z, x, y):
        key = f"{z}/{x % 2**z}/{y}"
        if key not in sea_tiles:
            px, py = np.meshgrid((x % 2**z) * 256 + np.arange(256) + 0.5, y * 256 + np.arange(256) + 0.5)
            depth = -60.0 - 45.0 * np.sin(px * 1.3) * np.cos(py * 0.7) - 20.0 * np.sin(px / 5.0 + py / 3.0)
            depth = np.where((px + py) % 23 < 2, 6.0, depth)  # banks above sea level: the ceiling holds them under
            # A block of fake land under the north window's open sea (60.44..60.52 N, 10.44..10.60 E):
            # the caller's own sea within FAKE_RIM_PX of it takes the fill
            depth = np.where((px >= 8667) & (px < 8674) & (py >= rim_y0) & (py < rim_y0 + 7), 4.0, depth)
            sea_tiles[key] = (np.round(depth * 8.0) / 8.0).astype(np.float32)
        return sea_tiles[key]

    ed.copernicus_tile = tile
    ecp.copernicus90_tile = tile
    ed._terrarium_tile = sea_tile

    with tempfile.TemporaryDirectory() as tmp:
        # The "90" set covers the strip's tiles too (the north is in both sets): the rim's fake-land test reads GLO-90
        cp.cut_copernicus(Path(tmp), "90", [[59, 61, 10, 10], [40, 40, 4, 6], [66, 66, 179, -180], [65, 65, 179, 179]], tile, chunk=128)
        cp.cut_copernicus(Path(tmp), "30", [[66, 66, 179, -180], [65, 65, 179, 179]], tile, chunk=128)
        files = {which: _served_files(Path(tmp) / cp.COPERNICUS_FOLDERS[which]) for which in ("30", "90")}

    rng = np.random.default_rng(12)
    windows = {}
    for key, (lat0, lat1, lon0, lon1, footprint) in {
        "north": (61.3, 59.2, 10.2, 10.8, 500.0),
        "box": (40.75, 40.15, 4.9, 6.15, 500.0),
        "strip": (66.6, 66.4, 179.2, 180.3, 30.0),
    }.items():
        lons = np.linspace(lon0, lon1, n)
        lats = np.linspace(lat0, lat1, n)
        terr = (25.0 * np.sin(np.arange(n)[None, :] / 4.0) + 20.0 * np.cos(np.arange(n)[:, None] / 3.0)
                + rng.normal(0, 4, (n, n)) - 8.0).astype(np.float32)
        fine = footprint < ecp.FINE_BELOW_M
        blended = ecp.blend_copernicus(terr, lons, lats, footprint, fine, boxes, det=True)
        # The cells the rim round fake land changed (no fake land above -inf m: no rim)
        cap, ecp.FAKE_LAND_MAX_M = ecp.FAKE_LAND_MAX_M, -np.inf
        rim_cells = int((ecp.blend_copernicus(terr, lons, lats, footprint, fine, boxes, det=True) != blended).sum())
        ecp.FAKE_LAND_MAX_M = cap
        if key == "north" and not rim_cells:
            raise SystemExit("the north window's fake-land block left no rim: move it")
        win = {"rimCells": rim_cells, "lons": enc(lons), "lats": enc(lats), "footprint": footprint, "fine": bool(fine), "terrarium": enc(terr),
               "weight": enc(ecp.area_weight(*np.meshgrid(lons, lats), boxes)), "blended": enc(blended)}
        if key == "strip":
            win["final"] = enc(ed.blend_dateline(blended, lons, lats, footprint, det=True))
        windows[key] = win
    write_json("copernicus", {
        "boxes": [list(b) for b in boxes], "files": files, "windows": windows,
        "seaTiles": {k: enc(np.round(t * 8.0).astype(np.int16)) for k, t in sea_tiles.items()},
    })


@section
def write_ground():
    """earth_source.sample (det=True) on prepared ground and depth, for the browser's reader (ground.js).

    The ground: a "30" set cut by ground_pieces.cut_ground (64 px chunks) from synthetic tiles with
    GLO-30's half-pixel offset and synthetic water masks. Floors 9..11 N, 19..24 E are asked; of them
    N10 E020 and N10 E021 (3600 x 3600, sharing an edge at 21 E) and N10 E023 (1200 x 1200 under its
    30 m name, the gap case) have ground and every other floor is recorded as missing (N10 E022 among
    them). Floors 18..16 S, 178 E..179 W are asked, with S17 E179 and S17 W180 (1200 x 1200) either
    side of 180 degrees. Each tile is sea but for a patch of land where a window samples it: heights in
    quarter metres with some ocean pixels (a coast), a block at 0 m (lifted) and one below 0 m.

    The depth: a synthetic 0.25 degree grid (720 x 1440 cells) cut by depth_pieces.cut_depth (64 cell
    chunks, 128 row bands), "missing" (-1) but near the windows.

    `files` holds every file the browser can fetch (path -> bytes): the ground set's entries and chunks
    under ground30/, the depth chunks and index under depth/. Each window holds positions (flat, C
    order), the footprint, Python's `elev` and `land`, `means` (the three float64 box means sample
    takes: cover, height, sea), and `bytes`: the chunks of ground the box sums
    read (the rows and columns box_mean's summed-area tables cover) and the depth chunks holding the
    four cells of every position."""
    import math
    import tempfile

    from rasterio.transform import Affine

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import depth_pieces as dep
    import earth_dateline as edl
    import earth_source as es
    import ground_pieces as gp

    chunk = 64
    sides = {(10, 20): 3600, (10, 21): 3600, (10, 23): 1200, (-17, 179): 1200, (-17, -180): 1200}
    # The land patch of each tile: (row0, row1, col0, col1)
    patches = {(10, 20): (1730, 1870, 3480, 3600), (10, 21): (1730, 1870, 0, 120), (10, 23): (790, 890, 680, 760),
               (-17, 179): (560, 640, 1140, 1200), (-17, -180): (560, 640, 0, 60)}

    def source(which, la, lo):
        side = sides.get((la, lo))
        if side is None:
            return None
        tr = Affine(1.0 / side, 0.0, lo - 0.5 / side, 0.0, -1.0 / side, la + 1 + 0.5 / side)
        rng = np.random.default_rng(1000 + 7 * la + lo)
        r0, r1, c0, c1 = patches[(la, lo)]
        rr, cc = np.mgrid[r0:r1, c0:c1]
        k = np.round(4.0 * (60.0 + 50.0 * np.sin(rr / 9.0) * np.cos(cc / 7.0))) + rng.integers(0, 4, rr.shape)
        heights = np.zeros((side, side), np.float32)
        mask = np.ones((side, side), np.uint8)  # ocean
        heights[r0:r1, c0:c1] = (k * 0.25).astype(np.float32)
        mask[r0:r1, c0:c1] = np.where(((rr // 5 + cc // 7) % 5 == 0) | (k < 60), 1, 0)  # a ragged coast
        heights[mask == 1] = 0.0
        # Land at exactly 0 m (lifted to LAND_MIN_M) and below sea level, kept by the mask
        mid_r = (r0 + r1) // 2
        heights[mid_r - 6 : mid_r, c0 : c1] = 0.0
        mask[mid_r - 6 : mid_r, c0 : c1] = 0
        heights[mid_r + 4 : mid_r + 8, c0 : c1] = -3.25
        mask[mid_r + 4 : mid_r + 8, c0 : c1] = 0
        return heights, mask, tr

    def depth_read(a, b):
        rows, cols = 720, 1440
        rr, cc = np.mgrid[0:rows, 0:cols]
        z = np.full((rows, cols), -1, np.int16)
        near = ((rr >= 308) & (rr < 330) & (cc >= 790) & (cc < 826)) | ((rr >= 416) & (rr < 436) & ((cc >= 1428) | (cc < 12)))
        deep = np.round(-300.0 - 250.0 * np.sin(rr / 2.3) * np.cos(cc / 1.7) - 3.0 * ((rr * 7 + cc * 3) % 11)).astype(np.int16)
        z[near] = deep[near]
        z[(rr == 318) & (cc == 810)] = 12  # a land cell: takes its nearest sea's depth
        return z[a:b]

    known = set(sides)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp)
        gp.cut_ground(out, "30", (9, 11, 19, 24), source=source, known=known, chunk=chunk)
        gp.cut_ground(out, "30", (-18, -16, 178, -179), source=source, known=known, chunk=chunk)
        dep.cut_depth(out, read=depth_read, rows=720, cols=1440, chunk=chunk, band_rows=128)
        ground = es.GroundSet(out / "ground30")
        depth = es.DepthSet(out / "depth")
        index = json.loads((out / "ground30" / "index.json").read_text())
        depth_index = json.loads((out / "depth" / "index.json").read_text())
        files = {f"ground30/{k}": v for k, v in _served_files(out / "ground30", entries=True).items() if k != "index.json"}
        files.update({f"depth/{k}": v for k, v in _served_files(out / "depth").items()})

        def ground_bytes(lons, lats, footprint):
            """The ground chunks box_mean's summed-area tables cover: its own reads, recorded by the slices it takes."""
            seen = set()

            def reader(la, lo):
                got = ground.tile(la, lo) if es._in_asked(index["asked"], la, lo) else None
                if got is None:
                    return None
                name = gp._dem_name("30", la, lo)

                class Rec(np.ndarray):
                    def __getitem__(self, key):
                        if isinstance(key, tuple) and len(key) == 2 and all(isinstance(s, slice) for s in key):
                            (rs, cs), w = key, self.shape[1]
                            per_row = math.ceil(w / chunk)
                            for cr in range(rs.start // chunk, (rs.stop - 1) // chunk + 1):
                                for ccol in range(cs.start // chunk, (cs.stop - 1) // chunk + 1):
                                    seen.add((name, cr * per_row + ccol))
                        return np.asarray(self)[key]

                return got[0].view(Rec), got[2]

            edl.box_mean(lons, lats, footprint, reader, det=True)
            total = 0
            for name, k in seen:
                entry = index["tiles"][name]
                if k in entry["chunks"]:
                    total += entry["bytes"][entry["chunks"].index(k)]
            return total

        def depth_bytes(lons, lats):
            """The depth chunks holding the four cells DepthSet.at reads at every position."""
            step, rows, cols, ch = depth_index["step"], depth_index["rows"], depth_index["cols"], depth_index["chunk"]
            x = (lons + 180.0) / step - 0.5
            y = (90.0 - lats) / step - 0.5
            xi, yi = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
            per_row = math.ceil(cols / ch)
            keys = set()
            for r in (np.clip(yi, 0, rows - 1), np.clip(yi + 1, 0, rows - 1)):
                for c in (xi % cols, (xi + 1) % cols):
                    keys.update(((r // ch) * per_row + c // ch).tolist())
            listed = dict(zip(depth_index["chunks"], depth_index["bytes"], strict=True))
            return sum(listed.get(k, 0) for k in keys)

        def box_reader(pick):
            """earth_source.sample's reader of one plane (every floor here was asked)."""
            def read(la, lo):
                got = ground.tile(la, lo)
                return None if got is None else (pick(got[0], got[1]), got[2])

            return read

        windows = []
        for key, lat, lon, span, n, footprint in (
            ("edge", 10.5, 21.0, 0.0048, 40, 22.0),  # across the shared edge of N10 E020 and N10 E021
            ("gap", 10.3, 23.6, 0.012, 40, 22.0),  # over the 1200-wide N10 E023
            ("dateline", -16.5, 180.0, 0.03, 40, 70.0),  # across 180 degrees, longitudes past 180 as a close-up's columns run
            ("missing", 10.5, 22.5, 0.01, 8, 22.0),  # over N10 E022, recorded as missing
        ):
            lon2, lat2 = np.meshgrid(np.linspace(lon - span / 2, lon + span / 2, n), np.linspace(lat + span / 2, lat - span / 2, n))
            lons, lats = lon2.ravel(), lat2.ravel()
            elev, land = es.sample(lons, lats, footprint, ground, depth, det=True)
            # The three box means sample takes (float64, before the float32 the elevation is rounded to)
            means = {k: enc(edl.box_mean(lons, lats, footprint, box_reader(pick), det=True))
                     for k, pick in (("cover", lambda h, s: np.ones_like(h)), ("height", lambda h, s: h), ("sea", lambda h, s: s))}
            windows.append({"name": key, "lons": enc(lons), "lats": enc(lats), "footprint": footprint, "elev": enc(elev),
                            "land": enc(land.astype(np.uint8)), "means": means,
                            "bytes": ground_bytes(lons, lats, footprint) + depth_bytes(lons, lats)})
            print(f"  {key}: {int(land.sum())} of {land.size} land, {windows[-1]['bytes']} bytes")

    write_json("ground", {
        "set": {"folder": "ground30/", "chunk": index["chunk"], "quant": index["quant"], "offsetQ": index["offsetQ"], "sea": index["sea"]},
        "depthIndex": depth_index, "files": files, "windows": windows,
    })

def main(argv):
    names = argv or list(SECTIONS)
    for name in names:
        if name not in SECTIONS:
            raise SystemExit(f"unknown section {name!r}; known: {', '.join(SECTIONS)}")
    for name in names:
        SECTIONS[name]()


if __name__ == "__main__":
    main(sys.argv[1:])
