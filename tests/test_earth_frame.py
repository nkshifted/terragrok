"""TileFrame: where a map tile's pixels lie on the globe. MercatorFrame must reproduce the bake's
arithmetic before frames existed, bit for bit, so Mercator tiles bake byte-identically."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_frame import MercatorFrame  # noqa: E402
from earth_grid import GRID, equator_m_per_px, merc_to_lonlat, node_merc, tile_centre_lonlat, tile_id  # noqa: E402


# ---- The arithmetic as it was before frames (earth_bake.read_ground, earth_hydro._to_uv, _to_px,
# _tile_bounds at 893a290), kept here verbatim as the reference


def _old_axes(gi: int, gj: int, n: int, margin: int) -> tuple[np.ndarray, np.ndarray]:
    k = np.arange(-margin, n + margin, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    return lons, lats


def _old_to_uv(lonlat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    u = (lonlat[:, 0].astype(np.float64) + 180.0) / 360.0
    lat = np.radians(np.clip(lonlat[:, 1].astype(np.float64), -85.0, 85.0))
    return u, 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)


def _old_to_px(lonlat: np.ndarray, gi: int, gj: int, n: int, margin: int) -> np.ndarray:
    u, v = _old_to_uv(lonlat)
    east = (u * GRID - gi + GRID / 2.0) % GRID - GRID / 2.0
    return np.stack([east * (n - 1) + margin, (v * GRID - gj) * (n - 1) + margin], axis=1)


def _old_tile_bounds(gi: int, gj: int, n: int, margin: int) -> tuple[float, float, float, float]:
    west, north = merc_to_lonlat(node_merc(gi, -margin, n), node_merc(gj, -margin, n))
    east, south = merc_to_lonlat(node_merc(gi, n - 1 + margin, n), node_merc(gj, n - 1 + margin, n))
    return west, south, east, north


# ---- MercatorFrame


def test_lonlat_is_the_old_grids_exactly():
    n, margin = 64, 8
    lon2, lat2 = MercatorFrame(38, 27).lonlat(n, margin)
    lons, lats = _old_axes(38, 27, n, margin)
    old_lon, old_lat = np.meshgrid(lons, lats)
    assert lon2.shape == lat2.shape == (n + 2 * margin, n + 2 * margin)
    assert lon2.dtype == lat2.dtype == np.float64
    assert np.array_equal(lon2, old_lon) and np.array_equal(lat2, old_lat)
    assert lat2[0, 0] > lat2[-1, 0], "rows run top (north) to bottom"


def test_footprint_is_the_old_footprint_exactly():
    n, margin = 64, 8
    f = MercatorFrame(38, 27)
    _, lat2 = f.lonlat(n, margin)
    _, lats = _old_axes(38, 27, n, margin)
    old = np.broadcast_to((equator_m_per_px(n) * np.cos(np.radians(lats)))[:, None], lat2.shape)
    assert np.array_equal(f.footprint_m(n, lat2), old)


def test_bounds_are_the_old_tile_bounds():
    for gi, gj in ((0, 40), (GRID - 1, 40), (38, 27)):
        assert MercatorFrame(gi, gj).bounds(2048, 112) == _old_tile_bounds(gi, gj, 2048, 112)
    west, _, east, _ = MercatorFrame(0, 40).bounds(2048, 112)
    assert west < -180.0 < east, "the first column reaches past the 180 degree join"


def test_to_px_is_the_old_to_px_across_the_180_degree_join():
    n, margin = 2048, 112
    pts = np.array([[179.95, 65.0], [-179.95, 65.0], [179.999, -10.0], [-179.999, -10.0], [0.0, 0.0]], dtype=np.float32)
    for gi, gj in ((0, 20), (GRID - 1, 20), (0, 40), (GRID - 1, 40), (38, 27)):
        got = MercatorFrame(gi, gj).to_px(pts, n, margin)
        assert got.shape == (len(pts), 2)
        assert np.array_equal(got, _old_to_px(pts, gi, gj, n, margin))
    first = MercatorFrame(0, 20).to_px(pts[:2], n, margin)
    assert -30 < first[0, 0] - margin < 0 < first[1, 0] - margin < 30, "both sides of the join beside the tile"


def test_identity_detail_origin_and_meta():
    f = MercatorFrame(38, 27)
    assert f.id == tile_id(38, 27) == "earth_x38_y27"
    assert f.climate_key == "earth_x38_y27"
    assert f.grid == GRID
    assert f.detail_origin_px(2048, 112) == (float(38 * 2047 - 112), float(27 * 2047 - 112))
    assert f.meta_ids() == {"gi": 38, "gj": 27}
    assert f.centre_lonlat() == tile_centre_lonlat(38, 27)
    lat = tile_centre_lonlat(38, 27)[1]
    assert f.real_m_per_px(2048) == equator_m_per_px(2048) * math.cos(math.radians(lat))


def test_lake_relief_is_the_old_mercator_point_read(monkeypatch):
    """A lake's relief factor is read at its first shore vertex; for Mercator the frame asks
    earth_ice.relief_at at that vertex's Mercator (u mod 1, v), as real_lakes did."""
    import earth_ice

    seen = []
    monkeypatch.setattr(earth_ice, "relief_at", lambda u, v, v_scale: seen.append((u, v, v_scale)) or 1.25)
    pt = np.array([[-179.5, 70.0]], dtype=np.float32)
    assert MercatorFrame(0, 20).relief_at(float(pt[0, 0]), float(pt[0, 1]), 0.03) == 1.25
    u, v = _old_to_uv(pt)
    assert seen == [(float(u[0] % 1.0), float(v[0]), 0.03)]


