"""The bake's polar relief: land heights stretched by a per-pixel factor, and which tiles bake 9 re-bakes."""

from __future__ import annotations

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pytest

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


def _cliffs(n=200):
    """Rolling land with a few sheer stacks at one side, and a low shore beside deep water at the other."""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float64)
    h = 40.0 + 10.0 * np.sin(xx / 9.0) * np.cos(yy / 7.0)
    h = np.minimum(h, 0.2 + 3.0 * np.maximum(149.0 - xx, 0.0))  # down to the shore at a gentle slope
    h[20:24, 20:24] += 60.0
    h[:, 150:] = -30.0
    return h.astype(np.float32)


def _relax(h):
    from stage2_server import _relax_angle_of_repose

    return _relax_angle_of_repose(h, cell_size_m=eb.WORLD_SPAN_M / eb.TILE_PX, max_slope_deg=eb.MAX_SLOPE_DEG, iterations=6)


def test_slope_relaxation_does_not_depend_on_the_window():
    h = _cliffs()
    whole, part = _relax(h), _relax(h[:, 60:])  # the part does not see the stacks
    assert (whole[:, :60] != h[:, :60]).any()
    np.testing.assert_array_equal(whole[:, 80:], part[:, 20:])


def test_slope_relaxation_leaves_a_low_shore_beside_deep_water():
    h = _cliffs()
    np.testing.assert_array_equal(_relax(h)[:, 149], h[:, 149])


def test_no_river_is_cut_into_lasting_ice():
    from earth_hydro import carve_block
    from river_carve import carve_channels

    ground = np.full((60, 200), 1.0, dtype=np.float32)
    ice = np.full(ground.shape, np.nan, dtype=np.float32)
    ice[:, 50:] = 0.3
    ice[:, 100:] = 1.0
    course = (np.array([[30.0, 0.0], [30.0, 199.0]]), np.array([0.5, 0.5]), np.array([20.0, 20.0]))
    none = np.zeros(ground.shape, dtype=bool)
    carved, wet = carve_channels(ground, [course], 2.34, blocked=carve_block(none, ice))
    assert carved[30, :100].max() < 0.5 and wet[30, :100].min() > 0.5
    np.testing.assert_array_equal(carved[:, 100:], ground[:, 100:])
    assert not wet[:, 100:].any()
    assert carve_block(none, None) is None
    lake = none.copy()
    lake[10, 10] = True
    assert carve_block(lake, None).sum() == 5  # the lake and a pixel around it


def test_upgrade_bakes_the_changed_tiles_and_marks_the_rest(monkeypatch, tmp_path):
    def put(name, bake, **ids):
        (tmp_path / f"{name}.json").write_text(json.dumps({"id": name, "earth": {"bake": bake, **ids}}))

    put("earth_x01_y02", 17, gi=1, gj=2)
    put("earth_x03_y02", 17, gi=3, gj=2)
    put("earth_n_x05_y06", 17, polar="n", pi=5, pj=6)
    put("earth_x04_y02", 16, gi=4, gj=2)  # older: left for --all
    put("earth_x05_y02", eb.BAKE_VERSION, gi=5, gj=2)
    (tmp_path / "earth_x01_y02.rivers.json").write_text("[]")
    monkeypatch.setattr(eb.earth_source, "ground", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "depth", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "prepared_sets_complete", lambda *_: [])
    monkeypatch.setattr("concurrent.futures.ProcessPoolExecutor", ThreadPoolExecutor)  # the patches reach the workers
    monkeypatch.setattr(eb, "load_shares", lambda: None)
    monkeypatch.setattr(eb, "load_map_rivers", lambda: None)
    monkeypatch.setattr(eb, "changed_since_17", lambda frame: frame.id == "earth_x01_y02")
    monkeypatch.setattr(eb, "sea_hides_a_river", lambda frame, worlds: worlds == tmp_path and frame.id.startswith("earth_n"))
    baked = []
    monkeypatch.setattr(eb, "bake_tile", lambda frame, worlds_dir: baked.append((frame.id, worlds_dir)))
    eb.upgrade_touched(0.0, tmp_path)
    ids = sorted(b[0] for b in baked)
    assert len(ids) == 2 and "earth_x01_y02" in ids and ids != sorted(["earth_x01_y02", "earth_x03_y02"])
    assert {b[1] for b in baked} == {tmp_path}
    bake = {p.stem: json.loads(p.read_text())["earth"]["bake"] for p in tmp_path.glob("earth_*.json") if p.name.count(".") == 1}
    assert bake["earth_x03_y02"] == eb.BAKE_VERSION == 18 and bake["earth_x04_y02"] == 16
    assert bake["earth_x01_y02"] == 17  # the stand-in bake writes nothing


