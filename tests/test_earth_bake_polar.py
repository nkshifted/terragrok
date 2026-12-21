"""The polar maps' bake: the pole tile, the manifest's polar key, the candidates, and the heights
agreeing with the Mercator map where both cover the ground."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb
from earth_frame import MercatorFrame, PolarFrame
from earth_polar import POLAR_GRID, POLE_TILE
from tile_pack import unpack_heights, unpack_planes


def _heights(worlds: Path, wid: str, n: int) -> np.ndarray:
    return unpack_heights((worlds / f"{wid}.height.u16z").read_bytes(), n, eb.MAP_HEIGHT_OFFSET, eb.MAP_HEIGHT_STEP)


def _stub_climate(frame, n=512, margin=16):
    shape = (n + 2 * margin,) * 2
    return {"temp": np.full(shape, -18.0, np.float32), "precip": np.full(shape, 150.0, np.float32), "season": np.full(shape, 1100.0, np.float32)}


def test_pole_tile_without_land_is_flat_sea(tmp_path, monkeypatch):
    def all_sea(frame, n, margin):
        shape = (n + 2 * margin,) * 2
        return np.full(shape, -4200.0, np.float32), np.zeros(shape, dtype=bool)

    monkeypatch.setattr(eb, "read_ground", all_sea)
    monkeypatch.setattr(eb, "read_climate", _stub_climate)
    monkeypatch.setattr(PolarFrame, "ice", lambda self, n, margin, grids=None: None)
    n = 65
    meta = eb.bake_tile(PolarFrame("n", POLE_TILE, POLE_TILE), n=n, worlds_dir=tmp_path)
    wid = "earth_n_x17_y17"
    assert meta["id"] == wid and not meta.get("ocean")
    h = _heights(tmp_path, wid, n)
    assert h.shape == (n, n) and np.all(h == -55.0)
    assert json.loads((tmp_path / f"{wid}.rivers.json").read_text()) == []
    assert json.loads((tmp_path / f"{wid}.lakes.json").read_text()) == []
    masks = unpack_planes((tmp_path / f"{wid}.masks.u8z").read_bytes(), n)
    assert not masks[..., 0].any() and not masks[..., 1].any()
    assert (tmp_path / f"{wid}.climate.u8z").exists()
    e = json.loads((tmp_path / f"{wid}.json").read_text())["earth"]
    assert e["polar"] == "n" and e["grid"] == POLAR_GRID and (e["pi"], e["pj"]) == (17, 17)
    assert "gi" not in e and "gj" not in e
    assert e["bake"] == eb.BAKE_VERSION and e["latDeg"] == 90.0
    for k in ("projMPerUnit", "lonDeg", "vScale", "relief", "realMetresPerPx"):
        assert k in e


def test_a_sea_tile_off_the_pole_is_still_left_out(tmp_path, monkeypatch):
    def all_sea(frame, n, margin):
        shape = (n + 2 * margin,) * 2
        return np.full(shape, -4200.0, np.float32), np.zeros(shape, dtype=bool)

    monkeypatch.setattr(eb, "read_ground", all_sea)
    monkeypatch.setattr(PolarFrame, "ice", lambda self, n, margin, grids=None: None)
    meta = eb.bake_tile(PolarFrame("n", 16, 17), n=65, worlds_dir=tmp_path)
    assert meta.get("ocean") and not list(tmp_path.iterdir())


def test_polar_manifest_merges_into_the_existing_one(tmp_path):
    (tmp_path / eb.MANIFEST_NAME).write_text(json.dumps({"grid": 80, "tiles": [[1, 2]], "other": 7}))
    for wid, e in (
        ("earth_n_x17_y17", {"polar": "n", "pi": 17, "pj": 17}),
        ("earth_n_x03_y20", {"polar": "n", "pi": 3, "pj": 20}),
        ("earth_s_x10_y11", {"polar": "s", "pi": 10, "pj": 11}),
    ):
        (tmp_path / f"{wid}.json").write_text(json.dumps({"id": wid, "earth": e}))
        (tmp_path / f"{wid}.rivers.json").write_text("[]")
    m = eb.write_polar_manifest("n", tmp_path)
    got = json.loads((tmp_path / eb.MANIFEST_NAME).read_text())
    assert got == m
    assert got["tiles"] == [[1, 2]] and got["other"] == 7
    assert got["polar"] == {"n": {"grid": POLAR_GRID, "tiles": [[3, 20], [17, 17]]}}
    eb.write_polar_manifest("s", tmp_path)
    got = json.loads((tmp_path / eb.MANIFEST_NAME).read_text())
    assert got["polar"]["s"] == {"grid": POLAR_GRID, "tiles": [[10, 11]]} and got["polar"]["n"]["tiles"] == [[3, 20], [17, 17]]
    # A Mercator manifest rewrite keeps the polar key
    eb.write_manifest(tmp_path)
    assert json.loads((tmp_path / eb.MANIFEST_NAME).read_text())["polar"]["s"]["tiles"] == [[10, 11]]


def test_polar_manifest_is_made_when_missing(tmp_path):
    (tmp_path / "earth_s_x17_y17.json").write_text(json.dumps({"id": "earth_s_x17_y17", "earth": {"polar": "s", "pi": 17, "pj": 17}}))
    eb.write_polar_manifest("s", tmp_path)
    got = json.loads((tmp_path / eb.MANIFEST_NAME).read_text())
    assert got["polar"] == {"s": {"grid": POLAR_GRID, "tiles": [[17, 17]]}}
    assert got["tiles"] == [] and got["grid"] == eb.GRID


def test_polar_candidates_follow_the_ground_squares():
    """A one degree square of ground marks the polar tiles its ground reaches (with the bake margin)."""
    from earth_polar import tile_at

    # 82..83 N, 60..59 W: north of Ellesmere
    got = eb.polar_candidate_tiles("n", ["Copernicus_DSM_COG_30_N82_00_W060_00_DEM"], ice=False)
    assert got.shape == (POLAR_GRID, POLAR_GRID)
    for lon, lat in ((-59.5, 82.5), (-60.0, 82.0), (-59.0, 83.0)):
        i, j = tile_at("n", lon, lat)
        assert got[j, i]
    assert 1 <= got.sum() <= 12
    assert not eb.polar_candidate_tiles("s", ["Copernicus_DSM_COG_30_N82_00_W060_00_DEM"], ice=False).any()
    assert not eb.polar_candidate_tiles("n", ["Copernicus_DSM_COG_30_N44_00_E015_00_DEM"], ice=False).any()
    south = eb.polar_candidate_tiles("s", ["Copernicus_DSM_COG_30_S90_00_E010_00_DEM"], ice=False)
    assert south[POLE_TILE, POLE_TILE]


def _have_local_data() -> bool:
    import earth_source

    try:
        if earth_source.prepared_sets_complete(earth_source.ground("90"), earth_source.depth()):
            return False
    except Exception:
        return False
    chelsa = [eb.CACHE_DIR / "chelsa" / eb.CHELSA_URL.format(name=k).rsplit("/", 1)[1] for k in ("bio1", "bio4", "bio12")]
    return all(p.exists() for p in chelsa)


@pytest.mark.skipif(not _have_local_data(), reason="needs the prepared ground sets and the local CHELSA files")
def test_heights_agree_at_the_switch(tmp_path, monkeypatch):
    from earth_grid import tile_at as merc_tile_at
    from earth_polar import tile_at as polar_tile_at
    from scipy.ndimage import map_coordinates

    monkeypatch.setattr(eb, "CLIMATE_CACHE_DIR", tmp_path / "climate")  # the prepared data stays as it is
    n = 129
    lon0, lat0 = 40.0, -83.0
    merc = MercatorFrame(*merc_tile_at(lon0, lat0))
    polar = PolarFrame("s", *polar_tile_at("s", lon0, lat0))
    hm = _heights(tmp_path, eb.bake_tile(merc, n=n, worlds_dir=tmp_path)["id"], n)
    hp = _heights(tmp_path, eb.bake_tile(polar, n=n, worlds_dir=tmp_path)["id"], n)

    rng = np.random.default_rng(0)
    cand = np.stack([lon0 + rng.uniform(-2.0, 2.0, 4000), lat0 + rng.uniform(-0.25, 0.25, 4000)], axis=1)
    pm, pp = merc.to_px(cand, n, 0), polar.to_px(cand, n, 0)
    inside = np.all((pm >= 1) & (pm <= n - 2) & (pp >= 1) & (pp <= n - 2), axis=1)
    assert inside.sum() >= 50, "the two tiles share too little ground near the point"
    pick = np.nonzero(inside)[0][:50]
    a = map_coordinates(hm, [pm[pick, 1], pm[pick, 0]], order=1)
    b = map_coordinates(hp, [pp[pick, 1], pp[pick, 0]], order=1)
    d = np.abs(a - b)
    print(f"heights at the switch: median |diff| {np.median(d):.3f}, 95th {np.percentile(d, 95):.3f}, max {d.max():.3f} world units")
    assert np.median(d) <= 0.5
    assert np.percentile(d, 95) <= 2.0
