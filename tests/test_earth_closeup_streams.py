"""The Earth close-up bake takes its streams from HydroRIVERS: real starts, small arriving streams."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import det_math  # noqa: E402
import earth_closeup as ec  # noqa: E402
from earth_hydro import build_network  # noqa: E402

N = 64
U0, V0, DU = 0.53, 0.33, 1e-5  # about 400 m a pixel; only the pixel positions matter here
U = U0 + np.arange(N) * DU
V = V0 + np.arange(N) * DU
# A bowl: lowest at the middle pixel, rising every way
_yy, _xx = np.mgrid[0:N, 0:N]
BOWL = ((_xx - 32.0) ** 2 + (_yy - 32.0) ** 2).astype(np.float32)


def _ll(pts: list[tuple[float, float]]) -> np.ndarray:
    """Window pixels (x, y) -> (lon, lat) vertices."""
    p = np.asarray(pts, dtype=np.float64)
    lon = (U0 + p[:, 0] * DU) * 360.0 - 180.0
    lat = det_math.merc_lat(V0 + p[:, 1] * DU)
    return np.stack([lon, lat], axis=1)


def _net(reaches: list[tuple[list[tuple[float, float]], float, int]]) -> dict:
    """Reaches as (pixel vertices, q, the index of the next reach down or -1); ids are 1.."""
    return build_network(
        [_ll(p) for p, _, _ in reaches],
        [q for _, q, _ in reaches],
        list(range(1, len(reaches) + 1)),
        [d + 1 if d >= 0 else 0 for _, _, d in reaches],
    )


def _at(s: dict) -> tuple[int, int]:
    return round(s["r"] * (N - 1)), round(s["c"] * (N - 1))


def test_start_is_head_of_first_qualifying_reach():
    net = _net(
        [
            ([(10, 32), (20, 32)], 0.05, 1),  # a: too small
            ([(32, 32), (40, 32)], 0.3, 2),  # b: the first that carries min_cms
            ([(40, 32), (50, 40)], 1.0, -1),  # c: fed by b, so not a start
        ]
    )
    starts = ec.stream_starts(BOWL, U, V, 50.0, 0.1, net)
    assert len(starts) == 1
    assert _at(starts[0]) == (32, 32)
    assert starts[0]["cms"] == np.float32(0.3)


def test_start_outside_window_not_a_start():
    net = _net([([(-10, 32), (20, 32)], 0.5, -1)])
    assert ec.stream_starts(BOWL, U, V, 50.0, 0.1, net) == []


def test_start_snapped_to_lowest_within_radius():
    # 50 m a pixel: the snap reaches ceil(250 / 50) = 5 pixels
    net = _net(
        [
            ([(36, 32), (36, 20)], 0.5, -1),  # the bowl's floor is 4 px away: reached
            ([(45, 32), (50, 32)], 0.4, -1),  # 13 px away: only as far as 40
            ([(1, 1), (3, 3)], 0.3, -1),  # at the edge: the square is kept in the grid, centred at (5, 5)
        ]
    )
    starts = ec.stream_starts(BOWL, U, V, 50.0, 0.1, net)
    assert [_at(s) for s in starts] == [(32, 32), (32, 40), (10, 10)]
    # 251 m a pixel: the snap reaches ceil(250 / 251) = 1 pixel
    assert [_at(s) for s in ec.stream_starts(BOWL, U, V, 251.0, 0.1, net)] == [(32, 35), (32, 44), (2, 2)]


def test_stream_into_drawn_river_still_fed_in(monkeypatch):
    # A stream that crosses in from the west and joins a drawn river (down -1) 20 px inside,
    # before it is ENTRY_DEPTH_PX in: fed in at its deepest point, then to the valley floor
    net = _net([([(-10, 32), (5, 31), (20, 30)], 0.5, -1)])
    arriving = ec.entering_rivers(BOWL, U, V, 10.0, min_cms=0.1, net=net)
    assert len(arriving) == 1
    assert arriving[0]["cms"] == np.float32(0.5)
    assert arriving[0]["q"] == arriving[0]["cms"] * ec.SECONDS_PER_YEAR / 10.0**2
    assert _at(arriving[0]) == (32, 32)
    assert ec.stream_starts(BOWL, U, V, 50.0, 0.1, net) == []  # its head is outside: not a start too
    # A stream that ends right at the edge (less than a pixel inside) is not fed in
    edge = _net([([(-10, 32), (0.5, 32)], 0.5, -1)])
    assert ec.entering_rivers(BOWL, U, V, 10.0, min_cms=0.1, net=edge) == []
    # The default network (the map's rivers) keeps today's rule: no feeding at the end
    big = _net([([(-10, 32), (5, 31), (20, 30)], 9.0, -1)])
    monkeypatch.setattr(ec, "load_rivers", lambda: big)
    assert ec.entering_rivers(BOWL, U, V, 10.0) == []


def test_order_largest_first():
    net = _net(
        [
            ([(10, 10), (12, 12)], 0.5, -1),
            ([(50, 10), (52, 12)], 2.0, -1),
            ([(10, 50), (12, 52)], 1.0, -1),
            ([(50, 50), (52, 52)], 2.0, -1),
        ]
    )
    starts = ec.stream_starts(BOWL, U, V, 250.0, 0.1, net)
    assert [s["cms"] for s in starts] == [2.0, 2.0, 1.0, 0.5]
    assert [_at(s) for s in starts[:2]] == [(11, 49), (49, 49)]  # a tie keeps the reaches' order


def test_stream_fed_at_end_through_two_reaches():
    # A stream that crosses in from the west and walks two reaches before it joins a drawn river
    # (down -1), never ENTRY_DEPTH_PX in. Its deepest vertex, 20 px in, is the end of the first reach
    # and the head of the second (a tie: the first found, in the first reach, wins): fed in there,
    # with the first reach's discharge, not the second's
    net = _net(
        [
            ([(-10, 32), (15, 32), (20, 20)], 0.5, 1),
            ([(20, 20), (8, 10), (3, -5)], 0.8, -1),
        ]
    )
    arriving = ec.entering_rivers(BOWL, U, V, 10.0, min_cms=0.1, net=net)
    assert len(arriving) == 1
    assert arriving[0]["cms"] == np.float32(0.5)
    assert _at(arriving[0]) == (32, 32)
    # Above 0.5 m3/s only the second reach counts, and it starts inside: no stream arrives
    assert ec.entering_rivers(BOWL, U, V, 10.0, min_cms=0.6, net=net) == []
    # Neither head is a start: the first is outside, the second is fed by the first
    assert ec.stream_starts(BOWL, U, V, 50.0, 0.1, net) == []


def test_discharge_compared_in_float32():
    # q is stored as float32 and NumPy compares it with min_cms in float32: a min_cms a hair above
    # the stored 0.3 (that rounds to it in float32) still keeps the reach, as a start and arriving
    m = float(np.float32(0.3)) + 1e-12
    assert len(ec.stream_starts(BOWL, U, V, 50.0, m, _net([([(32, 32), (40, 32)], 0.3, -1)]))) == 1
    assert len(ec.entering_rivers(BOWL, U, V, 10.0, min_cms=m, net=_net([([(-10, 32), (5, 31), (20, 30)], 0.3, -1)]))) == 1


# Starts from the rivers set (the map's drawn reaches): a drawn river whose head is in the window is
# drawn from its head, unless a qualifying stream already reaches that head from upstream


def test_river_head_in_window_with_no_feeder_is_a_start():
    rivers = _net([([(32, 32), (40, 32)], 9.0, -1)])
    starts = ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers)
    assert [_at(s) for s in starts] == [(32, 32)]
    assert starts[0]["cms"] == np.float32(9.0)
    # q_min 8 (no streams loaded): still a start
    assert [_at(s) for s in ec.real_starts(BOWL, U, V, 50.0, 8.0, rivers)] == [(32, 32)]


def test_river_head_fed_by_qualifying_river_is_not_a_start():
    rivers = _net(
        [
            ([(20, 32), (32, 32)], 9.0, 1),  # a: a start (no feeder)
            ([(32, 32), (40, 32)], 12.0, -1),  # b: fed by a
        ]
    )
    assert [_at(s) for s in ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers)] == [(32, 25)]
    # Above a's 9 m3/s, b is where the river first carries min_cms
    starts = ec.river_starts(BOWL, U, V, 50.0, 10.0, rivers)
    assert [_at(s) for s in starts] == [(32, 32)]
    assert starts[0]["cms"] == np.float32(12.0)


def test_river_head_where_a_qualifying_stream_ends_is_not_a_start():
    rivers = _net([([(32, 32), (40, 32)], 9.0, -1)])
    streams = _net([([(20, 20), (32, 32)], 0.5, -1)])  # joins the drawn river at its head
    assert ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers, streams) == []
    starts = ec.real_starts(BOWL, U, V, 50.0, 0.1, rivers, streams)
    assert [(_at(s), s["cms"]) for s in starts] == [((25, 25), np.float32(0.5))]  # the stream's head instead
    # Without the streams (q_min 8, none loaded) the river's head is the start
    assert [_at(s) for s in ec.real_starts(BOWL, U, V, 50.0, 8.0, rivers)] == [(32, 32)]


def test_river_head_where_a_small_or_offset_stream_ends_is_a_start():
    rivers = _net([([(32, 32), (40, 32)], 9.0, -1)])
    small = _net([([(20, 20), (32, 32)], 0.05, -1)])  # below min_cms
    assert [_at(s) for s in ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers, small)] == [(32, 32)]
    assert [_at(s) for s in ec.real_starts(BOWL, U, V, 50.0, 0.1, rivers, small)] == [(32, 32)]
    near = _net([([(20, 20), (32.01, 32)], 0.5, -1)])  # ends near the head, not at it: the join is exact
    assert [_at(s) for s in ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers, near)] == [(32, 32)]


def test_river_head_outside_window_is_not_a_start():
    rivers = _net([([(-10, 32), (20, 32)], 9.0, -1)])
    assert ec.river_starts(BOWL, U, V, 50.0, 0.1, rivers) == []
    assert ec.real_starts(BOWL, U, V, 50.0, 8.0, rivers) == []


def test_real_starts_merged_order():
    # Largest cms first, a stable sort over the stream starts (in their order) then the rivers
    # starts (ascending reach index): on a tie, streams come first, then rivers by reach index
    streams = _net(
        [
            ([(50, 50), (52, 52)], 1.0, -1),
            ([(10, 10), (8, 8)], 2.0, -1),
            ([(40, 40), (42, 42)], 2.0, -1),
        ]
    )
    rivers = _net(
        [
            ([(50, 10), (52, 8)], 2.0, -1),
            ([(10, 50), (8, 52)], 9.0, -1),
            ([(20, 10), (18, 8)], 2.0, -1),
        ]
    )
    starts = ec.real_starts(BOWL, U, V, 250.0, 0.1, rivers, streams)
    assert [s["cms"] for s in starts] == [9.0, 2.0, 2.0, 2.0, 2.0, 1.0]
    assert [_at(s) for s in starts] == [(49, 11), (11, 11), (39, 39), (11, 49), (11, 21), (49, 49)]


def test_river_discharge_compared_in_float32():
    m = float(np.float32(0.3)) + 1e-12
    assert len(ec.river_starts(BOWL, U, V, 50.0, m, _net([([(32, 32), (40, 32)], 0.3, -1)]))) == 1


# A window wide enough for a river to get ENTRY_DEPTH_PX (48) inside: 128 px, the bowl's floor at (64, 64)
N2 = 128
U2 = U0 + np.arange(N2) * DU
V2 = V0 + np.arange(N2) * DU
_yy2, _xx2 = np.mgrid[0:N2, 0:N2]
BOWL2 = ((_xx2 - 64.0) ** 2 + (_yy2 - 64.0) ** 2).astype(np.float32)


def test_small_drawn_reach_arrives_at_q_min(monkeypatch):
    # Drawn creek a (2 m3/s, under RIVER_MIN_CMS) enters from the west and feeds drawn river b
    # (9 m3/s) 60 px inside. The bake feeds the rivers set in at min(q_min, RIVER_MIN_CMS): at q_min
    # 0.5, a arrives, and b's head is no start (a, carrying q_min, feeds it). At 8, a would not arrive
    # and b's head would still be no start at q_min 0.5: b would never be traced.
    rivers = _net(
        [
            ([(-10, 64), (60, 64)], 2.0, 1),  # a
            ([(60, 64), (110, 64)], 9.0, -1),  # b
        ]
    )
    monkeypatch.setattr(ec, "load_rivers", lambda: rivers)
    qm = 0.5
    arriving = ec.entering_rivers(BOWL2, U2, V2, 10.0, min_cms=min(qm, ec.RIVER_MIN_CMS))
    assert len(arriving) == 1
    assert arriving[0]["cms"] == np.float32(2.0)
    assert (round(arriving[0]["r"] * (N2 - 1)), round(arriving[0]["c"] * (N2 - 1))) == (64, 64)
    assert ec.river_starts(BOWL2, U2, V2, 50.0, qm, rivers) == []
    # At RIVER_MIN_CMS a is not fed in (b begins inside, so it does not arrive either)
    assert ec.entering_rivers(BOWL2, U2, V2, 10.0) == []
    # Fed-at-end stays off for the rivers set: a small drawn reach that ends 20 px in is not fed in
    shallow = _net([([(-10, 64), (20, 64)], 2.0, -1)])
    monkeypatch.setattr(ec, "load_rivers", lambda: shallow)
    assert ec.entering_rivers(BOWL2, U2, V2, 10.0, min_cms=qm) == []
