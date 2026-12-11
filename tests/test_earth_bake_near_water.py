"""Bake 14: the desert dunes keep away from rivers and lakes (near_water), so a dune trough no
longer pulls a river under the lake it runs into."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb  # noqa: E402


def test_near_water_is_one_at_the_water_and_fades_out():
    wet = np.zeros((1, 40), dtype=np.float32)
    wet[0, 0] = 1.0
    lake = np.zeros(wet.shape, dtype=bool)
    w = eb.near_water(wet, lake)[0]
    near, far = eb.WATER_CALM_PX
    assert w[0] == 1.0 and w[int(near)] == 1.0
    assert 0.0 < w[int((near + far) / 2)] < 1.0
    assert w[int(far)] == 0.0 and w[-1] == 0.0
    assert np.all(np.diff(w) <= 0.0)


def test_lakes_count_as_water_and_no_water_means_no_calm():
    wet = np.zeros((20, 20), dtype=np.float32)
    lake = np.zeros(wet.shape, dtype=bool)
    assert not eb.near_water(wet, lake).any()
    lake[10, 10] = True
    assert eb.near_water(wet, lake)[10, 10] == 1.0


def test_faint_wetness_is_not_water():
    wet = np.full((5, 5), 0.01, dtype=np.float32)
    assert not eb.near_water(wet, np.zeros(wet.shape, dtype=bool)).any()
