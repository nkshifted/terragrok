"""Mapped glaciers in the close-ups (experiments/closeup_glaciers.py) and in the rivers that start there."""
import json
import sys
from gzip import decompress
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import closeup_glaciers as cg  # noqa: E402
import closeup_pieces as cp  # noqa: E402
import earth_closeup as ec  # noqa: E402
from earth_glaciers import CELLS, RULES, Shares  # noqa: E402
from earth_hydro import build_network  # noqa: E402

N = 256


def write_shares(folder: Path, blocks: dict[tuple[int, int], np.ndarray]) -> Shares:
    folder.mkdir(parents=True, exist_ok=True)
    for (bj, bi), share in blocks.items():
        np.savez_compressed(folder / f"block_{bj:03d}_{bi:03d}.npz", share=share)
    (folder / "index.json").write_text(json.dumps({"rules": RULES, "regions": [11], "sources": {}}))
    return Shares(folder)


def axes(lat, lon, km, n=N, margin=8):
    cu, cv = ec.window_centre(lon, lat)
    half = 0.5 * km * 1000.0 / (ec.EARTH_CIRCUMFERENCE_M * np.cos(np.radians(lat)))
    k = (np.arange(-margin, n + margin) / (n - 1) - 0.5) * 2.0 * half
    return cu + k, cv + k


def half_block():
    """Ice in the west half of a block."""
    share = np.zeros((CELLS, CELLS), np.uint8)
    share[:, : CELLS // 2] = 255
    return share


def test_the_window_reads_the_lattice_where_shares_at_does(tmp_path):
    rng = np.random.default_rng(3)
    s = write_shares(tmp_path, {(136, 187): rng.integers(0, 256, (CELLS, CELLS), dtype=np.uint8), (135, 187): half_block()})
    for km in (12.0, 90.0):  # finer than a cell, and wider
        u, v = axes(46.02, 7.6, km)
        got = cg.window_share(u, v, s)
        lon = u * 360.0 - 180.0
        lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * v))))
        px = (u[1] - u[0]) * ec.EARTH_CIRCUMFERENCE_M * np.cos(np.radians(lat))
        want = s.at(lon[None, :], lat[:, None], None if km < 20 else px[:, None])
        assert np.abs(got - want).max() < 2e-3


def test_no_ice_near_is_none_and_the_date_line_is_crossed(tmp_path):
    s = write_shares(tmp_path, {(100, 0): np.full((CELLS, CELLS), 255, np.uint8)})  # just east of 180
    u, v = axes(10.5, 179.99, 20.0)
    share = cg.window_share(u, v, s)
    assert share[:, 0].max() == 0.0 and share[:, -1].min() == 1.0
    assert cg.window_share(*axes(46.0, 7.6, 20.0), s) is None


def test_sea_lakes_and_the_ice_sheets_keep_their_place(tmp_path):
    from types import SimpleNamespace

    s = write_shares(tmp_path, {(136, 187): np.full((CELLS, CELLS), 255, np.uint8)})
    u, v = axes(46.5, 7.5, 20.0)
    shape = (len(v), len(u))
    land, lake, cover = np.ones(shape, bool), np.zeros(shape, bool), np.full(shape, np.nan)
    land[:10], lake[10:20], cover[20:30] = False, True, 1.0
    share = cg.glacier_share(u, v, land, lake, SimpleNamespace(cover=cover), s)
    assert share[:30].max() == 0.0 and share[30:].min() == 1.0
    assert cg.glacier_share(u, v, np.zeros(shape, bool), lake, None, s) is None


def test_codes_are_the_tiles():
    share = np.zeros((8, 8), np.float32)
    share[:, 4:] = 1.0
    share[0, 0] = 1.0  # one pixel in four
    codes = cg.ice_codes(share, None, None)
    assert codes.shape == (4, 4) and codes[1, 0] == 1 and codes[0, 3] == 255 and codes[0, 0] == 1 + round(254 / 4)
    cover = np.zeros((8, 8))
    cover[:, 6:] = 1.0
    assert cg.ice_codes(share, cover, np.zeros((8, 8), np.float32))[0, 3] == 1  # BedMachine says bare
    assert cg.ice_codes(np.zeros((8, 8), np.float32), None, None) is None


# ---- Rivers: a window whose columns 60..159 are ice ----
U, V = axes(46.0, 8.0, 45.0, margin=0)
FLAT = np.zeros((N, N), np.float32)


def ice_band():
    share = np.zeros((N, N), np.float32)
    share[:, 60:160] = 1.0
    return cg.on_ice(share, 0)


