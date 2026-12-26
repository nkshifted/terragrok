"""Where the Earth's seas are iced: the average cover of the last ten late summers.

Read from the NOAA/NSIDC sea ice concentration record (G02202, 25 km cells): September in the
north and February in the south, when there is least ice. Patches of ice that are small and apart
are dropped as coast the satellites misread, and cover is carried in under the land so that ice
reaches the shore.

Written to the --out folder, earth_sea_ice.u8z (tile_pack.pack_planes, two planes): north then
south, 255 = all ice. Cell (r, c) of each sits at x = (c - 224) * CELL_UNITS,
z = (r - 224) * CELL_UNITS world units from the pole on earth_polar's map of that hemisphere.

    python experiments/earth_sea_ice.py --out out/sea_ice
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_polar  # noqa: E402
from paths import OUT_DIR  # noqa: E402
from tile_pack import pack_planes  # noqa: E402

MONTHS_DIR = OUT_DIR / "earth_cache" / "seaice"
FILE_NAME = "earth_sea_ice.u8z"
YEARS = range(2017, 2027)
# By pole: the record's file prefix, its month of least ice, its grid's projection, and the fewest
# record cells a patch of ice may have (fewer is a misread coast). North, the Gulf of Ob's false ice
# is 32 cells and the next patch is the pack; south, the coasts' own ice lies in small patches.
HEMISPHERES = {"n": ("sic_psn25", 9, 3411, 33), "s": ("sic_pss25", 2, 3412, 4)}

GRID_N = 448
CELL_UNITS = 1200.0
MIDDLE = GRID_N // 2  # the pole's row and column
ICE_FROM = 0.15  # less cover than this is open sea
RIM_CELLS = 2  # how far a cubic read reaches
SEA_TYPES = (50, 100)  # surface_type_mask: ocean, and the hole the satellites leave at the pole
NO_DATA = 255


def month_files(months: Path, pole: str) -> list[Path]:
    """The ten years' files of one hemisphere; exits naming the months that are not there."""
    prefix, month, _, _ = HEMISPHERES[pole]
    files, lacking = [], []
    for year in YEARS:
        found = sorted(months.glob(f"{prefix}_{year}{month:02d}_*.nc"))
        if found:
            files.append(found[-1])
        else:
            lacking.append(f"{year}{month:02d}")
    if lacking:
        raise SystemExit(f"{months} lacks {prefix} for {', '.join(lacking)}")
    return files


def mean_cover(files: list[Path]) -> tuple[np.ndarray, np.ndarray]:
    """(cover 0..1, is sea) on the record's grid. A cell's mean is over the months that hold a value
    there; a cell that never does is 0."""
    import h5py

    total = count = 0
    sea = False
    for path in files:
        with h5py.File(path, "r") as h:
            stored = h["cdr_seaice_conc_monthly"][0]  # percent
            kind = h["cdr_supplementary/surface_type_mask"][:]
        ok = stored != NO_DATA
        total = total + np.where(ok, stored / 100.0, 0.0)
        count = count + ok
        sea = sea | np.isin(kind.reshape(stored.shape), SEA_TYPES)
    return total / np.maximum(count, 1), sea


def drop_strays(cover: np.ndarray, sea: np.ndarray, least_cells: int) -> np.ndarray:
    """A copy without the patches of ice of fewer than `least_cells` cells (corners join). Cover too
    thin to be ice stays only beside a patch that stays, so a dropped patch leaves no rim."""
    from scipy.ndimage import binary_dilation, label

    ice = sea & (cover >= ICE_FROM)
    patches, _ = label(ice, structure=np.ones((3, 3)))
    kept = ice & (np.bincount(patches.ravel())[patches] >= least_cells)
    rim = binary_dilation(kept, structure=np.ones((3, 3)), iterations=RIM_CELLS)
    return np.where(kept | (rim & ~ice), cover, 0.0)


def carry_under_land(cover: np.ndarray, sea: np.ndarray) -> np.ndarray:
    """A copy where land has the cover of its nearest sea cell."""
    from scipy.ndimage import distance_transform_edt

    row, col = distance_transform_edt(~sea, return_distances=False, return_indices=True)
    return cover[row, col]


def to_polar_grid(cover: np.ndarray, x: np.ndarray, y: np.ndarray, epsg: int, pole: str) -> np.ndarray:
    """Cover on the record's grid (cell middles x, y in metres) read bilinearly at the nodes of the
    pole's (GRID_N, GRID_N) grid; 0 off the record's."""
    from rasterio.warp import transform
    from scipy.ndimage import map_coordinates

    at = (np.arange(GRID_N) - MIDDLE) * CELL_UNITS
    lon, lat = earth_polar.xz_to_lonlat(pole, *np.meshgrid(at, at))
    xs, ys = transform("EPSG:4326", f"EPSG:{epsg}", lon.ravel().tolist(), lat.ravel().tolist())
    col = (np.asarray(xs) - x[0]) / (x[1] - x[0])
    row = (np.asarray(ys) - y[0]) / (y[1] - y[0])
    out = map_coordinates(cover, [row, col], order=1, mode="grid-constant", cval=0.0)
    return np.clip(out, 0.0, 1.0).reshape(GRID_N, GRID_N)


def cover_at(grids: np.ndarray, lon, lat) -> np.ndarray:
    """Cover 0..1 at places, from the file's (GRID_N, GRID_N, 2) bytes: a cubic B-spline of the
    cells, as the page reads it, so that the cells do not show."""
    from scipy.ndimage import map_coordinates

    lon, lat = np.broadcast_arrays(np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64))
    out = np.zeros(lon.shape)
    for k, pole in enumerate("ns"):
        here = lat >= 0 if pole == "n" else lat < 0
        if not here.any():
            continue
        x, z = earth_polar.lonlat_to_xz(pole, lon[here], lat[here])
        at = [z / CELL_UNITS + MIDDLE, x / CELL_UNITS + MIDDLE]
        plane = grids[..., k] / 255.0
        out[here] = map_coordinates(plane, at, order=3, prefilter=False, mode="grid-constant", cval=0.0)
    return out


def hemisphere(files: list[Path], pole: str) -> np.ndarray:
    """One hemisphere's (GRID_N, GRID_N) cover from its months."""
    import h5py

    _, _, epsg, least_cells = HEMISPHERES[pole]
    cover, sea = mean_cover(files)
    cover = carry_under_land(drop_strays(cover, sea, least_cells), sea)
    with h5py.File(files[0], "r") as h:
        x, y = h["x"][:], h["y"][:]
    return to_polar_grid(cover, x, y, epsg, pole)


def main() -> None:
    ap = argparse.ArgumentParser(description="The average sea ice cover of both hemispheres in late summer.")
    ap.add_argument("--out", type=Path, required=True, help=f"folder for {FILE_NAME}")
    ap.add_argument("--months", type=Path, default=MONTHS_DIR, help="folder of the record's monthly files")
    args = ap.parse_args()
    files = {pole: month_files(args.months, pole) for pole in HEMISPHERES}  # both, before any work
    grids = np.stack([hemisphere(files[pole], pole) for pole in HEMISPHERES], axis=-1)
    data = pack_planes(np.rint(grids * 255).astype(np.uint8))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / FILE_NAME).write_bytes(data)
    print(f"wrote {args.out / FILE_NAME}, {len(data) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
