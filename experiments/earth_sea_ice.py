"""Where the Earth's seas are iced: the average cover of the last ten late summers.

Read from the NOAA/NSIDC sea ice concentration record (G02202, 25 km cells): September in the
north and February in the south, when there is least ice. Patches of ice that are small and apart
are dropped as coast the satellites misread, and cover is carried in under the land so that ice
reaches the shore.

The 20 monthly files (sic_psn25_YYYY09_*.nc and sic_pss25_YYYY02_*.nc, 2017 to 2026) are not in the
repo and nothing here downloads them. They are NSIDC's dataset G02202 version 6
(https://nsidc.org/data/g02202/versions/6), on its server noaadata.apps.nsidc.org under
/NOAA/G02202_V6/north/monthly/ and /south/monthly/. Put them in out/earth_cache/seaice, or name
their folder with --months.

Written to the --out folder, earth_sea_ice.u8z (tile_pack.pack_planes, two planes): north then
south, 255 = all ice. Cell (r, c) of each sits at x = (c - 224) * CELL_UNITS,
z = (r - 224) * CELL_UNITS world units from the pole on earth_polar's map of that hemisphere.

    python experiments/earth_sea_ice.py --out out/sea_ice

The explorer reads it beside the tiles: for local development put a copy or a link in
viewer/public/worlds. Without it the local seas are open, with one warning in the
console for each world opened near the ice.

With --overviews, the ice of that file is painted on the sea of the three pictures the globe and the
flat map show (earth_bake.write_overview and write_polar_overview), and the copies go to --out.

    python experiments/earth_sea_ice.py --overviews --worlds viewer/public/worlds --polar out/polar_worlds --out out/sea_ice
"""

from __future__ import annotations

import argparse
import os
import sys
import zlib
from collections.abc import Callable
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_polar  # noqa: E402
from paths import OUT_DIR  # noqa: E402
from tile_pack import pack_planes, unpack_planes  # noqa: E402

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

OVERVIEWS = ("earth_overview.jpg", "earth_overview_n.jpg", "earth_overview_s.jpg")
ICE_RGB = (212, 226, 240)  # greyer and bluer than the ice sheets (earth_bake.WHITE_ICE_RGB), to be told from them
EDGE_TO = 0.25  # the cover at which the soft edge from ICE_FROM is whole
PAINTED = b"terragrok sea ice"  # JPEG comment of a painted picture, which must not be painted again
BAND_ROWS, BLOCK_COLS = 64, 256  # a picture's sea is asked for a block at a time, to hold little ground

SeaAt = Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]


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


def paint_overview(rgb: np.ndarray, lon, lat, cover: np.ndarray, sea: np.ndarray) -> np.ndarray:
    """A copy of the picture `rgb` with its sea gone to the ice colour by the cover there, from
    ICE_FROM up. `lon` / `lat` place the pixels, `cover` is the file's planes (cover_at), and land
    (`sea` False) is left as it is."""
    share = cover_at(cover, lon, lat)
    t = np.clip((share - ICE_FROM) / (EDGE_TO - ICE_FROM), 0.0, 1.0)
    share = np.where(sea, share * t * t * (3.0 - 2.0 * t), 0.0)[..., None]
    return np.rint(rgb + (np.array(ICE_RGB) - rgb) * share).astype(np.uint8)


