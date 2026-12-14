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
    land = elev_m >= 0.0
    plain = eb.to_world_heights(elev_m, land)
    got = eb.to_world_heights(elev_m, land, relief=np.full(elev_m.shape, 2.0))
    assert np.allclose(got[land], 2.0 * plain[land])
    assert np.array_equal(got[~land], plain[~land])


def test_relief_applies_to_extra_land_below_zero():
    elev_m = np.array([[-50.0, -50.0]], dtype=np.float32)
    extra = np.array([[True, False]])
    got = eb.to_world_heights(elev_m, land=extra, relief=np.full(elev_m.shape, 2.0))
    assert np.isclose(got[0, 0], -50.0 * eb.V_SCALE * 2.0)
    assert got[0, 1] == eb.to_world_heights(elev_m, land=extra)[0, 1]


def test_relief_none_is_the_plain_scale():
    elev_m = np.array([[1234.0, -40.0]], dtype=np.float32)
    land = elev_m >= 0.0
    assert np.array_equal(eb.to_world_heights(elev_m, land, relief=None), eb.to_world_heights(elev_m, land))


def _fractional_grid() -> ei.IceGrid:
    """A small Greenland-style grid at about 80N (k = 3 there): covered ground in columns 0-3,
    no data in 4-7, so cover falls through every fraction across columns 3-4."""
    from rasterio.warp import transform

    mask = np.full((8, 8), ei.MASK_GROUNDED, np.uint8)
    surface = np.full((8, 8), 1500.0, np.float32)
    surface[:, 4:] = np.nan
    bed = np.where(np.isfinite(surface), 200.0, np.nan).astype(np.float32)
    x0, y0 = transform("EPSG:4326", "EPSG:3413", [-40.0], [80.0])
    return ei.IceGrid(crs="EPSG:3413", x0=x0[0], y0=y0[0], dx=500.0, dy=-500.0, mask=mask, surface=surface, bed=bed)


def test_point_relief_matches_the_pixel_factor():
    """A lake's factor (one point, relief_at) is the factor the bake gives the pixel at that
    position (relief_grid over ice_at), so tiles agree: checked where cover is fractional."""
    from rasterio.warp import transform

    g = _fractional_grid()
    # A Mercator lattice across the cover's fade: grid cells (r, c) in 2..5 x 2..6
    xs = g.x0 + np.linspace(2.0, 6.0, 9) * g.dx
    ys = g.y0 + np.linspace(2.0, 5.0, 4) * g.dy
    lon, lat = transform(g.crs, "EPSG:4326", xs.tolist(), [float(ys.mean())] * len(xs))
    u = (np.asarray(lon) + 180.0) / 360.0
    _, lat_c = transform(g.crs, "EPSG:4326", [float(xs.mean())] * len(ys), ys.tolist())
    v = 0.5 - np.log(np.tan(np.pi / 4 + np.radians(np.asarray(lat_c)) / 2)) / (2 * np.pi)
    s = ei.ice_at(u, v, grids=[g])
    assert s is not None
    pixel = ei.relief_grid(v, s, eb.V_SCALE)
    assert ((s.cover > 0.5) & (s.cover < 0.999)).any()  # fractional cover the factor depends on
    assert (pixel > 1.0).any() and (pixel < pixel.max()).any() and (pixel == 1.0).any()
    for j, vv in enumerate(v):
        for i, uu in enumerate(u):
            assert ei.relief_at(float(uu), float(vv), eb.V_SCALE, grids=[g]) == pixel[j, i]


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
    assert eb.BAKE_VERSION == 15
    # 11 to 15 changed every tile with a river or flat sea: nothing older is upgraded, `bake_all` bakes it
    for bake in (4, 8, 9, 10, 11, 12, 13, 14):
        assert act(bake, in_ice=False, in_old=False, may_exist=True) == "skip"
        assert act(bake, in_ice=True, in_old=True, in_join=True, may_exist=True) == "skip"
    assert act(15, in_ice=True, in_old=True, in_join=True, may_exist=True) == "skip"
    assert act(None, in_ice=True, in_old=False, may_exist=True) == "bake"  # a shelf the source called sea
    assert act(None, in_ice=True, in_old=False, may_exist=False) == "skip"  # open sea


def test_neighbours_read_the_same_climate_on_their_shared_edge():
    # Each tile's climate is sampled on its own coarse grid (tiles 511 coarse samples apart) and
    # spread to the tile's pixels (2047 apart). Both tiles must land on the same world points.
    n, m, cn = eb.TILE_PX, eb.MARGIN_PX, 512
    cm = m * cn // n

    def coarse(gi):  # a climate that varies along x only, sampled where read_climate samples it
        x = gi * (cn - 1) + np.arange(-cm, cn + cm, dtype=np.float64)
        return np.tile(np.sin(x / 40.0) * 10.0 + x * 0.01, (cn + 2 * cm, 1)).astype(np.float32)

    west, east = eb.climate_on_tile(coarse(40), n, m, cm), eb.climate_on_tile(coarse(41), n, m, cm)
    assert west.shape == (n + 2 * m, n + 2 * m)
    edge = m + n - 1
    np.testing.assert_allclose(west[:, edge - 40 : edge + m], east[:, m - 40 : m + m], atol=1e-4)
