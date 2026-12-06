"""Which HydroRIVERS reaches are drawn: the ice class where BedMachine covers, else summer warmth."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_hydro import drawn_reaches  # noqa: E402


def test_drawn_reaches_uses_ice_where_covered():
    nan = np.nan
    net = {
        "down": np.full(3, -1, dtype=np.int64),
        "off": np.arange(4, dtype=np.int64),
        "xy": np.zeros((3, 2), dtype=np.float32),
        "q": np.array([50.0, 50.0, 50.0], dtype=np.float32),
        "summer_c": np.array([5.0, -3.0, -3.0], dtype=np.float32),
        "ice": np.array([0.9, 0.0, nan], dtype=np.float32),
    }
    # A: on ice though warm (frozen); B: covered, ice-free though cold (drawn); C: uncovered and cold (frozen)
    assert drawn_reaches(net, None).tolist() == [False, True, False]