def net(reaches):
    """Reaches as [((x, y) pixels...), q, index of the next or -1]."""
    lines = [np.array([((U[0] + x * (U[1] - U[0])) * 360.0 - 180.0, ec._lonlat(0.0, V[0] + y * (V[1] - V[0]))[1]) for x, y in pts]) for pts, _, _ in reaches]
    down = [d for _, _, d in reaches]
    return build_network(lines, [q for _, q, _ in reaches], [i + 1 for i in range(len(reaches))], [d + 1 if d >= 0 else 0 for d in down])


def starts(network, on):
    return [(round(s["c"] * (N - 1)), round(s["r"] * (N - 1)), s["cms"]) for s in ec.stream_starts(np.add.outer(np.abs(np.arange(N) - 100.0), np.zeros(N)).astype(np.float32), U, V, 1000.0, 0.5, network, on)]


def test_a_river_from_under_a_glacier_starts_at_its_edge():
    under = net([([(80, 100), (120, 100)], 2.0, 1), ([(120, 100), (220, 100)], 3.0, -1)])
    assert [s[2] for s in starts(under, None)] == [2.0]  # as before: the head, under the ice
    (x, _, q), = starts(under, ice_band())
    assert q == 3.0 and 155 <= x <= 172


def test_what_ends_on_the_ice_starts_nothing_there_and_streams_off_it_are_kept():
    ends = net([([(80, 100), (120, 100)], 2.0, -1)])
    assert starts(ends, ice_band()) == []
    beside = net([([(200, 100), (240, 100)], 2.0, -1)])
    assert starts(beside, ice_band()) == starts(beside, None)


def test_a_river_is_not_fed_in_on_the_ice():
    across = net([([(-20, 100), (70, 100), (100, 100), (200, 100)], 50.0, -1)])
    share = np.zeros((N, N), np.float32)
    share[:, :160] = 1.0
    plain, = ec.entering_rivers(FLAT, U, V, 10.0, 0.5, across)
    iced, = ec.entering_rivers(FLAT, U, V, 10.0, 0.5, across, cg.on_ice(share, 0))
    assert plain["c"] * (N - 1) < 110 and iced["c"] * (N - 1) > 160
    # One that ends on the ice is left to the reach after it
    chain = net([([(-20, 100), (120, 100)], 50.0, 1), ([(120, 100), (220, 100)], 60.0, -1)])
    on = cg.on_ice(share, 0)
    assert ec.entering_rivers(FLAT, U, V, 10.0, 0.5, chain, on) == []
    assert len(starts(chain, on)) == 1


def test_the_ice_is_cleared_of_beds_water_and_lines():
    share = np.zeros((101, 101), np.float32)
    share[:, 40:60] = 1.0
    elev, carved = np.full((101, 101), 5.0, np.float32), np.full((101, 101), 3.0, np.float32)
    river, lake = np.full((101, 101), 200, np.uint8), np.zeros((101, 101), np.uint8)
    lake[0, 50] = 255
    line = [[float(x), 0.0, 1.0, 2.0, 0.0] for x in range(-50, 51, 2)]
    c, w, rivers = cg.clear_ice(elev, carved, river, lake, [{"source": "a", "points": line}], share, 100.0)
    assert c[50, 50] == 5.0 and w[50, 50] == 0 and c[50, 39] == 3.0 and w[50, 60] == 200
    assert c[0, 50] == 3.0  # a lake on the ice stays
    assert [r["source"] for r in rivers] == ["a", "a"]
    assert rivers[0]["points"][-1][0] < -10 and rivers[1]["points"][0][0] >= 10


def test_the_pieces_are_the_blocks(tmp_path):
    share = half_block()
    s = write_shares(tmp_path / "shares", {(136, 187): share, (0, 359): share[::-1]})
    out = tmp_path / "out"
    out.mkdir()
    cp.write_index(out, {"tiles": {"earth_x40_y30": {"pieces": [], "ice": False}}})
    index = cp.add_glaciers(out, cp.cut_glaciers(out, s))
    assert index["glaciers"] == {"path": "ice/glaciers", "cells": CELLS, "blocks": [359, 136 * 360 + 187]}
    raw = np.frombuffer(decompress((out / "ice/glaciers/136_187.icez").read_bytes()), np.uint8).reshape(CELLS, CELLS)
    assert (raw == share).all()
    again = json.loads((out / "index7.json").read_text())
    assert again["glaciers"] == index["glaciers"] and again["tiles"]
    cp.add_climate_grid(out, {"west": -180})
    assert "glaciers" in json.loads((out / "index7.json").read_text())  # other writers keep it