def test_a_river_the_sea_hides_is_found_in_the_baked_tiles_files(monkeypatch, tmp_path):
    from earth_frame import MercatorFrame
    from earth_hydro import SEA_MOUTH_PX
    from tile_pack import pack_planes

    n, margin, frame = 256, 112, MercatorFrame(40, 40)
    lon2, _ = frame.lonlat(n, margin)
    shore = (lon2[0, margin + 100] + lon2[0, margin + 101]) / 2.0  # land up to pixel 100
    monkeypatch.setattr(eb.earth_source, "ground", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "depth", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "sample", lambda lon, lat, *_: (np.zeros(len(lon), np.float32), lon < shore))
    monkeypatch.setattr(eb, "ice_at_lonlat", lambda *_: None)

    def found(first: int, last: int, marks=()) -> bool:
        x = (np.arange(first, last + 1) / (n - 1) - 0.5) * eb.WORLD_SPAN_M
        runs = [{"points": [[round(v, 2), 0.0, 0.0, 5.0, 0.0] for v in x]}] if len(x) else []
        (tmp_path / f"{frame.id}.rivers.json").write_text(json.dumps(runs))
        masks = np.zeros((n, n, 4), np.uint8)
        for row, col in marks:
            masks[row, col, 0] = 1
        (tmp_path / f"{frame.id}.masks.u8z").write_bytes(pack_planes(masks))
        return eb.sea_hides_a_river(frame, tmp_path, n, margin)

    assert not found(0, -1)
    assert not found(20, 100 + SEA_MOUTH_PX) and found(20, 102 + SEA_MOUTH_PX)
    assert found(120, 125), "a run that starts in the sea"
    assert not found(0, -1, [(1, 50), (128, 200)]), "marks on land, and in the sea well inside the tile"
    assert found(0, -1, [(1, 200)]), "the mark of a river in the sea just outside the tile"


def test_an_interrupted_mark_leaves_the_tiles_json_whole(monkeypatch, tmp_path):
    path = tmp_path / "earth_x03_y02.json"
    path.write_text(json.dumps({"id": path.stem, "earth": {"bake": 17, "gi": 3, "gj": 2}}))
    before, write = path.read_text(), Path.write_text
    monkeypatch.setattr(eb, "changed_since_17", lambda frame: False)
    monkeypatch.setattr(eb, "sea_hides_a_river", lambda frame, worlds: False)

    def interrupted(self, text, *args, **kwargs):
        write(self, text[: len(text) // 2])
        raise KeyboardInterrupt

    with monkeypatch.context() as m:
        m.setattr(Path, "write_text", interrupted)
        with pytest.raises(KeyboardInterrupt):
            eb._upgrade_tile(path, tmp_path, 0.0)
    assert path.read_text() == before
    assert eb._upgrade_tile(path, tmp_path, 0.0) == "marked"
    assert json.loads(path.read_text())["earth"]["bake"] == eb.BAKE_VERSION


def test_upgrade_stops_before_any_tile_without_the_glacier_outlines(monkeypatch, tmp_path):
    (tmp_path / "earth_x01_y02.json").write_text(json.dumps({"earth": {"bake": 17, "gi": 1, "gj": 2}}))
    monkeypatch.setattr(eb.earth_source, "ground", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "depth", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "prepared_sets_complete", lambda *_: [])
    monkeypatch.setattr("concurrent.futures.ProcessPoolExecutor", lambda *_: pytest.fail("no tile may be looked at"))

    def missing():
        raise SystemExit("Glacier shares are not built")

    monkeypatch.setattr(eb, "load_shares", missing)
    monkeypatch.setattr(eb, "load_map_rivers", missing)
    with pytest.raises(SystemExit, match="not built"):
        eb.upgrade_touched(0.0, tmp_path)
    assert json.loads((tmp_path / "earth_x01_y02.json").read_text())["earth"]["bake"] == 17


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
