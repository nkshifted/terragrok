import base64
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

from tile_pack import HEIGHT_STEP, pack_heights, pack_planes, quantise_heights, unpack_heights, unpack_planes

FIXTURE = Path(__file__).resolve().parent.parent / "viewer" / "tests" / "fixtures" / "tilePack.json"


def _sample(n=8):
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    heights = (-55.0 + 40.0 * xx + 3.3 * yy * yy + np.sin(xx * 1.7) * 2.0).astype(np.float32)
    heights[0, 0] = 265.44  # Everest
    planes = np.stack([(xx * 37 + yy * 11) % 256, (xx > 3) * 255, yy * 30, (xx * yy) % 256], axis=-1).astype(np.uint8)
    return heights, planes


def test_heights_round_trip_within_half_a_step():
    h, _ = _sample()
    back = unpack_heights(pack_heights(h), h.shape[0])
    assert back.dtype == np.float32 and float(np.abs(back - h).max()) <= HEIGHT_STEP / 2 + 1e-4


def test_planes_round_trip_exactly():
    _, p = _sample()
    assert np.array_equal(unpack_planes(pack_planes(p), p.shape[0], 4), p)


def test_a_shared_edge_stays_shared():
    rng = np.random.default_rng(3)
    edge = rng.uniform(-55, 260, 64).astype(np.float32)
    west = rng.uniform(-55, 260, (64, 64)).astype(np.float32)
    east = rng.uniform(-55, 260, (64, 64)).astype(np.float32)
    west[:, -1] = edge
    east[:, 0] = edge
    assert np.array_equal(unpack_heights(pack_heights(west), 64)[:, -1], unpack_heights(pack_heights(east), 64)[:, 0])


def test_heights_out_of_range_are_clamped_not_wrapped():
    q = quantise_heights(np.array([[-500.0, 9000.0]], dtype=np.float32))
    assert q[0, 0] == 0 and q[0, 1] == 65535


def test_the_viewer_fixture_is_what_the_packer_writes():
    """viewer/tests/tilePack.test.mjs decodes this file: regenerate it if the format changes
    (delete it and run this test)."""
    import json

    h, p = _sample()
    want = {
        "n": 8,
        "heights": base64.b64encode(pack_heights(h)).decode(),
        "planes": base64.b64encode(pack_planes(p)).decode(),
        "expectHeights": [round(float(v), 6) for v in unpack_heights(pack_heights(h), 8).ravel()],
        "expectPlanes": p.ravel().tolist(),
    }
    if not FIXTURE.exists():
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(json.dumps(want))
    assert json.loads(FIXTURE.read_text()) == want


def test_unpack_with_the_offset_and_step_it_was_packed_with():
    h = np.array([[-546.75, 0.0], [12.5, 440.0]], dtype=np.float32)
    back = unpack_heights(pack_heights(h, -576.0, 1.0 / 64.0), 2, -576.0, 1.0 / 64.0)
    assert np.abs(back - h).max() <= 1.0 / 128.0