def overview_places(name: str, size: int) -> Callable[[int, int], tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """(r0, r1) -> (lon, lat, metres of ground a pixel spans) of those rows of the picture `name`,
    placed as earth_bake draws it."""
    import earth_bake

    mid = (np.arange(size) + 0.5) / size
    if name == "earth_overview.jpg":
        lon = np.array([earth_bake.merc_to_lonlat(u, 0.5)[0] for u in mid])
        lat = np.array([earth_bake.merc_to_lonlat(0.5, v)[1] for v in mid])
        foot = earth_bake.EARTH_CIRCUMFERENCE_M / size * np.cos(np.radians(lat))
        return lambda r0, r1: tuple(np.broadcast_arrays(lon[None, :], lat[r0:r1, None], foot[r0:r1, None]))
    pole = name[-5]
    sign = 1.0 if pole == "n" else -1.0
    half = float(np.hypot(*earth_polar.lonlat_to_xz(pole, 0.0, sign * earth_bake.OVERVIEW_POLAR_EDGE_DEG)))
    at = (mid * 2.0 - 1.0) * half

    def rows(r0: int, r1: int):
        lon, lat = (np.asarray(a, dtype=np.float64) for a in earth_polar.xz_to_lonlat(pole, *np.meshgrid(at, at[r0:r1])))
        return lon, lat, earth_polar.ground_m_per_unit(lat) * (2.0 * half / size)

    return rows


def sea_at(lon: np.ndarray, lat: np.ndarray, footprint: np.ndarray) -> np.ndarray:
    """Is each place sea, as the overviews have it: the ground's, with BedMachine's say on the ice sheets."""
    import earth_bake
    import earth_ice
    import earth_source

    elev, land = earth_source.sample(lon, lat, footprint, earth_source.ground("90"), earth_source.depth())
    ice = earth_ice.ice_at_lonlat(lon, lat)
    return ~earth_bake.final_land(land, ice, earth_ice.apply_ice(elev, ice)[1])


def paint_picture(rgb: np.ndarray, name: str, grids: np.ndarray, sea_at: SeaAt) -> np.ndarray:
    places = overview_places(name, len(rgb))
    out = rgb.copy()
    for r0 in range(0, len(rgb), BAND_ROWS):
        r1 = min(r0 + BAND_ROWS, len(rgb))
        lon, lat, foot = places(r0, r1)
        icy = cover_at(grids, lon, lat) >= ICE_FROM  # the sea is asked for only where it would show
        if not icy.any():
            continue
        sea = np.zeros(icy.shape, dtype=bool)
        for c0 in range(0, rgb.shape[1], BLOCK_COLS):
            block = np.s_[:, c0 : c0 + BLOCK_COLS]
            here = icy[block]
            if here.any():
                sea[block][here] = sea_at(lon[block][here], lat[block][here], foot[block][here])
        out[r0:r1] = paint_overview(rgb[r0:r1], lon, lat, grids, sea)
    return out


def paint_overviews(worlds: Path, polar: Path, out: Path, grids: np.ndarray, sea_at: SeaAt = sea_at) -> None:
    """Writes painted copies of the Mercator overview in `worlds` and the two caps in `polar` to
    `out`. Exits before writing anything when a picture is lacking or already painted."""
    from PIL import Image

    sources = [(worlds if name == OVERVIEWS[0] else polar) / name for name in OVERVIEWS]
    for path in sources:
        if not path.is_file():
            raise SystemExit(f"{path} is missing")
        with Image.open(path) as im:
            if im.info.get("comment") == PAINTED:
                raise SystemExit(f"{path} is already painted: give the unpainted original")
        if path.resolve() == (out / path.name).resolve():
            raise SystemExit(f"--out would overwrite the original {path}")
    out.mkdir(parents=True, exist_ok=True)
    for path in sources:
        with Image.open(path) as im:
            rgb = np.asarray(im.convert("RGB"))
        painted = Image.fromarray(paint_picture(rgb, path.name, grids, sea_at))
        # Written aside and moved in whole: no half a picture is left, and a link there is not written through
        tmp = out / f"{path.name}.{os.getpid()}.tmp"
        try:
            painted.save(tmp, format="JPEG", quality=86, comment=PAINTED)
            os.replace(tmp, out / path.name)
        finally:
            tmp.unlink(missing_ok=True)
        print(f"wrote {out / path.name}", flush=True)


def read_grids(path: Path) -> np.ndarray:
    """The ice file's planes; exits naming the file and the command that makes it."""
    try:
        return unpack_planes(path.read_bytes(), GRID_N, 2)
    except (OSError, EOFError, zlib.error, ValueError) as error:
        raise SystemExit(f"{path} is missing or not the ice file ({error}): make it with python experiments/earth_sea_ice.py --out {path.parent}") from error


def main() -> None:
    ap = argparse.ArgumentParser(description="The average sea ice cover of both hemispheres in late summer.")
    ap.add_argument("--out", type=Path, required=True, help=f"folder for {FILE_NAME} and the painted pictures")
    ap.add_argument("--months", type=Path, default=MONTHS_DIR, help="folder of the record's monthly files")
    ap.add_argument("--overviews", action="store_true", help=f"paint the pictures of --worlds and --polar from --out's {FILE_NAME}")
    ap.add_argument("--worlds", type=Path, help=f"with --overviews: folder of {OVERVIEWS[0]}")
    ap.add_argument("--polar", type=Path, help="with --overviews: folder of the two polar overviews")
    args = ap.parse_args()
    if args.overviews:
        if not (args.worlds and args.polar):
            ap.error("--overviews needs --worlds and --polar")
        paint_overviews(args.worlds, args.polar, args.out, read_grids(args.out / FILE_NAME))
        return
    files = {pole: month_files(args.months, pole) for pole in HEMISPHERES}  # both, before any work
    grids = np.stack([hemisphere(files[pole], pole) for pole in HEMISPHERES], axis=-1)
    data = pack_planes(np.rint(grids * 255).astype(np.uint8))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / FILE_NAME).write_bytes(data)
    print(f"wrote {args.out / FILE_NAME}, {len(data) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
