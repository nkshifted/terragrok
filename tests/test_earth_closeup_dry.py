"""Dry ground below sea level in Earth close-ups (earth_closeup.dry_ground)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_closeup import DRY_REACH_M, dry_ground  # noqa: E402


def _valley(n: int = 200) -> np.ndarray:
    """Hills above sea level with a valley floor at -200 m down the middle columns."""
    elev = np.full((n, n), 300.0, dtype=np.float32)
    elev[:, 80:120] = -200.0
    return elev


def test_no_dry_basin_means_none():
    elev = _valley()
    assert dry_ground(elev, None, 20.0) is None
    assert dry_ground(elev, np.zeros_like(elev), 20.0) is None


def test_dry_ground_spreads_over_low_ground_up_to_its_reach():
    elev = _valley()
    dry = np.zeros_like(elev)
    dry[:, 80:90] = 1.0  # the coarse field covers only the valley's west side
    m_per_px = DRY_REACH_M / 20.0  # the reach is 20 pixels
    inland = dry_ground(elev, dry, m_per_px)
    assert inland[:, 80:110].all(), "within reach across the valley floor"
    assert not inland[:, 111:120].any(), "beyond the reach the low ground stays sea (it reaches the edge)"
    assert not inland[:, :80].any() and not inland[:, 120:].any(), "never spreads onto ground above sea level"


def test_low_ground_walled_off_by_dry_ground_joins_it():
    elev = _valley()
    elev[90:110, 150:170] = -50.0  # a gully east of the valley, cut off by the hills...
    elev[95:105, 120:150] = -50.0  # ...but for a low channel to the valley floor
    dry = np.zeros_like(elev)
    dry[:, 80:120] = 1.0
    inland = dry_ground(elev, dry, DRY_REACH_M / 5.0)  # a reach of 5 pixels: not enough by itself
    assert inland[100, 160], "reaches the window's edge only across dry ground, so it is dry too"


def test_low_ground_on_the_window_edge_stays_sea():
    elev = _valley()
    elev[95:105, 120:] = -50.0  # a channel from the valley out through the east edge
    dry = np.zeros_like(elev)
    dry[:, 80:120] = 1.0
    inland = dry_ground(elev, dry, DRY_REACH_M / 5.0)
    assert not inland[100, 199]
