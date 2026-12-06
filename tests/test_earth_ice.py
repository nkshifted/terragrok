import sys
from pathlib import Path

import numpy as np
from rasterio.warp import transform

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_ice as ei  # noqa: E402
from earth_grid import merc_to_lonlat  # noqa: E402

D = 500.0


def _grid(crs="EPSG:3413", x0=0.0, y0=-1_000_000.0, d=D):
    """6x6 block: ocean in column 0, free land in 1, grounded ice in 2-4 (surface 2500 m), floating in 5 (30 m)."""
    mask = np.zeros((6, 6), np.uint8)
    mask[:, 1] = ei.MASK_FREE_LAND
    mask[:, 2:5] = ei.MASK_GROUNDED
    mask[:, 5] = ei.MASK_FLOATING
    surface = np.zeros((6, 6), np.float32)
    surface[:, 1] = 100.0
    surface[:, 2:5] = 2500.0
    surface[:, 5] = 30.0
    bed = np.full((6, 6), -100.0, np.float32)
    bed[:, 1:5] = 50.0
    return ei.IceGrid(crs=crs, x0=x0, y0=y0, dx=d, dy=-d, mask=mask, surface=surface, bed=bed)


def _lonlat(g, r, c):
    """lon/lat of (fractional) cell coordinates (r, c)."""
    x = g.x0 + np.asarray(c, float) * g.dx
    y = g.y0 + np.asarray(r, float) * g.dy
    lon, lat = transform(g.crs, "EPSG:4326", x.ravel().tolist(), y.ravel().tolist())
    return np.array(lon).reshape(x.shape), np.array(lat).reshape(x.shape)


def test_sample_is_a_cubic_bspline_of_the_cells():
    g = _grid()
    lon, lat = _lonlat(g, np.array([2.0, 2.0]), np.array([1.5, 3.0]))
    s = ei.sample_grid(g, lon, lat)
    # Halfway between columns 1 and 2 the four columns 0-3 weigh 1, 23, 23, 1 (/48)
    assert np.allclose(s.cover, 1.0, atol=1e-4)
    assert np.allclose(s.ice, [0.5, 1.0], atol=1e-4)
    assert np.allclose(s.surface_m, [(0 * 1 + 100 * 23 + 2500 * 24) / 48, 2500.0], atol=0.5)
    assert np.allclose(s.floating, 0.0, atol=1e-4)


def test_classes_split_the_cover():
    g = _grid()
    lon, lat = _lonlat(g, np.array([2.0, 2.0, 2.0]), np.array([0.5, 4.5, 5.0]))
    s = ei.sample_grid(g, lon, lat)
    # Columns -1 and 6 are off the grid: cover is short by their weight
    assert np.allclose(s.cover, [47 / 48, 47 / 48, 5 / 6], atol=1e-4)
    assert np.allclose(s.ocean, [23 / 48, 0.0, 0.0], atol=1e-4)
    assert np.allclose(s.floating, [0.0, 23 / 48, 4 / 6], atol=1e-4)
    assert np.isclose(s.ice[2], 5 / 6, atol=1e-4)  # a floating cell is ice
    assert np.all(s.ice + s.ocean <= s.cover + 1e-4)
    assert np.all(s.floating <= s.ice + 1e-4)


def test_outside_grid_is_not_covered():
    g = _grid()
    lon, lat = _lonlat(g, np.array([2.0, 2.0, -10.0]), np.array([20.0, -30.0, 2.0]))
    s = ei.sample_grid(g, lon, lat)
    assert np.all(s.cover == 0) and np.all(s.ice == 0)
    assert np.all(np.isfinite(s.surface_m)) and np.all(np.isfinite(s.bed_m))


