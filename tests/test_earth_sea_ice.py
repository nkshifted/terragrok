"""The sea ice file: the average cover of the sea on a polar grid (experiments/earth_sea_ice.py)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_polar  # noqa: E402
import earth_sea_ice as si  # noqa: E402
from paths import OUT_DIR  # noqa: E402
from tile_pack import unpack_planes  # noqa: E402

ICE_FILE = OUT_DIR / "sea_ice" / "earth_sea_ice.u8z"
# Each hemisphere's record grid: (x of the west edge, y of the north edge, rows, cols), 25 km cells
RECORD = {"n": (3411, -3850000, 5850000, 448, 304), "s": (3412, -3950000, 4350000, 332, 316)}


def record_grid(pole: str):
    epsg, west, north, rows, cols = RECORD[pole]
    return epsg, west + 25000 * (np.arange(cols) + 0.5), north - 25000 * (np.arange(rows) + 0.5)


def write_month(path: Path, values: list, mask: list) -> Path:
    h5py = pytest.importorskip("h5py")
    with h5py.File(path, "w") as h:
        h["cdr_seaice_conc_monthly"] = np.array([values], dtype=np.uint8)
        h["cdr_supplementary/surface_type_mask"] = np.array([mask], dtype=np.uint8)
    return path


def test_mean_skips_no_data(tmp_path):
    mask = [[50, 100, 250, 200, 75]]
    a = write_month(tmp_path / "a.nc", [[50, 255, 255, 255, 255]], mask)
    b = write_month(tmp_path / "b.nc", [[255, 80, 255, 255, 255]], mask)
    cover, sea = si.mean_cover([a, b])
    assert np.allclose(cover[0], [0.5, 0.8, 0.0, 0.0, 0.0])
    assert sea.dtype == bool  # ~sea finds the land
    assert sea[0].tolist() == [True, True, False, False, False]


def test_small_patches_go_and_the_pack_stays():
    cover = np.zeros((30, 30))
    sea = np.ones((30, 30), dtype=bool)
    cover[2, 2:5] = 0.6
    cover[10:20, 10:20] = 0.9
    out = si.drop_strays(cover, sea, least_cells=10)
    assert not out[2, 2:5].any()
    assert np.array_equal(out[10:20, 10:20], cover[10:20, 10:20])


def test_thin_cover_stays_only_beside_ice_that_stays():
    cover = np.zeros((30, 30))
    sea = np.ones((30, 30), dtype=bool)
    cover[2, 2:5] = 0.6
    cover[2, 5] = 0.1  # the rim of a patch that goes
    cover[10:20, 10:20] = 0.9
    cover[15, 20:22] = 0.1  # the pack's own rim
    out = si.drop_strays(cover, sea, least_cells=10)
    assert out[2, 5] == 0
    assert out[15, 20:22].tolist() == [0.1, 0.1]


def test_land_takes_the_nearest_seas_cover():
    cover = np.array([[0.9, 0.0, 0.0, 0.0, 0.0, 0.2]])
    sea = np.array([[True, False, False, False, False, True]])
    assert si.carry_under_land(cover, sea)[0].tolist() == [0.9, 0.9, 0.9, 0.2, 0.2, 0.2]


@pytest.mark.parametrize("pole", ["n", "s"])
def test_the_pole_is_the_middle_cell(pole):
    epsg, x, y = record_grid(pole)
    cover = (np.hypot(*np.meshgrid(x, y)) < 200_000).astype(float)
    out = si.to_polar_grid(cover, x, y, epsg, pole)
    assert out.shape == (si.GRID_N, si.GRID_N)
    assert out[224, 224] == pytest.approx(1.0)
    assert out[224, 300] == 0.0


@pytest.mark.parametrize(("pole", "lon", "lat"), [("n", -150.0, 80.0), ("s", -50.0, -75.0)])
def test_longitude_is_kept(pole, lon, lat):
    transform = pytest.importorskip("rasterio.warp").transform
    epsg, x, y = record_grid(pole)
    (px,), (py,) = transform("EPSG:4326", f"EPSG:{epsg}", [lon], [lat])
    xx, yy = np.meshgrid(x, y)
    out = si.to_polar_grid((np.hypot(xx - px, yy - py) < 100_000).astype(float), x, y, epsg, pole)
    wx, wz = earth_polar.lonlat_to_xz(pole, lon, lat)
    r, c = np.nonzero(out > 0.5)
    assert c.mean() == pytest.approx(wx / si.CELL_UNITS + 224, abs=1.0)
    assert r.mean() == pytest.approx(wz / si.CELL_UNITS + 224, abs=1.0)


@pytest.mark.parametrize(("pole", "plane", "lon", "lat"), [("n", 0, 30.0, 80.0), ("s", 1, 60.0, -72.0)])
def test_cover_at_reads_the_place_and_no_other(pole, plane, lon, lat):
    grids = np.zeros((si.GRID_N, si.GRID_N, 2), dtype=np.uint8)
    x, z = earth_polar.lonlat_to_xz(pole, lon, lat)
    r, c = round(z / si.CELL_UNITS) + 224, round(x / si.CELL_UNITS) + 224
    grids[r - 3 : r + 4, c - 3 : c + 4, plane] = 255
    assert abs(r - c) > 7  # or the block would cover its own mirror image
    assert float(si.cover_at(grids, lon, lat)) == pytest.approx(1.0)
    assert float(si.cover_at(grids, lon, -lat)) == 0.0
    assert float(si.cover_at(grids, -lon, lat)) == 0.0
    assert float(si.cover_at(grids, lon, lat / 3)) == 0.0  # off the grid


def test_the_months_it_lacks_are_named(tmp_path):
    (tmp_path / "sic_psn25_201709_F17_v06r00.nc").touch()
    with pytest.raises(SystemExit) as e:
        si.month_files(tmp_path, "n")
    assert "201809" in str(e.value) and "202609" in str(e.value) and "201709" not in str(e.value)


@pytest.mark.skipif(not ICE_FILE.exists(), reason="the ice file is not made")
def test_known_places():
    grids = unpack_planes(ICE_FILE.read_bytes(), si.GRID_N, 2)

    def cover(lon, lat):
        return float(si.cover_at(grids, lon, lat))

    assert cover(0, 90) > 0.95
    for lon in range(-180, 180, 45):
        assert cover(lon, 86) > 0.9, lon
    for lon, lat in ((-65, 72), (40, 75), (73, 72), (82, 72), (0, -60)):
        assert cover(lon, lat) == 0, (lon, lat)
    assert cover(-50, -72) > 0.6
    assert cover(-3, -70) > 0.15  # Dronning Maud Land's coast
    assert ICE_FILE.stat().st_size < 100_000


def flat_cover(value: float) -> np.ndarray:
    """A file's two planes with one cover everywhere."""
    return np.full((si.GRID_N, si.GRID_N, 2), round(value * 255), dtype=np.uint8)


