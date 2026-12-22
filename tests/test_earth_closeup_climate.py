"""earth_closeup.read_climate at the edges of CHELSA's raster: the 180 degree join and its top at 84 N."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_closeup as ec  # noqa: E402

CELL = 0.05  # under read_climate's 0.1 degree margin, as CHELSA's cells are


@pytest.fixture
def climate_at(tmp_path, monkeypatch):
    """A round-the-globe raster whose value is smooth across the join; returns (lon, lat) -> (temp, lons, lats)."""
    import rasterio
    from rasterio.transform import from_origin

    lon = -180.0 + (np.arange(7200) + 0.5) * CELL
    lat = 84.0 - (np.arange(400) + 0.5) * CELL
    raw = np.rint(20000 + 10000 * np.sin(np.radians(lon))[None, :] + 100 * (lat[:, None] - 70.0)).astype(np.uint16)
    (tmp_path / "chelsa").mkdir()
    for name in ("bio1", "bio12", "bio4"):
        with rasterio.open(tmp_path / "chelsa" / f"{name}.tif", "w", driver="GTiff", height=400, width=7200, count=1,
                           dtype="uint16", crs="EPSG:4326", transform=from_origin(-180.0, 84.0, CELL, CELL)) as dst:
            dst.write(raw, 1)
            dst.scales, dst.offsets = (1.0,), (0.0,)
    monkeypatch.setattr(ec, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(ec, "CHELSA_URL", "https://example.invalid/{name}.tif")

    def read(lon0, lat0, half_deg=0.7):
        u0, v0 = ec.window_centre(lon0, lat0)
        k = np.linspace(-half_deg, half_deg, 40) / 360.0
        out = ec.read_climate(u0 + k, v0 + k)
        return out["temp"], (u0 + k) * 360.0 - 180.0, ec.det_math.merc_lat(v0 + k)

    return read


@pytest.mark.parametrize("lon0", [-179.8, 179.8, 0.0])
def test_climate_is_read_across_the_join(climate_at, lon0):
    temp, lons, lats = climate_at(lon0, 75.0)
    want = 20000 + 10000 * np.sin(np.radians(lons))[None, :] + 100 * (lats[:, None] - 70.0)
    assert np.abs(temp - want).max() < 2.0  # a column is 9 here


def test_climate_north_of_the_top_holds_the_top_row(climate_at):
    temp, lons, lats = climate_at(10.0, 83.95, half_deg=1.5)
    want = 20000 + 10000 * np.sin(np.radians(lons))[None, :] + 100 * (np.minimum(lats, 84.0 - CELL / 2)[:, None] - 70.0)
    assert (lats > 84.0).any() and (lats < 83.8).any()
    assert np.abs(temp - want).max() < 2.0  # a row is 5
    beyond, _, _ = climate_at(10.0, 84.9, half_deg=0.5)
    np.testing.assert_allclose(beyond, np.broadcast_to(beyond[:1], beyond.shape))
