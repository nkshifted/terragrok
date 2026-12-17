import json
import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_source
import ground_pieces as gp


def test_chunk_round_trip_keeps_extremes_and_sea():
    h = np.array([[8848.75, -430.25, 0.0], [11191.75, -5191.75, 12.5]], dtype=np.float32)
    sea = np.array([[False, False, True], [False, False, False]])
    back_h, back_sea = gp.unpack_ground_chunk(gp.pack_ground_chunk(h, sea), 2, 3)
    assert np.array_equal(back_sea, sea)
    assert np.array_equal(back_h[~sea], h[~sea]) and back_h[0, 2] == 0.0


def test_all_sea_chunk_is_not_written_and_land_at_zero_is():
    z = np.zeros((2, 2), dtype=np.float32)
    assert gp.pack_ground_chunk(z, np.ones((2, 2), dtype=bool)) is None
    assert gp.pack_ground_chunk(z, np.zeros((2, 2), dtype=bool)) is not None


def test_refuses_a_height_off_the_grid_or_out_of_range():
    no = np.zeros((1, 1), dtype=bool)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[0.1]], dtype=np.float32), no)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[11192.0]], dtype=np.float32), no)


def _source(which, la, lo):
    """An 8 x 8 tile at 10N 20E: ocean in column 0, a low river in row 3 reaching it, land elsewhere."""
    if (la, lo) != (10, 20):
        return None
    h = np.full((8, 8), 100.0, dtype=np.float32)
    mask = np.zeros((8, 8), dtype=np.uint8)
    h[:, 0], mask[:, 0] = 0.0, 1
    h[3, 1:5], mask[3, 1:5] = 0.25, 3
    return h, mask, Affine(1 / 8, 0.0, 20.0, 0.0, -1 / 8, 11.0)


def test_cut_writes_chunks_an_entry_and_the_index(tmp_path):
    known = {(10, 20)}
    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 19, 20), source=_source, known=known, chunk=4)
    name = "Copernicus_DSM_COG_30_N10_00_E020_00_DEM"
    assert set(sub["tiles"]) == {name}
    assert sub["asked"] == [[10, 10, 19, 20]]
    entry = sub["tiles"][name]
    assert entry["shape"] == [8, 8] and entry["chunks"] == [0, 1, 2, 3]
    blob = (tmp_path / "ground90" / name / "0_0.binz").read_bytes()
    h, sea = gp.unpack_ground_chunk(blob, 4, 4)
    assert sea[:, 0].all() and sea[3, 1:4].all() and not sea[0, 1]
    assert h[0, 1] == 100.0
    assert json.loads((tmp_path / "ground90" / "index.json").read_text()) == sub
    assert not (tmp_path / "index.json").exists()


def test_cut_resumes_without_reading_again(tmp_path):
    gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=_source, known={(10, 20)}, chunk=4)

    def boom(*a):
        raise AssertionError("read again")

    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=boom, known={(10, 20)}, chunk=4)
    assert len(sub["tiles"]) == 1


def test_sea_follows_a_bay_across_the_dateline():
    """A low river at the east edge of tile 179 E reaches ocean in the tile at -180 (the wrap), and no other low water does."""

    def src(which, la, lo):
        h = np.full((4, 4), 50.0, dtype=np.float32)
        mask = np.zeros((4, 4), dtype=np.uint8)
        if lo == 179:
            h[1, 2:], mask[1, 2:] = 0.0, 3
            h[3, :2], mask[3, :2] = 0.0, 3  # low water the ocean cannot reach
        if lo == -180:
            h[1, 0], mask[1, 0] = 0.0, 1
        return h, mask, Affine(0.25, 0.0, float(lo), 0.0, -0.25, la + 1.0)

    sea = gp.tile_sea("90", 10, 179, source=src)
    assert sea[1, 2:].all() and not sea[3].any() and sea.sum() == 2


def test_interrupted_forced_recut_leaves_no_entry(tmp_path):
    gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=_source, known={(10, 20)}, chunk=4)

    def fails(*a):
        raise RuntimeError("interrupted")

    with pytest.raises(RuntimeError):
        gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), force=True, source=fails, known={(10, 20)}, chunk=4)
    assert not list((tmp_path / "ground90" / ".entries").glob("*.json"))


# The 30 m gap: where GLO-30 has no tile and GLO-90 has, the 30 m set holds the 90 m tile.

ROW_30 = "Copernicus_DSM_COG_10_N10_00_E020_00_DEM"
ROW_90 = "Copernicus_DSM_COG_30_N10_00_E020_00_DEM"


