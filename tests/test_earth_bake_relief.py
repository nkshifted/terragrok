"""The bake's polar relief: land heights stretched by a per-pixel factor, and which tiles bake 9 re-bakes."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb  # noqa: E402
import earth_ice as ei  # noqa: E402


def test_relief_doubles_land_and_leaves_sea():
    elev_m = np.array([[1000.0, 10.0, 0.0, -5.0, -800.0]], dtype=np.float32)
    plain = eb.to_world_heights(elev_m)
    got = eb.to_world_heights(elev_m, relief=np.full(elev_m.shape, 2.0))
    land = elev_m >= 0.0
    assert np.allclose(got[land], 2.0 * plain[land])
    assert np.array_equal(got[~land], plain[~land])


def test_relief_applies_to_extra_land_below_zero():
    elev_m = np.array([[-50.0, -50.0]], dtype=np.float32)
    extra = np.array([[True, False]])
    got = eb.to_world_heights(elev_m, extra_land=extra, relief=np.full(elev_m.shape, 2.0))
    assert np.isclose(got[0, 0], -50.0 * eb.V_SCALE * 2.0)
    assert got[0, 1] == eb.to_world_heights(elev_m, extra_land=extra)[0, 1]


def test_relief_none_is_the_plain_scale():
    elev_m = np.array([[1234.0, -40.0]], dtype=np.float32)
    assert np.array_equal(eb.to_world_heights(elev_m, relief=None), eb.to_world_heights(elev_m))


def test_point_relief_matches_the_pixel_factor():
    """A lake's factor (one point) is the factor of the pixel at that position, so tiles agree."""
    u = np.array([0.30, 0.31])
    v = np.array([0.95, 0.96])
    for uu in u:
        for vv in v:
            lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * vv))))
            s = ei.ice_at(np.array([uu]), np.array([vv]))
            want = float(ei.relief_factor(lat, 0.0 if s is None else s.cover[0, 0], 0.03))
            assert ei.relief_at(uu, vv, 0.03) == want


def test_relief_base_is_shared():
    assert abs(ei.base_exaggeration(0.03) - 3.13086) < 1e-4


def test_relief_constants_match_the_explorer_defaults():
    """viewer/src/earthRelief.js RELIEF_DEFAULTS (its test pins the same literals): the explorer
    uses them on tiles whose metadata has no earth.relief."""
    assert ei.RELIEF_TARGET == 1.5
    assert ei.RELIEF_K_MAX == 3.0
    assert round(ei.base_exaggeration(eb.V_SCALE), 5) == 3.13086


def test_upgrade_action():
    act = eb.upgrade_action
    assert eb.BAKE_VERSION == 9
    assert act(8, in_ice=False, in_old=False, may_exist=True) == "mark"
    assert act(8, in_ice=True, in_old=False, may_exist=True) == "bake"
    assert act(8, in_ice=False, in_old=True, may_exist=True) == "mark"  # bake 8 has the basins and the join
    assert act(7, in_ice=True, in_old=False, may_exist=True) == "bake"
    assert act(7, in_ice=False, in_old=True, may_exist=True) == "mark"
    assert act(6, in_ice=False, in_old=True, may_exist=True) == "bake"
    assert act(4, in_ice=False, in_old=False, may_exist=True) == "mark"
    assert act(9, in_ice=True, in_old=True, may_exist=True) == "skip"
    assert act(None, in_ice=True, in_old=False, may_exist=True) == "bake"  # a shelf the source called sea
    assert act(None, in_ice=True, in_old=False, may_exist=False) == "skip"  # open sea
    assert act(3, in_ice=False, in_old=False, may_exist=True) == "skip"  # too old to upgrade: bake it in full
