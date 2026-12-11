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

    write_json("elevation", {
        "u": enc(u), "v": enc(v), "realMPerPx": float(real_m), "step": step,
        "tx0": tx_base, "ty0": ty_base,
        "tiles": {k: enc(np.round(t * 8.0).astype(np.int16)) for k, t in served.items()},
        "elevation": enc(elev),
        "mosaicCrop": enc(mosaic[crop]), "coarseCrop": enc(coarse[crop]), "waterCrop": enc(water[crop]),
        "cropStart": 270, "cropSize": 180,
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


def main(argv):
    names = argv or list(SECTIONS)
    for name in names:
        if name not in SECTIONS:
            raise SystemExit(f"unknown section {name!r}; known: {', '.join(SECTIONS)}")
    for name in names:
        SECTIONS[name]()


if __name__ == "__main__":
    main(sys.argv[1:])