def test_ice_and_relief_go_through_positions():
    """earth_ice.ice_at_lonlat / relief_factor over the frame's grids give what ice_at / relief_grid
    over the Mercator axes did (no BedMachine needed: a toy grid)."""
    import earth_ice as ei

    g = _toy_ice_grid()
    n, margin = 64, 8
    f = MercatorFrame(19, 11)  # 94.5-90 W, about 78 N: the toy grid's edge crosses it
    k = np.arange(-margin, n + margin, dtype=np.float64)
    u = np.array([node_merc(19, a, n) for a in k])
    v = np.array([node_merc(11, a, n) for a in k])
    old = ei.ice_at(u, v, [g])
    new = f.ice(n, margin, grids=[g])
    assert old is not None and new is not None
    for name in ("cover", "ice", "floating", "ocean", "surface_m", "bed_m"):
        assert np.array_equal(getattr(old, name), getattr(new, name))
    assert np.array_equal(f.relief(new, n, margin, 0.03), ei.relief_grid(v, old, 0.03))
    assert f.relief(None, n, margin, 0.03) is None


def _toy_ice_grid():
    """A small polar stereographic grid (EPSG:3413) around 78 N 93 W, all grounded ice."""
    import earth_ice as ei
    from rasterio.warp import transform

    xs, ys = transform("EPSG:4326", "EPSG:3413", [-93.0], [78.0])
    size, dx = 24, 5000.0
    x0, y0 = xs[0] - size / 2 * dx, ys[0] + size / 2 * dx
    mask = np.full((size, size), ei.MASK_GROUNDED, dtype=np.uint8)
    surface = np.full((size, size), 1500.0, dtype=np.float32)
    bed = np.full((size, size), 200.0, dtype=np.float32)
    return ei.IceGrid(crs="EPSG:3413", x0=x0, y0=y0, dx=dx, dy=-dx, mask=mask, surface=surface, bed=bed)


# ---- PolarFrame

from earth_frame import PolarFrame, TileFrame  # noqa: E402
from earth_polar import POLAR_GRID, POLE_TILE, PROJ_M_PER_UNIT, ground_m_per_unit, lonlat_to_xz, xz_to_lonlat  # noqa: E402


def test_frames_conform_to_the_protocol():
    assert isinstance(MercatorFrame(38, 27), TileFrame)
    assert isinstance(PolarFrame("n", 17, 17), TileFrame)

    class Short:  # a frame missing a member fails loudly
        id = "x"

        def lonlat(self, n, margin): ...

    assert not isinstance(Short(), TileFrame)