def test_fill_value_is_no_data():
    g = _grid()
    g.surface[3, 3] = -9999.0
    lon, lat = _lonlat(g, np.array([3.0, 1.0]), np.array([3.0, 3.0]))
    s = ei.sample_grid(g, lon, lat)
    # The hole's own cell weighs (4/6)^2 at its centre; its neighbours speak for the rest
    assert np.isclose(s.cover[0], 1 - (4 / 6) ** 2, atol=1e-4) and np.isclose(s.ice[0], s.cover[0], atol=1e-4)
    assert np.isclose(s.surface_m[0], 2500.0, atol=0.5)
    assert s.cover[1] > 0.99 and np.isclose(s.surface_m[1], 2500.0, atol=0.5)


def test_vostok_is_grounded_ice():
    g = _grid(crs="EPSG:3031")
    g.mask[:, 2:5] = ei.MASK_VOSTOK
    lon, lat = _lonlat(g, np.array([2.5]), np.array([3.0]))
    s = ei.sample_grid(g, lon, lat)
    assert np.isclose(s.ice[0], 1.0, atol=1e-4) and np.isclose(s.cover[0], 1.0, atol=1e-4)


def test_nan_surface_is_no_data():
    g = _grid()
    g.surface[3, 3] = np.nan
    lon, lat = _lonlat(g, np.array([3.0, 3.2, 1.0]), np.array([3.0, 3.0, 3.0]))
    s = ei.sample_grid(g, lon, lat)
    assert np.isclose(s.cover[0], 1 - (4 / 6) ** 2, atol=1e-4)
    assert np.all(np.isfinite(s.surface_m)) and np.all(np.isfinite(s.bed_m))
    assert 0 < s.cover[1] < 1 and s.cover[2] > 0.99


def _antarctic():
    """A 3031 grid of 400 km cells over the pole, all grounded ice."""
    g = _grid(crs="EPSG:3031", x0=-1_000_000.0, y0=1_000_000.0, d=400_000.0)
    g.mask[:] = ei.MASK_GROUNDED
    g.surface[:] = 2800.0
    return g


def test_ice_at_is_position_only():
    g = _grid(crs="EPSG:3413", x0=-1250.0 - 600_000.0, y0=-1_250_000.0)
    g.mask[:] = ei.MASK_GROUNDED
    g.surface[:] = 2500.0
    lon0, lat0 = _lonlat(g, np.array([2.5]), np.array([2.5]))
    u0 = (lon0[0] + 180.0) / 360.0
    v0 = 0.5 - np.log(np.tan(np.pi / 4 + np.radians(lat0[0]) / 2)) / (2 * np.pi)
    step = 1e-5
    ua = u0 + step * np.arange(-3, 4)
    va = v0 + step * np.arange(-3, 4)
    a = ei.ice_at(ua, va, [g])
    b = ei.ice_at(ua[2:], va[1:6], [g])
    assert a is not None and b is not None
    assert a.cover.shape == (7, 7) and b.cover.shape == (5, 5)
    assert np.array_equal(a.ice[1:6, 2:], b.ice)
    assert np.array_equal(a.surface_m[1:6, 2:], b.surface_m)


def test_ice_at_wraps_at_the_join():
    g = _antarctic()
    v = np.array([0.999])
    a = ei.ice_at(np.array([0.0]), v, [g])
    b = ei.ice_at(np.array([1.0]), v, [g])
    assert merc_to_lonlat(0.0, 0.999)[1] < -84
    assert a is not None and b is not None
    assert np.allclose(a.cover, 1.0, atol=1e-4)
    assert np.allclose(a.ice, b.ice, atol=1e-4) and np.allclose(a.surface_m, b.surface_m, atol=1e-2)


def test_ice_at_none_far_from_ice():
    g = _grid()
    assert ei.ice_at(np.linspace(0.45, 0.55, 5), np.linspace(0.48, 0.52, 4), [g]) is None


