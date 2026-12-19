import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_copernicus as ecp

PX = 1.0 / 3600.0


def _transform(lat_floor: int, lon_floor: int) -> Affine:
    return Affine(PX, 0.0, lon_floor - PX / 2, 0.0, -PX, lat_floor + 1 + PX / 2)


def test_load_boxes_missing_file_is_empty(tmp_path):
    assert ecp.load_boxes(tmp_path / "nope.json") == []


def test_load_boxes_reads_rows(tmp_path):
    p = tmp_path / "d.json"
    p.write_text('[{"id": 1, "west": 1, "south": 2, "east": 3, "north": 4, "note": "x"}]')
    assert ecp.load_boxes(p) == [(1.0, 2.0, 3.0, 4.0)]


def _tile_with(values):
    def reader(la, lo):
        return np.array(values, dtype=np.float32), _transform(la, lo)

    return reader


def test_quantised_rounds_to_quarter_metres():
    q = ecp.quantised(_tile_with([[1.12, -0.13], [8191.7, 0.0]]))
    got, _ = q(60, 10)
    assert got.dtype == np.float32
    np.testing.assert_array_equal(got, np.array([[1.0, -0.25], [8191.75, 0.0]], dtype=np.float32))
    assert not got.flags.writeable


def test_quantised_refuses_out_of_range():
    with pytest.raises(ValueError):
        ecp.quantised(_tile_with([[8192.2]]))(60, 10)


def test_quantised_rounds_ties_to_even():
    got, _ = ecp.quantised(_tile_with([[0.125, 0.375, -0.125, 0.625]]))(60, 11)
    np.testing.assert_array_equal(got, np.array([[0.0, 0.5, 0.0, 0.5]], dtype=np.float32))


def test_fake_rim_constants():
    assert (ecp.FAKE_BLOCK_PX, ecp.FAKE_RIM_PX) == (5, 1)
