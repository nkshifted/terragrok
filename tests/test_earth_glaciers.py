"""Glacier shares from small outlines made here (the real inventory is not needed)."""

import json
import sys
import zipfile
from pathlib import Path

import numpy as np
import pytest
import shapefile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_glaciers as eg  # noqa: E402

CELL = 1 / 1200


def _square(west, south, east, north):
    """A clockwise ring, as a shapefile's outer rings run."""
    return [(west, south), (west, north), (east, north), (east, south), (west, south)]


def _hole(west, south, east, north):
    return _square(west, south, east, north)[::-1]


def _write(folder, glaciers, region=11, product="G"):
    """One shapefile of `glaciers`, each a list of rings; returns the .shp."""
    folder.mkdir(parents=True, exist_ok=True)
    shp = folder / f"RGI2000-v7.0-{product}-{region:02d}_test.shp"
    with shapefile.Writer(str(shp), shapeType=shapefile.POLYGON) as w:
        w.field("id", "N")
        for i, rings in enumerate(glaciers):
            w.poly(rings)
            w.record(i)
    return shp


def _built(tmp_path, glaciers, regions=(11,)):
    _write(tmp_path / "src", glaciers)
    eg.build_shares(tmp_path / "src", tmp_path / "out", regions)
    return eg.Shares(tmp_path / "out")


def test_share_inside_outside_and_edge(tmp_path):
    s = _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3)]])
    mid = s.at(10.25, 46.25)
    assert mid.dtype == np.float32 and mid == 1.0
    assert (s.at([10.15, 10.35, 10.25, 10.25], [46.25, 46.25, 46.15, 46.35]) == 0.0).all()
    edge = s.at([10.2, 10.3, 10.25, 10.25], [46.25, 46.25, 46.2, 46.3])  # west, east, south, north
    assert ((edge >= 0.4) & (edge <= 0.6)).all(), edge


def test_edges_are_not_smeared(tmp_path):
    """A square 120 cells wide reads as 120 cells of ice across and up, not one drawn pixel (a
    quarter cell) more, and each of its edges is within half a pixel of its place."""
    s = _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3)]])
    centres = (np.arange(-10, 130) + 0.5) * CELL  # cell centres across the square and past both sides
    for row in (s.at(10.2 + centres, 46.25 + CELL / 2), s.at(10.25 + CELL / 2, 46.2 + centres)):
        assert row.sum() == pytest.approx(120.0, abs=0.05)
        assert (row[[9, 130]] <= 1 / 8 + 1 / 255).all() and (row[[10, 129]] >= 7 / 8 - 1 / 255).all()


def test_an_ice_divide_leaves_no_line(tmp_path):
    """Two glaciers that share a border cover it fully, also where it runs aslant through cells."""
    a = [(10.2, 46.2), (10.2, 46.3), (10.27, 46.3), (10.23, 46.2), (10.2, 46.2)]
    b = [(10.23, 46.2), (10.27, 46.3), (10.3, 46.3), (10.3, 46.2), (10.23, 46.2)]
    s = _built(tmp_path, [[a], [b]])
    t = np.linspace(0.1, 0.9, 500)
    assert (s.at(10.23 + 0.04 * t, 46.2 + 0.1 * t) == 1.0).all()


def test_hole_is_rock(tmp_path):
    s = _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3), _hole(10.23, 46.23, 10.27, 46.27)]])
    assert s.at(10.25, 46.25) == 0.0
    assert s.at(10.21, 46.25) == 1.0
    edge = s.at([10.23, 10.27], [46.25, 46.25])
    assert ((edge >= 0.4) & (edge <= 0.6)).all(), edge


def test_reads_alike_across_blocks(tmp_path):
    s = _built(tmp_path, [[_square(9.9, 45.9, 10.1, 46.1)]])
    assert len(list((tmp_path / "out").glob("*.npz"))) == 4
    along = np.linspace(-0.05, 0.05, 50)
    assert (s.at(np.full(50, 10.0), 46.0 + along) == 1.0).all()
    assert (s.at(10.0 + along, np.full(50, 46.0)) == 1.0).all()


def test_two_grids_agree(tmp_path):
    s = _built(tmp_path, [[_square(9.9, 45.9, 10.1, 46.1)]])
    lon, lat = np.meshgrid(np.linspace(9.85, 10.15, 40), np.linspace(45.85, 46.15, 30))
    for footprint in (None, 250.0):
        whole = s.at(lon, lat, footprint)
        assert whole.shape == (30, 40) and 0 < whole.mean() < 1
        assert np.array_equal(whole[7:19, 11:33], s.at(lon[7:19, 11:33], lat[7:19, 11:33], footprint))