def test_polar_frame_lonlat():
    lon2, lat2 = PolarFrame("s", 17, 17).lonlat(65, 4)
    assert lon2.shape == lat2.shape == (73, 73)
    assert lat2[4 + 32, 4 + 32] == -90.0
    assert (lat2 <= -89.0).all()


def test_polar_neighbours_share_edges():
    a_lon, a_lat = PolarFrame("n", 10, 12).lonlat(65, 0)
    b_lon, b_lat = PolarFrame("n", 11, 12).lonlat(65, 0)
    assert np.allclose(a_lon[:, -1], b_lon[:, 0], rtol=0, atol=1e-12)
    assert np.allclose(a_lat[:, -1], b_lat[:, 0], rtol=0, atol=1e-12)
    c_lon, c_lat = PolarFrame("n", 10, 13).lonlat(65, 0)  # and the row below
    assert np.allclose(a_lon[-1], c_lon[0], rtol=0, atol=1e-12) and np.allclose(a_lat[-1], c_lat[0], rtol=0, atol=1e-12)


def test_polar_rows_and_columns_follow_the_map():
    """Columns grow with +x (east at lon 0), rows with +z (south at lon 0 on both maps)."""
    for pole in ("n", "s"):
        lon2, lat2 = PolarFrame(pole, 17, 10).lonlat(33, 0)  # a tile on the lon 0 side... or 180
        x0, z0 = lonlat_to_xz(pole, lon2[0, 0], lat2[0, 0])
        x1, z1 = lonlat_to_xz(pole, lon2[-1, -1], lat2[-1, -1])
        assert x1 > x0 and z1 > z0


def test_polar_bounds_cover_the_pole():
    west, south, east, north = PolarFrame("n", 17, 17).bounds(2048, 112)
    assert (west, east, north) == (-180.0, 180.0, 90.0)
    _, lat2 = PolarFrame("n", 17, 17).lonlat(2048, 112)
    assert south <= lat2.min() + 1e-9 and south > 89.0
    west, south, east, north = PolarFrame("s", 17, 17).bounds(2048, 112)
    assert (west, east, south) == (-180.0, 180.0, -90.0) and north < -89.0


def test_polar_bounds_hold_every_sample():
    for pole, i, j in (("n", 5, 20), ("s", 30, 3), ("n", 16, 17), ("n", 17, 5), ("s", 17, 29)):
        f = PolarFrame(pole, i, j)
        west, south, east, north = f.bounds(257, 14)
        lon2, lat2 = f.lonlat(257, 14)
        assert south - 1e-9 <= lat2.min() and lat2.max() <= north + 1e-9
        assert -180.0 <= west < east <= west + 360.0
        lon_in = west + (lon2 - west) % 360.0  # every sample's longitude, a whole number of turns from inside
        assert (lon_in <= east + 1e-9).all()


def test_polar_bounds_across_180_find_both_sides():
    """The north map's 180 degree meridian runs along -z from the pole: tile (17, 5) straddles it.
    Its bounds reach past 180, and earth_hydro._hits finds a lake on either side."""
    from earth_hydro import _hits

    f = PolarFrame("n", 17, 5)
    lon2, _ = f.lonlat(257, 14)
    assert lon2.max() > 170 and lon2.min() < -170
    west, south, east, north = f.bounds(257, 14)
    assert east > 180.0
    mid = (south + north) / 2.0
    bbox = np.array([[179.0, mid, 179.5, mid + 0.01], [-179.5, mid, -179.0, mid + 0.01], [0.0, mid, 1.0, mid + 0.01]])
    assert _hits(bbox, (west, south, east, north)).tolist() == [0, 1]


def test_polar_to_px_inverts_lonlat():
    for pole, i, j in (("n", 17, 17), ("s", 3, 30), ("n", 17, 5)):
        f = PolarFrame(pole, i, j)
        n, margin = 129, 7
        lon2, lat2 = f.lonlat(n, margin)
        pts = np.stack([lon2.ravel(), lat2.ravel()], axis=1)
        px = f.to_px(pts, n, margin)
        cols, rows = np.meshgrid(np.arange(n + 2 * margin), np.arange(n + 2 * margin))
        if f.holds_pole:
            keep = lat2.ravel() != (90.0 if pole == "n" else -90.0)  # the pole has no longitude to place it by
        else:
            keep = np.ones(pts.shape[0], dtype=bool)
        assert np.allclose(px[keep, 0], cols.ravel()[keep], atol=1e-6)
        assert np.allclose(px[keep, 1], rows.ravel()[keep], atol=1e-6)


