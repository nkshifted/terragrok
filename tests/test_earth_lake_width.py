"""Lake outlines too thin to draw are not lakes: a river runs through them instead."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_hydro import drop_thin_lake_parts  # noqa: E402


def _lake_with_finger(width: int) -> np.ndarray:
    m = np.zeros((40, 40), dtype=bool)
    m[25:38, 5:35] = True  # the lake's body
    m[3:25, 20 : 20 + width] = True  # a strip up the river valley
    return m


def test_a_strip_one_or_two_pixels_wide_is_dropped():
    for width in (1, 2):
        out = drop_thin_lake_parts(_lake_with_finger(width))
        assert not out[3:24, 20 : 20 + width].any()


def test_the_lake_body_and_wide_arms_stay():
    m = _lake_with_finger(3)
    out = drop_thin_lake_parts(m)
    assert out[26:37, 6:34].all()  # the body, short of its edge pixels
    assert out[3:25, 20:23].all()  # three pixels wide: drawn, so kept whole


def test_nothing_is_added():
    m = _lake_with_finger(1)
    assert not (drop_thin_lake_parts(m) & ~m).any()