def test_footprint_averages_over_its_width(tmp_path):
    s = _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3)]])
    # 60 m outside the west edge: a point sees rock, a 600 m footprint takes in a column of ice
    lon = 10.2 - 60.0 / (111_320.0 * np.cos(np.radians(46.25)))
    assert s.at(lon, 46.25) < 0.2
    assert s.at(lon, 46.25, footprint_m=600.0) == pytest.approx(1 / 3, abs=0.02)


def test_dateline(tmp_path):
    s = _built(tmp_path, [[[(179.9, 66.9), (179.9, 67.1), (-179.9, 67.1), (-179.9, 66.9), (179.9, 66.9)]]])
    assert s.at(180.0, 67.0) == 1.0
    assert s.at(-180.0, 67.0) == 1.0
    assert s.at(0.0, 67.0) == 0.0
    assert s.any_in((-180.5, 66, -179.5, 68))
    assert s.any_in((179.5, 66, 180.5, 68))
    assert not s.any_in((-10, 66, 10, 68))
    assert not s.any_in((179.5, 10, 180.5, 12))


def test_zipped_source(tmp_path):
    glaciers = [[_square(10.2, 46.2, 10.3, 46.3)]]
    plain = _built(tmp_path, glaciers)
    shp = _write(tmp_path / "loose", glaciers)
    (tmp_path / "zipped" / "deep").mkdir(parents=True)
    with zipfile.ZipFile(tmp_path / "zipped" / "deep" / f"{shp.stem}.zip", "w") as z:
        for suffix in (".shp", ".shx", ".dbf"):
            z.write(shp.with_suffix(suffix), shp.stem + suffix)
    assert eg.build_shares(tmp_path / "zipped", tmp_path / "out2", (11,)) == 1
    lon = np.linspace(10.15, 10.35, 101)
    assert np.array_equal(plain.at(lon, 46.25), eg.Shares(tmp_path / "out2").at(lon, 46.25))


def test_glaciers_win_over_complexes(tmp_path):
    _write(tmp_path / "src", [[_square(10.2, 46.2, 10.3, 46.3)]], product="G")
    _write(tmp_path / "src", [[_square(20.2, 46.2, 20.3, 46.3)]], product="C")
    eg.build_shares(tmp_path / "src", tmp_path / "out", (11,))
    assert list(eg.Shares(tmp_path / "out").at([10.25, 20.25], 46.25)) == [1.0, 0.0]


def test_missing_region_is_named(tmp_path):
    _write(tmp_path / "src", [[_square(10.2, 46.2, 10.3, 46.3)]], region=1)
    with pytest.raises(SystemExit) as e:
        eg.build_shares(tmp_path / "src", tmp_path / "out", (1, 2))
    assert "region 02" in str(e.value)
    assert not (tmp_path / "out" / "index.json").exists()


def test_rebuild_drops_old_blocks_and_records_sources(tmp_path):
    _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3)]])
    s = _built(tmp_path, [[_square(20.2, 46.2, 20.3, 46.3)]])
    assert len(list((tmp_path / "out").glob("*.npz"))) == 1
    assert list(s.at([10.25, 20.25], 46.25)) == [0.0, 1.0]
    index = json.loads((tmp_path / "out" / "index.json").read_text())
    name = "RGI2000-v7.0-G-11_test.shp"
    assert index == {"rules": eg.RULES, "regions": [11], "sources": {name: (tmp_path / "src" / name).stat().st_size}}


def test_parallel_build_matches(tmp_path):
    one = _built(tmp_path, [[_square(9.9, 45.9, 10.1, 46.1)]])
    assert eg.build_shares(tmp_path / "src", tmp_path / "out2", (11,), jobs=2) == 4
    lon = np.linspace(9.85, 10.15, 301)
    assert np.array_equal(one.at(lon, 46.0), eg.Shares(tmp_path / "out2").at(lon, 46.0))


def test_not_built_says_how(tmp_path, monkeypatch):
    monkeypatch.setattr(eg, "SHARES_DIR", tmp_path / "nothing")
    eg.load_shares.cache_clear()
    with pytest.raises(SystemExit) as e:
        eg.load_shares()
    assert str(tmp_path / "nothing") in str(e.value) and "earth_glaciers.py --build" in str(e.value)
    eg.load_shares.cache_clear()


