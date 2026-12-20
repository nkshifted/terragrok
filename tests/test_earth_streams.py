"""The streams network: the unfrozen HydroRIVERS reaches the map does not draw."""

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_hydro as h  # noqa: E402


def _line(i: int) -> np.ndarray:
    return np.array([[i, 0.0], [i + 0.5, 0.0]], dtype=np.float32)


def test_q_min():
    assert h.q_min_cms(45) == 0.5
    assert h.q_min_cms(90) == pytest.approx(2.0)
    assert h.q_min_cms(179) < 8.0
    assert h.q_min_cms(180) == 8.0  # the cap starts at 180 km: 0.5 * (180 / 45) ** 2 is 8
    assert h.q_min_cms(8) == pytest.approx(0.5 * (8 / 45) ** 2)
    assert h.STREAMS_MIN_CMS == h.q_min_cms(8.0)


def test_stream_reaches_excludes_drawn_frozen_and_tiny():
    full = h.build_network([_line(i) for i in range(5)], [0.05, 0.5, 3.0, 9.0, 0.5], [1, 2, 3, 4, 5], [0, 0, 0, 0, 0])
    frozen = np.array([False, False, False, False, True])
    got = h.stream_reaches(full, np.array([4]), frozen, 0.1)
    assert got.tolist() == [False, True, True, False, False]


def test_streams_relinked_to_minus_one_at_drawn():
    full = h.build_network([_line(i) for i in range(3)], [1.0, 1.0, 9.0], [2, 3, 4], [3, 4, 0])
    keep = h.stream_reaches(full, np.array([4]), np.zeros(3, bool), 0.1)
    sub = h._subset(full, keep)
    assert sub["id"].tolist() == [2, 3]
    assert sub["down"].tolist() == [1, -1]
