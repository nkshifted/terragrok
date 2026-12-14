import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_sea as es

F = np.zeros((4, 4), dtype=bool)


def _block(centre, **around):
    names = {"n": (-1, 0), "s": (1, 0), "w": (0, -1), "e": (0, 1), "ne": (-1, 1), "nw": (-1, -1), "se": (1, 1), "sw": (1, -1)}
    block = {(0, 0): centre}
    for key in names.values():
        block[key] = (F, F)
    for k, v in around.items():
        block[names[k]] = v
    return block


def test_classes_from_the_mask():
    h = np.array([[0.0, 0.25, 0.75, 0.0]], dtype=np.float32)
    m = np.array([[1, 2, 3, 0]], dtype=np.uint8)
    ocean, low = es.water_classes(h, m)
    assert ocean.tolist() == [[True, False, False, False]]
    assert low.tolist() == [[False, True, False, False]]


def test_classes_without_a_mask():
    h = np.array([[0.0, 0.25, -1.0]], dtype=np.float32)
    ocean, low = es.water_classes(h, None)
    assert ocean.tolist() == [[True, False, False]] and not low.any()


def test_low_water_touching_ocean_is_sea_also_by_a_corner():
    ocean, low = F.copy(), F.copy()
    ocean[0, 0] = True
    low[1, 1] = low[2, 1] = True  # touches the ocean pixel by its corner
    low[3, 3] = True  # alone
    sea = es.prepared_sea(_block((ocean, low)))
    assert sea[0, 0] and sea[1, 1] and sea[2, 1] and not sea[3, 3]
    assert sea.sum() == 3


def test_followed_across_the_east_edge():
    low = F.copy()
    low[2, 3] = True
    east_ocean = F.copy()
    east_ocean[2, 0] = True
    assert es.prepared_sea(_block((F, low), e=(east_ocean, F)))[2, 3]


def test_followed_through_a_narrower_northern_neighbour():
    low = F.copy()
    low[0, 3] = low[1, 3] = True
    n_ocean = np.zeros((4, 2), dtype=bool)
    n_low = np.zeros((4, 2), dtype=bool)
    n_low[3, 1] = n_low[2, 1] = True  # the neighbour's east half, above the centre's column 3
    n_ocean[1, 1] = True
    sea = es.prepared_sea(_block((F, low), n=(n_ocean, n_low)))
    assert sea[0, 3] and sea[1, 3]


def test_a_missing_neighbour_is_ocean():
    low = F.copy()
    low[1, 0] = True
    assert es.prepared_sea(_block((F, low), w=None))[1, 0]


def test_beyond_the_pole_there_is_no_water():
    low = F.copy()
    low[0, 1] = True
    block = _block((F, low))
    for key in ((-1, -1), (-1, 0), (-1, 1)):
        del block[key]
    assert not es.prepared_sea(block).any()