def test_a_region_without_outlines_is_named(tmp_path):
    (tmp_path / "src").mkdir()
    with zipfile.ZipFile(tmp_path / "src" / "RGI2000-v7.0-G-11_x.zip", "w") as z:
        z.writestr("readme.txt", "no shapefile here")
    with pytest.raises(SystemExit) as e:
        eg.build_shares(tmp_path / "src", tmp_path / "out", (11,))
    assert "region 11" in str(e.value) and "RGI2000-v7.0-G-11_x.zip" in str(e.value)
    assert not (tmp_path / "out" / "index.json").exists()


def test_mac_companion_files_are_skipped(tmp_path):
    shp = _write(tmp_path / "src", [[_square(10.2, 46.2, 10.3, 46.3)]])
    for suffix in (".shp", ".zip"):
        shp.with_name("._" + shp.stem + suffix).write_bytes(b"\x00\x05\x16\x07 not a shapefile")
    with zipfile.ZipFile(tmp_path / "src" / "RGI2000-v7.0-G-12_y.zip", "w") as z:
        z.writestr("._RGI2000-v7.0-G-12_y.shp", b"junk")
        for part in (".shp", ".shx"):
            z.write(shp.with_suffix(part), "RGI2000-v7.0-G-12_y" + part)
    assert eg.build_shares(tmp_path / "src", tmp_path / "out", (11, 12)) == 1


def test_load_wants_every_region(tmp_path, monkeypatch):
    monkeypatch.setattr(eg, "SHARES_DIR", tmp_path / "out")
    for region in range(1, 20):
        _write(tmp_path / "src", [[_square(region, 46.2, region + 0.1, 46.3)]], region=region)
    eg.build_shares(tmp_path / "src", tmp_path / "out", [r for r in range(1, 20) if r not in (2, 19)])
    eg.load_shares.cache_clear()
    assert eg.Shares(tmp_path / "out").at(1.05, 46.25) == 1.0  # a part build still opens
    with pytest.raises(SystemExit) as e:
        eg.load_shares()
    assert "region 02, region 19" in str(e.value) and "earth_glaciers.py --build" in str(e.value)
    eg.build_shares(tmp_path / "src", tmp_path / "out")
    assert eg.load_shares().at(2.05, 46.25) == 1.0
    eg.load_shares.cache_clear()


@pytest.mark.parametrize("footprint", [None, 500.0])
def test_a_large_read_loads_each_block_once(tmp_path, monkeypatch, footprint):
    """More blocks than are kept, points in no order, read in several parts."""
    s = _built(tmp_path, [[_square(i + 0.4, 46.4, i + 0.6, 46.6)] for i in range(10, 16)])
    rng = np.random.default_rng(0)
    lon = rng.integers(10, 16, 3000) + rng.uniform(0.35, 0.65, 3000)
    lat = rng.uniform(46.35, 46.65, 3000)
    want = np.concatenate([s.at(lon[k : k + 1], lat[k : k + 1], footprint) for k in range(len(lon))])
    monkeypatch.setattr(eg, "KEEP_BLOCKS", 2)
    monkeypatch.setattr(eg, "SAMPLES_AT_ONCE", 2000, raising=False)
    monkeypatch.setattr(eg, "READ_CHUNK", 500, raising=False)
    loads = []
    load = np.load
    monkeypatch.setattr(eg.np, "load", lambda path: loads.append(path.name) or load(path))
    got = eg.Shares(tmp_path / "out").at(lon, lat, footprint)
    assert np.array_equal(got, want) and 0 < got.mean() < 1
    assert len(loads) == len(set(loads)) == 6


def test_each_point_may_have_a_footprint_of_its_own(tmp_path):
    s = _built(tmp_path, [[_square(10.2, 46.2, 10.3, 46.3)]])
    lon, wide = np.linspace(10.19, 10.21, 40), np.linspace(20.0, 2000.0, 40)
    want = [s.at(x, 46.25, float(w)) for x, w in zip(lon, wide)]
    np.testing.assert_array_equal(s.at(lon, 46.25, wide), want)
    np.testing.assert_array_equal(s.at(np.stack([lon, lon]), 46.25, wide[None]), [want, want])


@pytest.mark.parametrize("lat", [46.25, 80.25])
def test_any_in_reaches_as_far_as_a_footprint_read(tmp_path, lat):
    """Ice just east of a whole degree: a box ending west of it, whose footprint reads take it in."""
    s = _built(tmp_path, [[_square(11.0, lat - 0.05, 11.1, lat + 0.05)]])
    box = (10.9, lat - 0.05, 10.998, lat + 0.05)
    assert s.at(box[2], lat, footprint_m=600.0) > 0
    assert not s.any_in(box)
    assert s.any_in(box, footprint_m=600.0)
    assert not s.any_in((10.5, lat - 0.05, 10.9, lat + 0.05), footprint_m=600.0)