def test_polar_footprint_and_identity():
    f = PolarFrame("s", 3, 30)
    assert f.id == "earth_s_x03_y30" == f.climate_key
    assert f.grid == POLAR_GRID == 35
    assert not f.holds_pole and PolarFrame("s", POLE_TILE, POLE_TILE).holds_pole
    _, lat2 = f.lonlat(65, 2)
    assert np.allclose(f.footprint_m(65, lat2), ground_m_per_unit(lat2) * 4800.0 / 64, rtol=1e-12)
    assert f.meta_ids() == {"polar": "s", "pi": 3, "pj": 30, "projMPerUnit": PROJ_M_PER_UNIT}
    assert f.detail_origin_px(2048, 112) == (float(3 * 2047 - 112), float(30 * 2047 - 112))
    lon, lat = f.centre_lonlat()
    x, z = lonlat_to_xz("s", lon, lat)
    assert abs(x - (3 - 17) * 4800.0) < 1e-6 and abs(z - (30 - 17) * 4800.0) < 1e-6
    assert f.real_m_per_px(2048) == ground_m_per_unit(lat) * 4800.0 / 2047
    assert PolarFrame("n", 17, 17).centre_lonlat() == xz_to_lonlat("n", 0.0, 0.0) == (0.0, 90.0)


def test_polar_climate_grid_is_the_same_tile():
    """climate_on_tile reads pixel k of the tile at coarse sample clim_margin + k (c - 1) / (n - 1):
    the 512 climate grid with its margin must be the same tile as the 2048 one with its own."""
    f = PolarFrame("n", 12, 20)
    n, margin = 2048, 112
    cm = margin * 512 // n
    fine_lon, fine_lat = f.lonlat(n, margin)
    coarse_lon, coarse_lat = f.lonlat(512, cm)
    for k in (0, 2047):
        assert abs(coarse_lon[cm + k * 511 // 2047, cm + k * 511 // 2047] - fine_lon[margin + k, margin + k]) < 1e-9
        assert abs(coarse_lat[cm + k * 511 // 2047, cm + k * 511 // 2047] - fine_lat[margin + k, margin + k]) < 1e-9


def test_polar_ice_and_relief_go_through_positions():
    import earth_ice as ei
    from earth_polar import tile_at
    from rasterio.warp import transform

    xs, ys = transform("EPSG:4326", "EPSG:3413", [-60.0], [82.0])
    size, dx = 24, 5000.0
    g = ei.IceGrid(
        crs="EPSG:3413", x0=xs[0] - size / 2 * dx, y0=ys[0] + size / 2 * dx, dx=dx, dy=-dx,
        mask=np.full((size, size), ei.MASK_GROUNDED, dtype=np.uint8),
        surface=np.full((size, size), 1500.0, dtype=np.float32), bed=np.full((size, size), 200.0, dtype=np.float32),
    )
    f = PolarFrame("n", *tile_at("n", -60.0, 82.0))
    n, margin = 64, 8
    lon2, lat2 = f.lonlat(n, margin)
    want = ei.ice_at_lonlat(lon2, lat2, [g])
    got = f.ice(n, margin, grids=[g])
    assert want is not None and got is not None
    assert np.array_equal(got.cover, want.cover)
    assert np.array_equal(f.relief(got, n, margin, 0.03), ei.relief_factor(lat2, want.cover, 0.03))
    assert f.relief(None, n, margin, 0.03) is None
    lon, lat = float(lon2[40, 40]), float(lat2[40, 40])
    point = ei.ice_at_lonlat(np.array([[lon]]), np.array([[lat]]), [g])
    assert f.relief_at(lon, lat, 0.03, grids=[g]) == float(ei.relief_factor(lat, point.cover[0, 0], 0.03))