SEA_BLUE = (34, 84, 138)


def test_land_is_not_painted():
    rgb = np.full((4, 6, 3), SEA_BLUE, dtype=np.uint8)
    lon, lat = np.linspace(-3.0, 3.0, 6)[None, :], np.full((4, 1), 86.0)
    sea = np.zeros((4, 6), dtype=bool)
    sea[:, 3:] = True
    out = si.paint_overview(rgb, lon, lat, flat_cover(1.0), sea)
    assert out.dtype == np.uint8 and np.array_equal(out[~sea], rgb[~sea])
    assert (out[sea] == si.ICE_RGB).all()


def test_the_edge_at_015_is_where_the_pages_is():
    page = (Path(__file__).resolve().parents[1] / "viewer" / "src" / "seaIce.js").read_text()
    assert f"LEAST_COVER = {si.ICE_FROM};" in page
    rgb = np.full((1, 1, 3), SEA_BLUE, dtype=np.uint8)
    painted = lambda cover: si.paint_overview(rgb, np.array([[0.0]]), np.array([[80.0]]), flat_cover(cover), np.array([[True]]))[0, 0].astype(int)
    assert np.array_equal(painted(0.145), SEA_BLUE)
    # soft: a little over the edge is a little ice, and more cover is more
    reds = [painted(c)[0] for c in (0.165, 0.25, 0.5, 0.9)]
    assert 0 < reds[0] - SEA_BLUE[0] < 10 and reds == sorted(reds)
    assert reds[-1] - SEA_BLUE[0] > 0.85 * (si.ICE_RGB[0] - SEA_BLUE[0])


def write_overviews(folder: Path) -> Path:
    from PIL import Image

    folder.mkdir()
    for name in si.OVERVIEWS:
        Image.new("RGB", (16, 16), SEA_BLUE).save(folder / name, quality=86)
    return folder


def all_sea(lon, lat, footprint):
    return np.ones(lon.shape, dtype=bool)


def test_overviews_are_painted_and_marked(tmp_path):
    from PIL import Image

    worlds = write_overviews(tmp_path / "in")
    si.paint_overviews(worlds, worlds, tmp_path / "out", flat_cover(1.0), sea_at=all_sea)
    for name in si.OVERVIEWS:
        with Image.open(tmp_path / "out" / name) as im:
            assert im.size == (16, 16) and im.info["comment"] == si.PAINTED
    # the middle of the north cap is the pole
    with Image.open(tmp_path / "out" / "earth_overview_n.jpg") as im:
        assert np.abs(np.subtract(im.getpixel((8, 8)), si.ICE_RGB)).max() <= 3


def test_a_painted_picture_is_refused(tmp_path):
    worlds = write_overviews(tmp_path / "in")
    si.paint_overviews(worlds, worlds, tmp_path / "once", flat_cover(1.0), sea_at=all_sea)
    with pytest.raises(SystemExit, match="already painted"):
        si.paint_overviews(worlds, tmp_path / "once", tmp_path / "twice", flat_cover(1.0), sea_at=all_sea)
    assert not (tmp_path / "twice").exists()
    with pytest.raises(SystemExit, match="original"):
        si.paint_overviews(worlds, worlds, worlds, flat_cover(1.0), sea_at=all_sea)


def test_a_lacking_picture_is_named(tmp_path):
    worlds = write_overviews(tmp_path / "in")
    (worlds / "earth_overview_s.jpg").unlink()
    with pytest.raises(SystemExit, match="earth_overview_s.jpg"):
        si.paint_overviews(worlds, worlds, tmp_path / "out", flat_cover(1.0), sea_at=all_sea)