def test_far_window_is_not_reprojected(monkeypatch):
    import rasterio.warp

    g = _grid()
    lon, lat = np.meshgrid(np.linspace(-10, 10, 8), np.linspace(-5, 5, 8))  # the equator
    real = rasterio.warp.transform
    calls = []

    def spy(src, dst, xs, ys):
        calls.append(len(xs))
        return real(src, dst, xs, ys)

    monkeypatch.setattr(rasterio.warp, "transform", spy)
    s = ei.sample_grid(g, lon, lat)
    assert np.all(s.cover == 0)
    assert calls == [65 * 65]  # only the grid footprint was transformed, never the 64 points
    assert ei.ice_at(np.linspace(0.45, 0.55, 5), np.linspace(0.48, 0.52, 4), [g]) is None


def _sample(cover, ice, floating, ocean, surface, bed):
    f = lambda a: np.asarray(a, dtype=np.float32)  # noqa: E731
    return ei.IceSample(f(cover), f(ice), f(floating), f(ocean), f(surface), f(bed))


def test_trench_is_filled():
    e = np.array([2500.0, 265.0, 2495.0], dtype=np.float32)
    s = _sample([1, 1, 1], [1, 1, 1], [0, 0, 0], [0, 0, 0], [2500, 2498, 2495], [100, 100, 100])
    out, ice_land = ei.apply_ice(e, s)
    np.testing.assert_allclose(out, [2500, 2498, 2495])
    assert ice_land.all()


def test_false_sea_on_free_land_is_land():
    s = _sample([1], [0], [0], [0], [12], [5])
    out, ice_land = ei.apply_ice(np.array([-50.0], dtype=np.float32), s)
    assert out[0] == 12.0
    assert ice_land[0]


def test_slab_on_ocean_is_sea():
    s = _sample([1], [0], [0], [1], [0], [-490])
    out, ice_land = ei.apply_ice(np.array([15.7], dtype=np.float32), s)
    assert out[0] == -490.0
    assert not ice_land[0]


def test_ice_never_below_sea():
    s = _sample([1], [1], [1], [0], [0.3], [-300])
    out, ice_land = ei.apply_ice(np.array([-20.0], dtype=np.float32), s)
    assert out[0] >= ei.ICE_MIN_M
    assert ice_land[0]


def test_apply_ice_cover_ramp_has_no_step():
    ramp = np.linspace(0.0, 1.0, 8, dtype=np.float32)
    e = np.full(8, 400.0, dtype=np.float32)
    s = _sample(np.ones(8), ramp, np.zeros(8), np.zeros(8), np.full(8, 600.0), np.full(8, 300.0))
    out, _ = ei.apply_ice(e, s)
    assert np.abs(np.diff(out)).max() <= 30.0


def test_none_sample_changes_nothing():
    e = np.array([1.0, -5.0], dtype=np.float32)
    out, ice_land = ei.apply_ice(e, None)
    assert out is e
    assert ice_land is None


def _tile_grid(gi, gj, shrink=0.0, cells=60):
    """A 3413 grid all grounded ice whose covered cells fill tile (gi, gj), less `shrink` (in tiles) on each side."""
    from earth_grid import GRID

    lo_u, hi_u = (gi + shrink) / GRID, (gi + 1 - shrink) / GRID
    lo_v, hi_v = (gj + shrink) / GRID, (gj + 1 - shrink) / GRID
    t = np.linspace(0.0, 1.0, 41)
    bu = np.concatenate([lo_u + t * (hi_u - lo_u), np.full(41, hi_u), hi_u - t * (hi_u - lo_u), np.full(41, lo_u)])
    bv = np.concatenate([np.full(41, lo_v), lo_v + t * (hi_v - lo_v), np.full(41, hi_v), hi_v - t * (hi_v - lo_v)])
    lonlat = np.array([merc_to_lonlat(a, b) for a, b in zip(bu, bv)])
    xs, ys = transform("EPSG:4326", "EPSG:3413", lonlat[:, 0].tolist(), lonlat[:, 1].tolist())
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    d = max(x1 - x0, y1 - y0) / (cells - 1)
    g = _grid(x0=x0 - d, y0=y1 + d, d=d)
    rows = cols = cells + 2
    g = ei.IceGrid(g.crs, g.x0, g.y0, d, -d, np.full((rows, cols), ei.MASK_GROUNDED, np.uint8), np.full((rows, cols), 2500.0, np.float32), np.zeros((rows, cols), np.float32))
    # Keep only cells whose centre lies in the (shrunk) tile
    r, c = np.meshgrid(np.arange(rows), np.arange(cols), indexing="ij")
    lon, lat = _lonlat(g, r, c)
    u = (lon + 180.0) / 360.0
    v = 0.5 - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / (2 * np.pi)
    inside = (u >= lo_u) & (u <= hi_u) & (v >= lo_v) & (v <= hi_v)
    g.surface[~inside] = np.nan
    return g


