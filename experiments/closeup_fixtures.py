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


def main(argv):
    names = argv or list(SECTIONS)
    for name in names:
        if name not in SECTIONS:
            raise SystemExit(f"unknown section {name!r}; known: {', '.join(SECTIONS)}")
    for name in names:
        SECTIONS[name]()


if __name__ == "__main__":
    main(sys.argv[1:])