def _write_mask(dest, mask):
    import rasterio

    dest.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(dest, "w", driver="GTiff", height=mask.shape[0], width=mask.shape[1], count=1, dtype="uint8") as dst:
        dst.write(mask, 1)


class _Fakes:
    """The two readers, the bucket fetches and the cache folders, with no network. `have30` / `have90` are the
    floors each bucket has; `requests` lists what was asked for."""

    def __init__(self, monkeypatch, tmp_path, have30, have90):
        self.requests, self.have30, self.have90 = [], set(have30), set(have90)
        monkeypatch.setattr(gp.edl, "copernicus_tile", lambda la, lo: self._tile("30", 8, la, lo))
        monkeypatch.setattr(gp.ec, "copernicus90_tile", lambda la, lo: self._tile("90", 4, la, lo))
        monkeypatch.setattr(gp.edl, "_fetch", self._fetch)
        monkeypatch.setattr(gp, "_cache_dir", lambda which: tmp_path / ("cache" + which))

    def _tile(self, which, n, la, lo):
        self.requests.append(("dem", which, la, lo))
        if (la, lo) not in (self.have30 if which == "30" else self.have90):
            return None
        h = np.full((n, n), 100.0 + (0 if which == "30" else 1.0), dtype=np.float32)
        h[:, 0] = 0.0
        return h, Affine(1 / n, 0.0, float(lo), 0.0, -1 / n, la + 1.0)

    def _fetch(self, url, dest, tries=4):
        self.requests.append(("fetch", url))
        if url.endswith("tileList.txt"):
            floors = self.have30 if "-30m." in url else self.have90
            name = (lambda la, lo: ROW_30 if "-30m." in url else ROW_90)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text("\n".join(name(la, lo).replace("N10", f"N{la:02d}").replace("E020", f"E{lo:03d}") for la, lo in floors) + "\n")
            return True
        n = 8 if "-30m." in url else 4
        mask = np.zeros((n, n), dtype=np.uint8)
        mask[:, 0] = 1
        _write_mask(dest, mask)
        return True


def test_known_tiles_30_is_the_union_and_90_is_unchanged(monkeypatch, tmp_path):
    _Fakes(monkeypatch, tmp_path, have30={(10, 20)}, have90={(10, 20), (11, 21)})
    assert gp.known_tiles("30") == {(10, 20), (11, 21)}
    assert gp.known_tiles("90") == {(10, 20), (11, 21)}
    _Fakes(monkeypatch, tmp_path, have30={(10, 20), (12, 22)}, have90={(10, 20)})
    assert gp.known_tiles("90") == {(10, 20)}


def test_30_tile_missing_from_glo30_is_the_90_tile_with_its_mask(monkeypatch, tmp_path):
    fakes = _Fakes(monkeypatch, tmp_path, have30=set(), have90={(10, 20)})
    heights, mask, tr = gp.source_tile("30", 10, 20)
    assert heights.shape == (4, 4) and mask.shape == (4, 4) and heights[0, 1] == 101.0 and (mask[:, 0] == 1).all()
    assert tr == Affine(0.25, 0.0, 20.0, 0.0, -0.25, 11.0)
    wbm = [r[1] for r in fakes.requests if r[0] == "fetch"]
    assert wbm and all("copernicus-dem-90m" in u for u in wbm)
    assert gp.source_tile("30", 40, 40) is None


def test_30_tile_in_both_buckets_reads_only_the_30_tile(monkeypatch, tmp_path):
    fakes = _Fakes(monkeypatch, tmp_path, have30={(10, 20)}, have90={(10, 20)})
    heights, mask, _ = gp.source_tile("30", 10, 20)
    assert heights.shape == (8, 8) and mask.shape == (8, 8) and heights[0, 1] == 100.0
    assert not [r for r in fakes.requests if r[0] == "dem" and r[1] == "90"]
    assert not [r for r in fakes.requests if r[0] == "fetch" and "copernicus-dem-90m" in r[1]]


def test_cut_30_holds_the_90_tile_under_the_30_name(monkeypatch, tmp_path):
    _Fakes(monkeypatch, tmp_path, have30=set(), have90={(10, 20)})
    out = tmp_path / "out"
    sub = gp.cut_ground(out, "30", floors=(10, 10, 20, 21), chunk=4)
    assert set(sub["tiles"]) == {ROW_30}
    entry = sub["tiles"][ROW_30]
    assert entry["shape"] == [4, 4] and entry["transform"] == [0.25, 0.0, 20.0, 0.0, -0.25, 11.0]
    assert (out / "ground30" / ROW_30 / "0_0.binz").exists()
    heights, sea, _ = earth_source.GroundSet(out / "ground30").tile(10, 20)
    assert heights.shape == (4, 4) and sea[:, 0].all() and not sea[:, 1:].any() and (heights[:, 1:] == 101.0).all()
    assert earth_source.GroundSet(out / "ground30").tile(10, 21) is None  # in neither bucket: missing, as today


