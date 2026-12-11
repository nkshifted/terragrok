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


def main(argv):
    names = argv or list(SECTIONS)
    for name in names:
        if name not in SECTIONS:
            raise SystemExit(f"unknown section {name!r}; known: {', '.join(SECTIONS)}")
    for name in names:
        SECTIONS[name]()


if __name__ == "__main__":
    main(sys.argv[1:])