def test_ice_tiles_marks_padded_reach():
    from earth_grid import GRID

    gi, gj = 30, 10
    marked = ei.ice_tiles([_tile_grid(gi, gj)], margin_px=96)
    want = np.zeros((GRID, GRID), bool)
    want[gj - 1 : gj + 2, gi - 1 : gi + 2] = True
    assert np.array_equal(marked, want)
    # Ice well inside the tile (farther from its edges than the neighbours' margins reach) marks it alone
    inner = ei.ice_tiles([_tile_grid(gi, gj, shrink=0.15)], margin_px=96)
    want[:] = False
    want[gj, gi] = True
    assert np.array_equal(inner, want)


def test_ice_tiles_over_the_pole_marks_the_whole_row():
    from earth_grid import GRID

    marked = ei.ice_tiles([_antarctic()], margin_px=96)
    assert marked[GRID - 1].all()
    assert not marked[: GRID // 2].any()


def test_ice_tiles_land_only_skips_open_ocean():
    g = _tile_grid(30, 10)
    g.mask[:] = ei.MASK_OCEAN
    assert ei.ice_tiles([g], margin_px=96).sum() == 9
    assert not ei.ice_tiles([g], margin_px=96, land_only=True).any()


def _two_lands():
    """A 40x60 sea with a home landmass in the middle right (cols 40-55), a foreign one running off the
    grid's left edge (cols < 12), an island near each, and the strait between them."""
    land = np.zeros((40, 60), bool)
    land[2:38, 40:56] = True  # home
    land[:, :12] = True  # foreign: it runs off the grid
    land[18:21, 34:37] = True  # home's island, 3 cells off its coast
    land[5:8, 14:17] = True  # foreign island, 2 cells off the foreign coast
    return land


def test_foreign_land_is_dropped_and_all_the_sea_kept():
    land = _two_lands()
    land[20:23, 4:7] = False  # a lake inside the foreign land
    land[20:23, 46:49] = False  # and one inside home
    drop = ei._foreign_land(land, home=[(10, 50)])
    want = np.zeros_like(land)
    want[:, :12] = True  # the foreign land, its lake included
    want[5:8, 14:17] = True  # the foreign island goes with the land it is nearer to
    assert np.array_equal(drop, want)  # home, its island and lake, and the open sea are kept
    # So the rim runs along the foreign coast: no kept land touches dropped land
    for axis in (0, 1):
        a, b = np.moveaxis(drop, axis, 0), np.moveaxis(land, axis, 0)
        assert not ((a[1:] & ~a[:-1] & b[:-1]) | (a[:-1] & ~a[1:] & b[1:])).any()


def test_foreign_coast_is_covered_only_as_sea():
    """Next to dropped land the grid speaks only through its sea cells: wherever it covers a
    point there (cover >= 0.5, what the climate alpha calls covered), it says sea, so the bake
    makes it sea and no covered land meets the summer rule along a line."""
    g = _grid()
    g.mask[:] = ei.MASK_OCEAN
    g.mask[:, 3:] = ei.MASK_FREE_LAND
    g.surface[:, 3:] = np.nan  # dropped (foreign) land
    g.bed[:, 3:] = np.nan
    r, c = np.meshgrid(np.linspace(0.5, 4.5, 9), np.linspace(0.0, 5.0, 41), indexing="ij")
    s = ei.sample_grid(g, *_lonlat(g, r, c))
    assert (s.cover[:, c[0] >= 4.0] == 0).all()  # two cells past the last sea cell
    covered = s.cover >= 0.5
    assert covered.any() and (s.ocean[covered] >= 0.5).all()
    out, ice_land = ei.apply_ice(np.full(s.cover.shape, 30.0, np.float32), s)
    assert (out[covered] < 0).all() and not ice_land.any()


def test_foreign_land_needs_seeds_on_land():
    land = _two_lands()
    import pytest

    with pytest.raises(ValueError):
        ei._foreign_land(land, home=[(20, 25)])


def test_nothing_foreign_when_no_land_runs_off_the_grid():
    land = _two_lands()
    land[:, :12] = False
    land[5:8, 14:17] = False
    assert not ei._foreign_land(land, home=[(20, 50)]).any()


def test_rock_patches_in_the_ice_keep_the_surface_ramp():
    """BedMachine's ice-free land (nunataks) has a surface too. A slope that runs linearly across
    cells of ice and bare rock must stay linear when read between cell centres, whatever the
    source's own heights there: blending the source's rock in where the ice fraction falls made
    square terraces one cell (500 m) across at 84.2S 166E."""
    rows, cols = 6, 8
    mask = np.full((rows, cols), ei.MASK_GROUNDED, np.uint8)
    mask[::2, ::2] = ei.MASK_FREE_LAND  # a chequer of nunataks in the ice
    mask[1::2, 1::2] = ei.MASK_FREE_LAND
    surface = np.tile(np.arange(cols, dtype=np.float32) * 100.0 + 2000.0, (rows, 1))  # 100 m a cell
    g = ei.IceGrid(crs="EPSG:3031", x0=0.0, y0=1_000_000.0, dx=D, dy=-D, mask=mask, surface=surface, bed=surface - 300.0)
    r, c = np.meshgrid(np.linspace(1.0, 4.0, 13), np.linspace(1.0, 6.0, 41), indexing="ij")
    lon, lat = _lonlat(g, r, c)
    s = ei.sample_grid(g, lon, lat)
    source = np.full(r.shape, 1200.0, dtype=np.float32)  # the source's rock, far below BedMachine's surface
    out, ice_land = ei.apply_ice(source, s)
    np.testing.assert_allclose(out, 2000.0 + 100.0 * c, atol=0.5)
    assert ice_land.all()


def test_reads_have_no_crease_at_cell_centres():
    """Heights and class fractions are drawn lit, so their slope must not jump at the cells: a
    bilinear read is a plane per cell, and each 500 m cell showed as a flat square facet."""
    rows, cols = 6, 10
    mask = np.full((rows, cols), ei.MASK_FREE_LAND, np.uint8)
    mask[:, 5:] = ei.MASK_GROUNDED
    c = np.arange(cols, dtype=np.float32)
    surface = np.tile(2000.0 + 100.0 * (c - 4.0) ** 2, (rows, 1)).astype(np.float32)  # a bowl
    g = ei.IceGrid(crs="EPSG:3031", x0=0.0, y0=1_000_000.0, dx=D, dy=-D, mask=mask, surface=surface, bed=surface - 300.0)
    step = 0.05
    cc = np.arange(2.0, 7.0 + step / 2, step)
    lon, lat = _lonlat(g, np.full(cc.shape, 2.5), cc)
    s = ei.sample_grid(g, lon, lat)
    # The bowl's slope changes by 200 m a cell per cell: by 0.5 m per sample, evenly
    d2 = np.diff(s.surface_m.astype(np.float64), 2)
    np.testing.assert_allclose(d2, 200.0 * step**2, atol=0.05)
    # The ice fraction rises from the rock to the ice as a curve, with no corner
    assert np.abs(np.diff(s.ice.astype(np.float64), 2)).max() < 0.25 * step


def test_ice_tiles_marks_every_tile_the_read_reaches():
    """A cell's read reaches READ_REACH cells: every point it gives cover lies in a marked tile."""
    from earth_grid import GRID

    g = _grid(x0=-150_000.0, y0=-1_350_000.0, d=100_000.0)  # cells of a few tiles each
    g.surface[:] = np.nan
    g.surface[2, 3] = 2500.0  # one cell with data
    marked = ei.ice_tiles([g], margin_px=0, block=1)
    r, c = np.meshgrid(np.linspace(-0.5, 5.5, 121), np.linspace(-0.5, 5.5, 121), indexing="ij")
    lon, lat = _lonlat(g, r, c)
    s = ei.sample_grid(g, lon, lat)
    u = (lon + 180.0) / 360.0
    v = 0.5 - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / (2 * np.pi)
    hit = s.cover > 0
    assert hit.any()
    assert marked[(v[hit] * GRID).astype(int), (u[hit] * GRID).astype(int)].all()


def test_relief_factor_values():
    f = lambda lat, c=1.0: float(ei.relief_factor(lat, c, 0.03))
    assert f(0.0) == 1.0
    assert f(61.0) == 1.0  # base exaggeration still above 1.5
    assert abs(f(70.0) - 1.40080) < 1e-3
    assert abs(f(-78.5) - 2.40309) < 1e-3  # Vinson
    assert f(84.0) == 3.0  # capped
    assert f(84.0, 0.0) == 1.0  # not covered: unchanged
    # Cover fades in over the coast: land with cover below 0.5 is beyond BedMachine (it calls it
    # sea or has no data), so the factor uses clip(2 cover - 1, 0, 1)
    assert f(84.0, 0.5) == 1.0
    assert f(84.0, 0.3) == 1.0
    assert abs(f(84.0, 0.75) - 2.0) < 1e-9
    assert f(-70.0) == f(70.0)


def test_relief_keeps_heights_under_the_ceiling():
    from tile_pack import HEIGHT_OFFSET, HEIGHT_STEP

    ceiling = HEIGHT_OFFSET + 65535 * HEIGHT_STEP
    assert 4528 * 0.03 * float(ei.relief_factor(84.3, 1.0, 0.03)) < ceiling  # Mt Kirkpatrick
    assert 4892 * 0.03 * float(ei.relief_factor(-78.5, 1.0, 0.03)) < ceiling  # Vinson


def test_foreign_land_coast_is_not_stretched():
    """Land BedMachine leaves out (Ellesmere beside Greenland's grid: no surface there) next to
    covered ocean reads a fractional cover below 0.5 near the coast. apply_ice keeps the source's
    heights there, so the factor must be exactly 1."""
    mask = np.zeros((6, 6), np.uint8)  # ocean, covered, in columns 0-2
    surface = np.zeros((6, 6), np.float32)
    surface[:, 3:] = np.nan  # columns 3-5: foreign land, no data
    bed = np.full((6, 6), -100.0, np.float32)
    bed[:, 3:] = np.nan
    lat0 = 80.0
    x0, y0 = transform("EPSG:4326", "EPSG:3413", [-75.0], [lat0])
    g = ei.IceGrid(crs="EPSG:3413", x0=x0[0], y0=y0[0], dx=D, dy=-D, mask=mask, surface=surface, bed=bed)
    lon, lat = _lonlat(g, np.array([2.0, 2.0]), np.array([3.0, 3.5]))  # on the foreign land's first two half-cells
    s = ei.sample_grid(g, lon, lat)
    assert np.all((s.cover > 0.0) & (s.cover < 0.5))  # fractional: the covered ocean is in reach
    assert ei.relief_factor(lat, 1.0, 0.03).min() > 2.0  # where it covered, it would stretch
    u = (lon + 180.0) / 360.0
    v = 0.5 - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / (2 * np.pi)
    for k in range(2):
        assert ei.relief_at(float(u[k]), float(v[k]), 0.03, grids=[g]) == 1.0