def test_a_missing_30_marker_does_not_stop_the_fallback(monkeypatch, tmp_path):
    """The real copernicus_tile sees the .missing marker beside the 30 m file, asks the bucket nothing, and
    the 90 m tile is still read."""
    import urllib.request

    real_fetch = gp.edl._fetch
    monkeypatch.setattr(gp.edl, "COPERNICUS_DIR", tmp_path / "real30")
    monkeypatch.setattr(gp, "_cache_dir", lambda which: tmp_path / ("cache" + which))
    marker = gp.edl.COPERNICUS_DIR / f"{ROW_30}.tif.missing"
    marker.parent.mkdir(parents=True)
    marker.touch()

    def no_network(*a, **k):
        raise AssertionError("asked the 30 m bucket despite the marker")

    def fetch(url, dest, tries=4):
        if "copernicus-dem-30m" in url:
            return real_fetch(url, dest, tries)  # the real one: it must see the marker
        n = 4
        mask = np.zeros((n, n), dtype=np.uint8)
        _write_mask(dest, mask)
        return True

    monkeypatch.setattr(urllib.request, "urlopen", no_network)
    monkeypatch.setattr(gp.edl, "_fetch", fetch)
    monkeypatch.setattr(gp.ec, "copernicus90_tile", lambda la, lo: (np.full((4, 4), 100.0, dtype=np.float32), Affine(0.25, 0.0, 20.0, 0.0, -0.25, 11.0)))
    assert gp.source_tile("30", 10, 20)[0].shape == (4, 4)


def _entry(out, which, name, entry):
    path = out / gp.GROUND_FOLDERS[which] / ".entries" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(entry))


def test_a_stale_missing_entry_for_a_listed_floor_is_cut_again(monkeypatch, tmp_path):
    _Fakes(monkeypatch, tmp_path, have30=set(), have90={(10, 20)})
    out = tmp_path / "out"
    _entry(out, "30", ROW_30, {"missing": True})
    sub = gp.cut_ground(out, "30", floors=(10, 10, 20, 20), chunk=4)
    assert set(sub["tiles"]) == {ROW_30}


def test_a_missing_entry_for_an_unlisted_floor_is_kept_without_a_read(tmp_path):
    out = tmp_path / "out"
    _entry(out, "30", ROW_30, {"missing": True})

    def boom(*a):
        raise AssertionError("read again")

    sub = gp.cut_ground(out, "30", floors=(10, 10, 20, 20), source=boom, known=set(), chunk=4)
    assert sub["tiles"] == {}


def test_an_entry_with_chunks_is_kept_without_a_read(tmp_path):
    out = tmp_path / "out"
    entry = {"shape": [4, 4], "transform": [0.25, 0.0, 20.0, 0.0, -0.25, 11.0], "chunks": [0], "bytes": [1]}
    _entry(out, "30", ROW_30, entry)

    def boom(*a):
        raise AssertionError("read again")

    sub = gp.cut_ground(out, "30", floors=(10, 10, 20, 20), source=boom, known={(10, 20)}, chunk=4)
    assert sub["tiles"] == {ROW_30: entry}


def test_sea_crosses_from_a_3600_wide_tile_into_a_1200_wide_one():
    """The gap's edge is 3 columns of one tile to 1 of the other: a low river that leaves a wide tile at its east edge
    and reaches ocean in the narrow neighbour is sea in both, and low water the ocean cannot reach is not."""

    def src(which, la, lo):
        n = 12 if lo == 20 else 4  # 3 : 1
        h = np.full((n, n), 50.0, dtype=np.float32)
        mask = np.zeros((n, n), dtype=np.uint8)
        r = n // 2
        if lo == 20:
            h[r, n - 6 :], mask[r, n - 6 :] = 0.0, 3
            h[1, :4], mask[1, :4] = 0.0, 3  # low water the ocean cannot reach
        else:
            h[2, 3], mask[2, 3] = 0.0, 1
            h[2, :3], mask[2, :3] = 0.0, 3
        return h, mask, Affine(1.0 / n, 0.0, float(lo), 0.0, -1.0 / n, la + 1.0)

    wide = gp.tile_sea("30", 10, 20, source=src)
    narrow = gp.tile_sea("30", 10, 21, source=src)
    assert wide[6, 6:].all() and not wide[1].any()
    assert narrow[2, :3].all() and not narrow[1].any()
