import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import size_source_defects as z  # noqa: E402


def test_disagreement_ignores_a_coast_a_pixel_off():
    cop = np.zeros((20, 20), dtype=bool)
    cop[:, 10:] = True
    src = np.zeros((20, 20), dtype=bool)
    src[:, 11:] = True
    assert not z.disagreement(src, cop).any()


def test_disagreement_finds_a_land_strip_in_the_sea():
    cop = np.zeros((20, 20), dtype=bool)
    src = cop.copy()
    src[:, 9:11] = True
    assert z.disagreement(src, cop).sum() == 40


def test_blob_bounds_keeps_only_the_blob_touching_the_seam():
    dis = np.zeros((30, 30), dtype=bool)
    dis[5:15, 10:12] = True  # touches the seam
    dis[25:28, 25:28] = True  # elsewhere
    seam = np.zeros_like(dis)
    seam[:, 11] = True
    assert z.blob_bounds(dis, seam) == (5, 14, 10, 11)
    assert z.blob_bounds(dis, np.zeros_like(dis)) is None


def test_committed_boxes_are_valid():
    import earth_copernicus as ec

    boxes = ec.load_boxes(Path(z.__file__).resolve().parent / "source_defects.json")
    assert len(boxes) == 8
    for west, south, east, north in boxes:
        assert west < east and south < north
        assert north < 60.0
