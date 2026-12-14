# Single-source Earth, stage 1 (the map) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Earth map tile is baked from prepared Copernicus GLO-90 ground (with the sea decided per source pixel) and prepared GEBCO 2026 depth, with the true sea floor kept, and nothing about close-ups changes.

**Architecture:** Two cutters turn the sources into chunk sets under `out/closeup_pieces/` (`ground90/`, `depth/`). One reader module averages them for any position. `earth_bake.py` switches its elevation read to that reader and passes land explicitly. The old Terrarium path stays in place, untouched, because `earth_closeup.py` and the browser bake still use it until stage 2.

**Tech Stack:** Python 3 (numpy, scipy, rasterio, netCDF4 for the GEBCO fetch), pytest; one small viewer change in JavaScript (node test runner).

**Spec:** `docs/superpowers/specs/2026-12-14-single-source-earth-design.md` (stage 1 of its roll-out). Bead: terragrok-bsa.

## Global Constraints

- The repository is public: no account id, token, key, email address or home-folder path in any committed file. Write paths relative to the repository.
- Close-ups do not change in this stage. `experiments/earth_closeup.py`, `viewer/src/closeupBake/`, the old chunk folders (`copernicus/`, `copernicus90/`), `out/closeup_pieces/index.json`, `earth_dateline.dateline_elevation`'s results, `earth_copernicus.py`, `earth_ocean.py` and `tile_pack.py`'s defaults keep their behaviour. `uv run --extra diffusion python experiments/compare_closeup_bakes.py` must still pass at the end.
- Nothing is uploaded or deployed. Uploading tiles and deploying the site each wait for the user's explicit request.
- Keep at least 15 GB of disk free. A cutter or bake that would go under stops and reports; nothing outside this plan's own outputs is deleted to make room without the user's say.
- Constants, exact: `QUANT_M = 0.25`; ground value = round(height / 0.25) − 12000 as int16, `SEA_VALUE = −32768`; `LOW_WATER_M = 0.5`; `LAND_FRAC = 0.5`; `LAND_MIN_M = 0.01`; `SEA_CEILING_M = −1.0`; `DEPTH_FILL_CELLS = 64`; chunk side 256; map height file `MAP_HEIGHT_OFFSET = −576.0`, `MAP_HEIGHT_STEP = 1/64`; `BAKE_VERSION = 15`.
- Mask classes (Copernicus WBM): 0 land, 1 ocean, 2 lake, 3 river.
- Tests: `uv run --with pytest pytest tests/ -q` and `cd viewer && node --test "tests/*.test.mjs"`. Lint: `uvx ruff check <file> --line-length 140`. Bakes: `uv run --extra diffusion python …`.
- Stage files by explicit path. End each commit message with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Push after each task's commit.
- Two gates stop the work and report to the user: Task 10 (the sea rule against the spike) if it fails, and Task 12 (before the full re-bake) always.

## Review Focus

1. **A neighbour tile with a different column count** (Copernicus tiles narrow at 50°, 60°, 70°, 80° and 85° latitude): an estuary crossing that line must still be followed. Test in Task 1.
2. **Positions either side of 180°**: the same point reached from the west tile and the east tile gives the same height and the same land answer. Test in Task 5.
3. **A ground tile that was never cut** must raise, never read as open sea (a half-finished cut would otherwise drown a continent). Test in Task 5.
4. **Heights outside the old ±8,191.75 m range and land below zero** (Everest 8,848.75 m, the Dead Sea shore −430.25 m) round-trip through a ground chunk exactly. Test in Task 2.
5. **A tile whose land is all below sea level** (the Caspian shore) is baked, not dropped as open sea. Test in Task 7.

---

### Task 1: The sea rule

**Files:**
- Create: `experiments/earth_sea.py`
- Test: `tests/test_earth_sea.py`

**Interfaces:**
- Produces:
  - `water_classes(heights_q: np.ndarray, mask: np.ndarray | None) -> tuple[np.ndarray, np.ndarray]`: `(ocean, low)` booleans. `ocean` is `mask == 1`, or `heights_q == 0` when `mask` is None. `low` is `(mask >= 2) & (heights_q <= LOW_WATER_M)`, all False when `mask` is None.
  - `prepared_sea(block: dict[tuple[int, int], tuple[np.ndarray, np.ndarray] | None]) -> np.ndarray`: the centre tile's sea (bool, the centre's shape). Keys are `(d_row, d_col)` in −1..1, `(0, 0)` the centre, `d_row = −1` the tile to the north. A value is that tile's `(ocean, low)`; `None` means no tile there (all ocean); an absent key means beyond the pole (no water).
  - `LOW_WATER_M = 0.5`

- [ ] **Step 1: Write the failing tests**

```python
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
```

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_earth_sea.py -q`
Expected: FAIL, `No module named 'earth_sea'`.

- [ ] **Step 3: Implement `water_classes` and `prepared_sea` in `experiments/earth_sea.py`**

Lay the nine tiles out on one 3H × 3W grid in the centre's pixel size. A neighbour of another shape is resampled to H × W by nearest pixel (row `floor((i + 0.5) * h / H)`, column likewise). Label `ocean | low` with 8-connectivity (`scipy.ndimage.label`, `np.ones((3, 3))`); a group is sea when it holds an ocean pixel. Return the centre's H × W.

- [ ] **Step 4: Run the tests**

Run: `uv run --with pytest pytest tests/test_earth_sea.py -q`
Expected: 7 passed.

- [ ] **Step 5: Commit**

```bash
uvx ruff check experiments/earth_sea.py tests/test_earth_sea.py --line-length 140
git add experiments/earth_sea.py tests/test_earth_sea.py
git commit -m "Single source: the sea rule, per source pixel (terragrok-bsa)"
git push
```

---

### Task 2: Ground chunks and their cutter

**Files:**
- Create: `experiments/ground_pieces.py`
- Test: `tests/test_ground_pieces.py`

**Interfaces:**
- Consumes: `earth_sea.water_classes`, `earth_sea.prepared_sea`; `earth_copernicus.quantised`, `earth_copernicus.copernicus90_tile`, `earth_copernicus.COP90_DIR`; `earth_dateline.copernicus_tile`, `earth_dateline.copernicus_name`, `earth_dateline._fetch`, `earth_dateline.COPERNICUS_DIR`; `closeup_pieces.gzip_piece`, `closeup_pieces.floors_to_rects`, `closeup_pieces.MIN_FREE_BYTES`, `closeup_pieces.PIECE_EXT`.
- Produces:
  - `GROUND_FOLDERS = {"90": "ground90", "30": "ground30"}`, `OFFSET_Q = 12000`, `SEA_VALUE = -32768`, `CHUNK = 256`
  - `pack_ground_chunk(heights_q: np.ndarray, sea: np.ndarray) -> bytes | None` (None when every pixel is sea; `ValueError` for a land height that is not a multiple of 0.25 m within −5,191.75..11,191.75)
  - `unpack_ground_chunk(blob: bytes, h: int, w: int) -> tuple[np.ndarray, np.ndarray]`: `(heights float32 with sea as 0.0, sea bool)`
  - `source_tile(which: str, la: int, lo: int) -> tuple[np.ndarray, np.ndarray | None, Affine] | None`: quantised heights, the mask (None when the tile has no mask file), the transform; None where there is no tile
  - `tile_sea(which: str, la: int, lo: int, source=source_tile) -> np.ndarray`
  - `known_tiles(which: str) -> set[tuple[int, int]]`: from the bucket's `tileList.txt`, cached in `COP90_DIR` (or `COPERNICUS_DIR`)
  - `cut_ground(out_dir: Path, which: str, floors: tuple[int, int, int, int] | None = None, force: bool = False, drop_source: bool = False, source=source_tile, known=None, chunk: int = CHUNK) -> dict`: returns the sub-index it wrote
  - The sub-index, `<out_dir>/ground90/index.json`: `{"chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768, "asked": [[la0, la1, lo0, lo1], ...], "tiles": {<name>: {"shape": [h, w], "transform": [a, b, c, d, e, f], "chunks": [k, ...], "bytes": [...]}}}`. `name` is the GLO-90 tile name (`…_COG_30_…`). Chunk k = chunkRow × ceil(w / chunk) + chunkCol; a chunk not listed is all sea. Files: `<out_dir>/ground90/<name>/<chunkRow>_<chunkCol>.binz`.
  - Command line: `uv run --extra diffusion python experiments/ground_pieces.py --out out/closeup_pieces --set 90 [--floors LA0,LA1,LO0,LO1] [--drop-source] [--force]`

Rules the cutter follows:
- The mask's address is `https://copernicus-dem-{30|90}m.s3.amazonaws.com/{DEM}/AUXFILES/{WBM}.tif`, with `WBM` the DEM name with `_DEM` replaced by `_WBM`; cached under `<source cache>/wbm/`. A mask whose shape differs from its ground raises.
- Longitude neighbours wrap at ±180. A latitude floor above 89 or below −90 has no key in the block.
- A floor not in `known` gets the entry `{"missing": true}` with no request made.
- Resumable as `cut_copernicus` is: one entry file per tile in `<folder>/.entries/`, written after its chunks; the sub-index is rebuilt from all entries at the end; `asked` is every floor with an entry.
- Rows are cut from north to south. With `drop_source`, when a latitude row is finished the cached ground and mask files of the row above it are deleted.
- It stops with a message when free disk is under `MIN_FREE_BYTES`.
- It never writes `<out_dir>/index.json`.

- [ ] **Step 1: Write the failing tests**

```python
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import ground_pieces as gp


def test_chunk_round_trip_keeps_extremes_and_sea():
    h = np.array([[8848.75, -430.25, 0.0], [11191.75, -5191.75, 12.5]], dtype=np.float32)
    sea = np.array([[False, False, True], [False, False, False]])
    back_h, back_sea = gp.unpack_ground_chunk(gp.pack_ground_chunk(h, sea), 2, 3)
    assert np.array_equal(back_sea, sea)
    assert np.array_equal(back_h[~sea], h[~sea]) and back_h[0, 2] == 0.0


def test_all_sea_chunk_is_not_written_and_land_at_zero_is():
    z = np.zeros((2, 2), dtype=np.float32)
    assert gp.pack_ground_chunk(z, np.ones((2, 2), dtype=bool)) is None
    assert gp.pack_ground_chunk(z, np.zeros((2, 2), dtype=bool)) is not None


def test_refuses_a_height_off_the_grid_or_out_of_range():
    no = np.zeros((1, 1), dtype=bool)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[0.1]], dtype=np.float32), no)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[11192.0]], dtype=np.float32), no)


def _source(which, la, lo):
    """An 8 x 8 tile at 10N 20E: ocean in column 0, a low river in row 3 reaching it, land elsewhere."""
    if (la, lo) != (10, 20):
        return None
    h = np.full((8, 8), 100.0, dtype=np.float32)
    mask = np.zeros((8, 8), dtype=np.uint8)
    h[:, 0], mask[:, 0] = 0.0, 1
    h[3, 1:5], mask[3, 1:5] = 0.25, 3
    return h, mask, Affine(1 / 8, 0.0, 20.0, 0.0, -1 / 8, 11.0)


def test_cut_writes_chunks_an_entry_and_the_index(tmp_path):
    known = {(10, 20)}
    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 19, 20), source=_source, known=known, chunk=4)
    name = "Copernicus_DSM_COG_30_N10_00_E020_00_DEM"
    assert set(sub["tiles"]) == {name}
    assert sub["asked"] == [[10, 10, 19, 20]]
    entry = sub["tiles"][name]
    assert entry["shape"] == [8, 8] and entry["chunks"] == [0, 1, 2, 3]
    blob = (tmp_path / "ground90" / name / "0_0.binz").read_bytes()
    h, sea = gp.unpack_ground_chunk(blob, 4, 4)
    assert sea[:, 0].all() and sea[3, 1:4].all() and not sea[0, 1]
    assert h[0, 1] == 100.0
    assert json.loads((tmp_path / "ground90" / "index.json").read_text()) == sub
    assert not (tmp_path / "index.json").exists()


def test_cut_resumes_without_reading_again(tmp_path):
    gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=_source, known={(10, 20)}, chunk=4)

    def boom(*a):
        raise AssertionError("read again")

    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=boom, known={(10, 20)}, chunk=4)
    assert len(sub["tiles"]) == 1
```

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_ground_pieces.py -q`
Expected: FAIL, `No module named 'ground_pieces'`.

- [ ] **Step 3: Implement `experiments/ground_pieces.py`** to the Interfaces and rules above

The chunk bytes are the int16 values little-endian, split into two byte planes (all low bytes, then all high bytes), through `closeup_pieces.gzip_piece`: the layout `pack_copernicus_chunk_i16` uses.

- [ ] **Step 4: Run the tests**

Run: `uv run --with pytest pytest tests/test_ground_pieces.py -q`
Expected: 5 passed.

- [ ] **Step 5: Cut one real tile and look at it**

Run: `uv run --extra diffusion python experiments/ground_pieces.py --out out/closeup_pieces --set 90 --floors 44,44,15,15`
Expected: one line for `Copernicus_DSM_COG_30_N44_00_E015_00_DEM` with its chunk count and size, and `ground90/index.json` listing it. `out/closeup_pieces/index.json` is unchanged (`git status` does not apply: compare its modification time).

- [ ] **Step 6: Commit**

```bash
uvx ruff check experiments/ground_pieces.py tests/test_ground_pieces.py --line-length 140
git add experiments/ground_pieces.py tests/test_ground_pieces.py
git commit -m "Single source: ground chunks with the sea in them, and their cutter (terragrok-bsa)"
git push
```

---

### Task 3: Depth chunks from GEBCO 2026

**Files:**
- Create: `experiments/depth_pieces.py`
- Test: `tests/test_depth_pieces.py`

**Interfaces:**
- Consumes: `closeup_pieces.gzip_piece`, `closeup_pieces.MIN_FREE_BYTES`.
- Produces:
  - `ROWS = 43200`, `COLS = 86400`, `STEP_DEG = 1 / 240`, `CHUNK = 256`, `FILL_CELLS = 64`, `SEA_CEILING_M = -1`, `BAND_ROWS = 2048`
  - `fill_land(z: np.ndarray, reach: int = FILL_CELLS) -> np.ndarray` (int16): every cell above −1 takes the value of its nearest cell at or below −1 (straight-line distance in cells) when that distance is no more than `reach`, else −1. Cells at or below −1 are unchanged.
  - `filled_band(read: Callable[[int, int], np.ndarray], r0: int, r1: int, rows: int = ROWS, cols: int = COLS, reach: int = FILL_CELLS) -> np.ndarray`: rows r0..r1−1 of the filled grid. `read(a, b)` returns raw rows a..b−1, north first, int16, `cols` wide. The band is read with `reach` extra rows each side (clamped at the poles) and `reach` columns wrapped round each end, filled, and cropped, so the result equals filling the whole grid at once.
  - `gebco_reader() -> Callable[[int, int], np.ndarray]`: GEBCO 2026 ice-surface elevation over OPeNDAP at `https://dap.ceda.ac.uk/thredds/dodsC/bodc/gebco/global/gebco_2026/ice_surface_elevation/netcdf/GEBCO_2026.nc`, variable `elevation`. GEBCO's rows run south to north: the reader flips them.
  - `pack_depth_chunk(block: np.ndarray) -> bytes | None` (None when every cell is −1), `unpack_depth_chunk(blob: bytes, h: int, w: int) -> np.ndarray`
  - `cut_depth(out_dir: Path, read=None, bands: range | None = None, rows: int = ROWS, cols: int = COLS, chunk: int = CHUNK, band_rows: int = BAND_ROWS, reach: int = FILL_CELLS) -> dict`
  - The index, `<out_dir>/depth/index.json`: `{"chunk", "rows", "cols", "west": -180.0, "north": 90.0, "step": 360 / cols, "missing": -1, "bandRows", "bands": [band numbers cut], "chunks": [k, ...], "bytes": [...]}`. Chunk k = chunkRow × ceil(cols / chunk) + chunkCol. Files: `<out_dir>/depth/<chunkRow>_<chunkCol>.binz`, int16 little-endian in two byte planes, gzipped. `band_rows` is a multiple of `chunk`.
  - Command line: `uv run --extra diffusion --with netCDF4 python experiments/depth_pieces.py --out out/closeup_pieces [--bands A,B]` (inclusive band numbers; band b holds rows b × 2048 onward, north first)

Resumable: each finished band writes `<out_dir>/depth/.bands/<b>.json` with its chunk keys and sizes; a band with that file is skipped; the index is rebuilt from all band files.

- [ ] **Step 1: Write the failing tests**

```python
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import depth_pieces as dp


def test_land_takes_the_nearest_sea_within_reach():
    z = np.array([[-50, 10, 20, 30, 40, 50, -9]], dtype=np.int16)
    got = dp.fill_land(z, reach=2)
    assert got.tolist() == [[-50, -50, -50, -1, -9, -9, -9]]


def test_sea_is_left_alone_and_a_cell_at_zero_counts_as_land():
    z = np.array([[-1, -3000, 0]], dtype=np.int16)
    assert dp.fill_land(z, reach=4).tolist() == [[-1, -3000, -3000]]


def _world(rows=16, cols=32, seed=3):
    rng = np.random.default_rng(seed)
    return rng.integers(-40, 30, size=(rows, cols)).astype(np.int16)


def test_a_band_is_filled_as_the_whole_grid_would_be_with_the_wrap():
    """Each land cell takes the value of a nearest sea cell on the whole wrapped grid (any of them,
    where several are equally near), or -1 when none is within reach."""
    raw = _world()
    sea_r, sea_c = np.nonzero(raw <= -1)
    read = lambda a, b: raw[a:b]
    for r0, r1 in ((0, 8), (8, 16), (4, 12)):
        got = dp.filled_band(read, r0, r1, rows=16, cols=32, reach=2)
        for r in range(r0, r1):
            for c in range(32):
                if raw[r, c] <= -1:
                    assert got[r - r0, c] == raw[r, c]
                    continue
                dc = np.abs(sea_c - c)
                d2 = (sea_r - r) ** 2 + np.minimum(dc, 32 - dc) ** 2
                near = d2 == d2.min()
                allowed = set(raw[sea_r[near], sea_c[near]].tolist()) if d2.min() <= 4 else {-1}
                assert int(got[r - r0, c]) in allowed


def test_cut_writes_only_chunks_with_depth_and_resumes(tmp_path):
    raw = np.full((16, 32), 500, dtype=np.int16)
    raw[2, 3] = -80
    ix = dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=16, cols=32, chunk=4, band_rows=8, reach=2)
    assert ix["bands"] == [0, 1] and ix["chunks"] == [0, 1, 8]  # the cell and the cells within 2 of it: (2, 5) and (4, 3) too
    block = dp.unpack_depth_chunk((tmp_path / "depth" / "0_0.binz").read_bytes(), 4, 4)
    assert block[2, 3] == -80 and block[2, 2] == -80 and block[0, 0] == -1

    def boom(a, b):
        raise AssertionError("read again")

    assert dp.cut_depth(tmp_path, read=boom, rows=16, cols=32, chunk=4, band_rows=8, reach=2) == ix
```

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_depth_pieces.py -q`
Expected: FAIL, `No module named 'depth_pieces'`.

- [ ] **Step 3: Implement `experiments/depth_pieces.py`** to the Interfaces above

`fill_land`: `scipy.ndimage.distance_transform_edt(z > -1, return_distances=True, return_indices=True)`.

- [ ] **Step 4: Run the tests**

Run: `uv run --with pytest pytest tests/test_depth_pieces.py -q`
Expected: 4 passed.

- [ ] **Step 5: Cut one real band and check it against the spike's cut-out**

Run: `uv run --extra diffusion --with netCDF4 python experiments/depth_pieces.py --out out/closeup_pieces --bands 5,5`
(Band 5 is rows 10240..12287, latitudes 47.3°N down to 38.8°N: it holds the Adriatic.)
Expected: a line with the band's chunk count and size. Then compare with `out/earth_cache/depth_subsets/gebco_adriatic.npz` (the spike's raw cut-out, key `z`, north first, west edge `lon0`, north edge `lat1`, cell `step`): at every cell of the cut-out that is at or below −1 m and lies in band 5, the chunk value equals the cut-out's. Report the count compared and the count differing (expected 0).

- [ ] **Step 6: Commit**

```bash
uvx ruff check experiments/depth_pieces.py tests/test_depth_pieces.py --line-length 140
git add experiments/depth_pieces.py tests/test_depth_pieces.py
git commit -m "Single source: GEBCO depth chunks, land cells filled from the nearest sea (terragrok-bsa)"
git push
```

---

### Task 4: `box_mean`, shared with the dateline reader

**Files:**
- Modify: `experiments/earth_dateline.py` (`dateline_elevation`, lines 201–267)
- Test: `tests/test_earth_dateline.py` (add one test; the existing ones must pass unchanged)

**Interfaces:**
- Produces: `earth_dateline.box_mean(lon_deg: np.ndarray, lat_deg: np.ndarray, footprint_m: float | np.ndarray, tile_reader: TileReader, det: bool = False) -> np.ndarray` (float64): for each position, the sum of `tile_reader`'s pixels over the box `footprint_m` across, divided by the whole box's area. A missing tile adds nothing. This is the body of `dateline_elevation` up to and including `mean = total / (4.0 * half_lat * half_lon)`, moved without changing one operation or its order; `dateline_elevation` calls it.

- [ ] **Step 1: Write the failing test** (append to `tests/test_earth_dateline.py`, using that file's existing `_transform` helper for a 1° tile)

```python
def test_box_mean_of_ones_is_the_share_of_the_box_with_a_tile():
    def reader(la, lo):
        return (np.ones((3600, 3600), dtype=np.float32), _transform(la, lo)) if (la, lo) == (10, 20) else None

    lon = np.array([20.5, 20.0 - 0.5 / 3600, 25.0])
    lat = np.array([10.5, 10.5, 10.5])
    got = edl.box_mean(lon, lat, 900.0, reader)
    np.testing.assert_allclose(got, [1.0, 0.5, 0.0], atol=1e-6)
```

(If that file's helper has another name or pixel convention, use it as it is: the tile's west edge is at `lon_floor − half a pixel`, so the middle position's box is half inside.)

- [ ] **Step 2: Run it to see it fail**

Run: `uv run --with pytest pytest tests/test_earth_dateline.py -q`
Expected: FAIL, `module 'earth_dateline' has no attribute 'box_mean'`.

- [ ] **Step 3: Move the averaging into `box_mean`**

- [ ] **Step 4: Run the dateline and Copernicus tests, and the close-up parity**

Run: `uv run --with pytest pytest tests/test_earth_dateline.py tests/test_earth_copernicus.py -q`
Expected: all pass.
Run: `uv run --extra diffusion python experiments/compare_closeup_bakes.py`
Expected: its usual "identical" result (the function's numbers are unchanged).

- [ ] **Step 5: Commit**

```bash
uvx ruff check experiments/earth_dateline.py --line-length 140
git add experiments/earth_dateline.py tests/test_earth_dateline.py
git commit -m "earth_dateline: box_mean, the footprint average on its own (terragrok-bsa)"
git push
```

---

### Task 5: The reader

**Files:**
- Create: `experiments/earth_source.py`
- Test: `tests/test_earth_source.py`

**Interfaces:**
- Consumes: `earth_dateline.box_mean`, `earth_dateline.copernicus_name`; `ground_pieces.unpack_ground_chunk`, `ground_pieces.cut_ground`, `ground_pieces.GROUND_FOLDERS`; `depth_pieces.unpack_depth_chunk`, `depth_pieces.cut_depth`; `paths.OUT_DIR`.
- Produces:
  - `PIECES_DIR = OUT_DIR / "closeup_pieces"`, `LAND_FRAC = 0.5`, `LAND_MIN_M = 0.01`, `SEA_CEILING_M = -1.0`
  - `class MissingGround(RuntimeError)`
  - `class GroundSet`: `GroundSet(folder: Path)`; `.tiles -> dict` (the sub-index's `tiles`); `.tile(la: int, lo: int) -> tuple[np.ndarray, np.ndarray, Affine] | None`: `(heights float32 with sea as 0.0, sea float32 0/1, transform)`, read-only, cached (16 tiles); None for a floor in `asked` with no tile; `MissingGround` for a floor outside `asked` or a folder with no index.
  - `class DepthSet`: `DepthSet(folder: Path)`; `.at(lon_deg: np.ndarray, lat_deg: np.ndarray) -> np.ndarray` (float64): the four cells round the point, weighted `(v00 * (1 − fx) + v01 * fx) * (1 − fy) + (v10 * (1 − fx) + v11 * fx) * fy` with `x = (lon + 180) / step − 0.5` (columns wrap) and `y = (90 − lat) / step − 0.5` (rows clamp); a chunk not written is all −1; `MissingGround` for a row in a band that was not cut. Not capped here.
  - `sample(lon_deg: np.ndarray, lat_deg: np.ndarray, footprint_m: float | np.ndarray, ground: GroundSet, depth: DepthSet, det: bool = False) -> tuple[np.ndarray, np.ndarray]`: `(elev float32, land bool)` for flat arrays of positions.
  - `ground(which: str = "90") -> GroundSet`, `depth() -> DepthSet`: the sets under `PIECES_DIR`, made once.
  - `lake_is_inland(lake: int) -> bool` (Task 6 adds it).

`sample`'s rule, in this order:
1. `cover`, `hsum`, `seaf` = `box_mean` of three readers over the same tiles: ones, the heights, the sea.
2. `sea = (seaf + (1 − cover)) >= LAND_FRAC`.
3. `height = hsum / cover` where `cover > 1e-9`, else 0. Where `0 <= height < LAND_MIN_M`, it is `LAND_MIN_M`.
4. `elev = where(sea, minimum(depth.at(lon, lat), SEA_CEILING_M), height)`; `land = ~sea`.

- [ ] **Step 1: Write the failing tests**

```python
import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import depth_pieces as dp
import earth_source as src
import ground_pieces as gp

N = 8  # pixels a degree in these tiles
M_PER_DEG = 111_320.0


def _tile(h_value, sea_cols):
    h = np.full((N, N), h_value, dtype=np.float32)
    mask = np.zeros((N, N), dtype=np.uint8)
    h[:, sea_cols], mask[:, sea_cols] = 0.0, 1
    return h, mask


def _sets(tmp_path, tiles, floors, depth_m=-200):
    def source(which, la, lo):
        if (la, lo) not in tiles:
            return None
        h, mask = tiles[(la, lo)]
        return h, mask, Affine(1 / N, 0.0, float(lo), 0.0, -1 / N, float(la + 1))

    gp.cut_ground(tmp_path, "90", floors=floors, source=source, known=set(tiles), chunk=4)
    raw = np.full((180 * 4, 360 * 4), depth_m, dtype=np.int16)  # a quarter-degree world
    dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=180 * 4, cols=360 * 4, chunk=16, band_rows=64, reach=2)
    return src.GroundSet(tmp_path / "ground90"), src.DepthSet(tmp_path / "depth")


def test_land_keeps_its_height_and_sea_takes_the_depth(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 20, 20))
    lon = np.array([20.75, 20.25])
    lat = np.array([10.5, 10.5])
    elev, land = src.sample(lon, lat, M_PER_DEG / N, g, d)
    assert land.tolist() == [True, False]
    assert elev[0] == pytest.approx(100.0) and elev[1] == pytest.approx(-200.0)


def test_a_pixel_is_sea_when_most_of_it_is(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 20, 20))
    lon = np.array([20.49, 20.51])  # the box straddles the shore at 20.5, a little more on one side
    elev, land = src.sample(lon, np.array([10.5, 10.5]), M_PER_DEG / N, g, d)
    assert land.tolist() == [False, True]
    assert elev[0] == pytest.approx(-200.0) and 0.0 < elev[1] < 100.0  # the land pixel averages in the sea's 0 m


def test_no_tile_is_open_sea(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 19, 20))
    elev, land = src.sample(np.array([19.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert not land[0] and elev[0] == pytest.approx(-200.0)


def test_land_below_sea_level_stays_land(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(-430.25, slice(0, 0))}, (10, 10, 20, 20))
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert land[0] and elev[0] == pytest.approx(-430.25)


def test_land_at_zero_is_lifted_clear_of_the_water(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(0.0, slice(0, 0))}, (10, 10, 20, 20))
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert land[0] and elev[0] == pytest.approx(src.LAND_MIN_M)


def test_the_sea_is_never_shallower_than_the_ceiling(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 8))}, (10, 10, 20, 20), depth_m=500)
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert not land[0] and elev[0] == pytest.approx(src.SEA_CEILING_M)


def test_the_same_point_from_either_side_of_180(tmp_path):
    tiles = {(10, 179): _tile(50.0, slice(0, 0)), (10, -180): _tile(70.0, slice(4, 8))}
    g, d = _sets(tmp_path, tiles, (10, 10, 179, -180))
    lat = np.array([10.5])
    a = src.sample(np.array([180.0]), lat, 2 * M_PER_DEG / N, g, d)
    b = src.sample(np.array([-180.0]), lat, 2 * M_PER_DEG / N, g, d)
    assert a[1][0] and b[1][0] and a[0][0] == b[0][0] == pytest.approx(60.0)


def test_ground_that_was_never_cut_raises(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 20, 20))
    with pytest.raises(src.MissingGround):
        src.sample(np.array([40.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    with pytest.raises(src.MissingGround):
        src.GroundSet(tmp_path / "ground30").tile(10, 20)
```

(`floors=(10, 10, 179, -180)` wraps through 180, as `closeup_pieces`' rectangles do: Task 2's cutter must accept it.)

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_earth_source.py -q`
Expected: FAIL, `No module named 'earth_source'`.

- [ ] **Step 3: Implement `experiments/earth_source.py`** to the Interfaces and rule above

- [ ] **Step 4: Run the tests**

Run: `uv run --with pytest pytest tests/test_earth_source.py tests/test_ground_pieces.py tests/test_depth_pieces.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
uvx ruff check experiments/earth_source.py tests/test_earth_source.py --line-length 140
git add experiments/earth_source.py tests/test_earth_source.py
git commit -m "Single source: the reader of prepared ground and depth (terragrok-bsa)"
git push
```

---

### Task 6: Lakes at or below sea level ask the new ground

**Files:**
- Modify: `experiments/earth_source.py` (add `lake_is_inland`)
- Modify: `experiments/earth_hydro.py` (`real_lakes`, lines 374–431)
- Test: `tests/test_earth_source.py`, `tests/test_earth_lake_width.py` or wherever `real_lakes` is called in tests (update the call)

**Interfaces:**
- Produces:
  - `earth_source.point_is_sea(lon: float, lat: float, ground: GroundSet) -> bool`: the sea flag of the source pixel holding the point (no averaging); True where there is no tile.
  - `earth_source.lake_is_inland(lake: int) -> bool`: `not point_is_sea(...)` at the first vertex of lake `lake`'s shore ring (`earth_hydro.load_lakes()`: the first ring whose `ring_lake` is `lake`), on `ground("90")`, cached per lake.
  - `earth_hydro.real_lakes(..., inland_lake: Callable[[int], bool])`: a new required keyword. The line `if real_level <= 0.0 and lake_dry_weight(lake) >= 0.5:` becomes `if real_level <= 0.0 and inland_lake(lake):`, and the import of `earth_ocean.lake_dry_weight` goes.

- [ ] **Step 1: Write the failing test** (append to `tests/test_earth_source.py`)

```python
def test_point_is_sea_reads_the_one_pixel(tmp_path):
    g, _ = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 19, 20))
    assert src.point_is_sea(20.1, 10.5, g) and not src.point_is_sea(20.9, 10.5, g)
    assert src.point_is_sea(19.5, 10.5, g)  # no tile there
```

- [ ] **Step 2: Run it to see it fail**

Run: `uv run --with pytest pytest tests/test_earth_source.py -q`
Expected: FAIL, no attribute `point_is_sea`.

- [ ] **Step 3: Implement `point_is_sea` and `lake_is_inland`; change `real_lakes`**

- [ ] **Step 4: Update the callers of `real_lakes`**

`experiments/earth_bake.py` passes `inland_lake=earth_source.lake_is_inland`. Any test that calls `earth_hydro.real_lakes` passes `inland_lake=lambda lake: False` (find them with `grep -rn "real_lakes(" tests experiments`; `earth_closeup.real_lakes` is a different function and is not touched).

- [ ] **Step 5: Run the tests**

Run: `uv run --with pytest pytest tests/ -q`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
uvx ruff check experiments/earth_source.py experiments/earth_hydro.py --line-length 140
git add experiments/earth_source.py experiments/earth_hydro.py experiments/earth_bake.py tests/test_earth_source.py
git add <each test file changed in step 4>
git commit -m "Lakes at or below sea level: inland by the new ground, not the dry-basin table (terragrok-bsa)"
git push
```

---

### Task 7: The map bake reads the new source

**Files:**
- Modify: `experiments/earth_bake.py`
- Modify: `tests/test_earth_grid.py` (lines 404–418), `tests/test_earth_bake_relief.py` (lines 16–30), `tests/test_earth_ice.py` (lines 398–403)
- Test: `tests/test_earth_bake_source.py` (new)

**Interfaces:**
- Consumes: `earth_source.sample`, `earth_source.ground`, `earth_source.depth`, `earth_source.lake_is_inland`; `earth_ice.apply_ice`, `IceSample`.
- Produces, in `earth_bake`:
  - `BAKE_VERSION = 15`, `MAP_HEIGHT_OFFSET = -576.0`, `MAP_HEIGHT_STEP = 1.0 / 64.0`
  - `read_ground(gi: int, gj: int, n: int = TILE_PX, margin: int = MARGIN_PX) -> tuple[np.ndarray, np.ndarray]`: `(elev_m float32, land bool)` on the padded tile, from `earth_source.sample` with the `lons`, `lats` and per-row `footprint` that `read_elevation` computes today (its last five lines).
  - `final_land(land: np.ndarray, ice: IceSample | None, ice_land: np.ndarray | None) -> np.ndarray`: `land` where there is no ice answer; else `(land & ~(ice.ocean >= 0.5)) | ice_land`.
  - `to_world_heights(elev_m: np.ndarray, land: np.ndarray, relief: np.ndarray | None = None) -> np.ndarray`: land is `elev_m * V_SCALE` (times `relief` where given); sea is `minimum(elev_m * 0.05, -SEA_MIN_DEPTH)`, with no lower stop.
  - `candidate_tiles(ground_tiles: Iterable[str]) -> np.ndarray`: GRID × GRID booleans `[gj, gi]`, True where the tile's lon/lat bounds (`closeup_pieces.tile_lonlat_bounds`) overlap the 1° square of any named ground tile.
  - `bake_tile(gi, gj, n, worlds_dir)`, `write_manifest(worlds_dir)`: signatures unchanged.
  - Command line: a new `--worlds DIR` (default `VIEWER_WORLDS_DIR`) used by every mode, `_is_baked` and `bake_all` included.

Changes inside `bake_tile`, in order:
1. `elev_m, src_land = read_ground(gi, gj, n, margin)`; `dry_weight` is no longer called.
2. After `apply_ice`: `land = final_land(src_land, ice, ice_land)`.
3. The open-sea test is `not land[core, core].any()`.
4. `elev = to_world_heights(elev_m, land, relief=relief)`.
5. `real_lakes(..., inland_lake=earth_source.lake_is_inland)`.
6. `inland = np.ascontiguousarray((land & (elev_m < 0.0))[crop, crop])`; it is passed to `seeded_lakes` and stamped with `INLAND_MASK` as today, and is None when empty.
7. Heights are written with `pack_heights(carved, MAP_HEIGHT_OFFSET, MAP_HEIGHT_STEP)`, and the meta's `packed` names those two.

Elsewhere in `earth_bake.py`:
- `bake_all` takes its tiles from `candidate_tiles(earth_source.ground("90").tiles) | ice_tiles(margin_px=0, land_only=True)` and logs open-sea results to `CACHE_DIR / "sea_tiles_v15.json"`. `--drop-cache` is accepted and does nothing.
- `write_overview` samples `earth_source.sample` at its 4096 × 4096 cell centres (footprint: the cell's own width in metres at its latitude) in place of the Terrarium mosaic, and no longer calls `dry_weight`: where `land` is True and the height is at or below 0, it draws 1.0, as it does for dry basins today.
- `read_elevation`, `sea_level_water`, `fill_source_pits`, `coarse_on_mosaic`, `area_boxes`, `land_tiles`, `dry_basin_tiles`, `_terrarium_tile` and `upgrade_touched` stay as they are (`earth_closeup.py` imports some of them; they go in stage 3).

- [ ] **Step 1: Write the failing tests** (`tests/test_earth_bake_source.py`)

```python
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb  # noqa: E402


def test_the_sea_floor_has_no_stop_and_starts_clear_of_the_surface():
    elev_m = np.array([[-10935.0, -1100.0, -1.0, 250.0]], dtype=np.float32)
    land = np.array([[False, False, False, True]])
    got = eb.to_world_heights(elev_m, land)
    np.testing.assert_allclose(got, [[-546.75, -55.0, -eb.SEA_MIN_DEPTH, 250.0 * eb.V_SCALE]], rtol=1e-6)


def test_land_below_sea_level_is_land_at_land_scale():
    elev_m = np.array([[-430.0, -430.0]], dtype=np.float32)
    got = eb.to_world_heights(elev_m, np.array([[True, False]]))
    assert np.isclose(got[0, 0], -430.0 * eb.V_SCALE) and np.isclose(got[0, 1], -21.5)


def test_a_tile_of_land_all_below_sea_level_has_land():
    land = np.ones((4, 4), dtype=bool)
    assert eb.final_land(land, None, None).all()


def test_bedmachine_ocean_overrules_source_land_and_its_land_is_added():
    land = np.array([[True, True, False]])
    ice = SimpleNamespace(ocean=np.array([[0.9, 0.1, 0.0]]))
    ice_land = np.array([[False, False, True]])
    assert eb.final_land(land, ice, ice_land).tolist() == [[False, True, True]]


def test_the_height_file_holds_the_deepest_trench_and_the_highest_ice():
    floor = eb.MAP_HEIGHT_OFFSET
    ceiling = eb.MAP_HEIGHT_OFFSET + 65535 * eb.MAP_HEIGHT_STEP
    assert -10935.0 * 0.05 > floor and ceiling > 447.9


def test_candidate_tiles_marks_the_tiles_over_a_ground_tile():
    got = eb.candidate_tiles(["Copernicus_DSM_COG_30_N44_00_E015_00_DEM"])
    assert got[29, 43] and got.sum() <= 4  # the Adriatic tile, and at most its neighbours across an edge
```

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_earth_bake_source.py -q`
Expected: FAIL (`to_world_heights() takes …`, no attribute `final_land`).

- [ ] **Step 3: Make the changes listed above in `experiments/earth_bake.py`**

- [ ] **Step 4: Update the three older tests to the new `to_world_heights`**

- `tests/test_earth_grid.py` lines 404–418: the test of dry-basin weights becomes a test that `to_world_heights(elev, land)` scales land (also below zero) by `V_SCALE` and sea by 0.05.
- `tests/test_earth_bake_relief.py` lines 16–30: pass `land = elev_m >= 0.0` in the first test; in the second, pass `land=extra` in place of `extra_land=extra`.
- `tests/test_earth_ice.py` lines 398–403: the ceiling is `eb.MAP_HEIGHT_OFFSET + 65535 * eb.MAP_HEIGHT_STEP`.

- [ ] **Step 5: Run every test**

Run: `uv run --with pytest pytest tests/ -q`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
uvx ruff check experiments/earth_bake.py tests/test_earth_bake_source.py --line-length 140
git add experiments/earth_bake.py tests/test_earth_bake_source.py tests/test_earth_grid.py tests/test_earth_bake_relief.py tests/test_earth_ice.py
git commit -m "Earth map bake: ground, sea and depth from the prepared sets; the true sea floor (terragrok-bsa)"
git push
```

---

### Task 8: A checker for baked tiles

**Files:**
- Modify: `experiments/tile_pack.py` (`unpack_heights`)
- Create: `experiments/check_tiles.py`
- Test: `tests/test_check_tiles.py`, `tests/test_tile_pack.py` (one test added)

**Interfaces:**
- Produces:
  - `tile_pack.unpack_heights(data: bytes, n: int, offset: float = HEIGHT_OFFSET, step: float = HEIGHT_STEP) -> np.ndarray` (the defaults keep every existing caller's result).
  - `check_tiles.load(worlds: Path, tile_id: str) -> tuple[np.ndarray, np.ndarray, dict]`: heights decoded with the tile's own `packed` offset and step, the masks (n × n × 4), the meta.
  - `check_tiles.is_land(heights: np.ndarray, masks: np.ndarray) -> np.ndarray`: `(heights > 0) | (masks[..., 1] >= 32)`.
  - `check_tiles.land_share(worlds: Path, tile_id: str) -> float`
  - `check_tiles.edge_diff(a_h, a_land, b_h, b_land) -> tuple[float, int]`: for two 1-D edges, the largest height difference and the count of land/sea disagreements.
  - `check_tiles.edges(worlds: Path) -> list[dict]`: for every pair of baked tiles that share an edge (east neighbour wraps at the grid's width), `{"a", "b", "maxDiff", "flips"}`.
  - Command line: `uv run --extra diffusion python experiments/check_tiles.py --worlds DIR [--share ID ...] [--edges]`. `--edges` prints the pairs checked, the worst difference and the total flips, and exits 1 if any pair has a flip or a difference above `1/64`.

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_check_tiles.py
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import check_tiles as ct


def test_inland_ground_below_zero_counts_as_land():
    h = np.array([[5.0, -3.0, -3.0]], dtype=np.float32)
    masks = np.zeros((1, 3, 4), dtype=np.uint8)
    masks[0, 2, 1] = 32
    assert ct.is_land(h, masks).tolist() == [[True, False, True]]


def test_edge_diff_counts_flips_and_the_largest_step():
    a_h, b_h = np.array([1.0, -4.0, 2.0]), np.array([1.0, -4.5, -2.0])
    a_land, b_land = np.array([True, False, True]), np.array([True, False, False])
    assert ct.edge_diff(a_h, a_land, b_h, b_land) == (4.0, 1)
```

```python
# appended to tests/test_tile_pack.py
def test_unpack_with_the_offset_and_step_it_was_packed_with():
    h = np.array([[-546.75, 0.0], [12.5, 440.0]], dtype=np.float32)
    back = unpack_heights(pack_heights(h, -576.0, 1.0 / 64.0), 2, -576.0, 1.0 / 64.0)
    assert np.abs(back - h).max() <= 1.0 / 128.0
```

- [ ] **Step 2: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_check_tiles.py tests/test_tile_pack.py -q`
Expected: FAIL (`No module named 'check_tiles'`; `unpack_heights() takes 2 positional arguments`).

- [ ] **Step 3: Implement both**

- [ ] **Step 4: Run the tests**

Run: `uv run --with pytest pytest tests/test_check_tiles.py tests/test_tile_pack.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
uvx ruff check experiments/check_tiles.py experiments/tile_pack.py tests/test_check_tiles.py --line-length 140
git add experiments/check_tiles.py experiments/tile_pack.py tests/test_check_tiles.py tests/test_tile_pack.py
git commit -m "check_tiles: land share and shared-edge agreement of baked tiles (terragrok-bsa)"
git push
```

---

### Task 9: The depth readout's zone name

**Files:**
- Create: `viewer/src/zones.js`
- Modify: `viewer/src/main.js` (the line `if (elev <= 0.5 && m.lake <= NOT_SEA_MASK) zone = 'Ocean Shallows';`, near line 2748)
- Test: `viewer/tests/zones.test.mjs`

**Interfaces:**
- Produces: `seaZone(elevWorld: number) -> string`: `'Ocean Shallows'` down to −10 world metres (200 m of water on an Earth tile, the edge of the shelf), `'Deep Ocean'` below it. `DEEP_OCEAN_BELOW = -10`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { seaZone } from '../src/zones.js';

test('the sea is shallows down to the shelf edge and deep ocean below', () => {
  assert.equal(seaZone(0.3), 'Ocean Shallows');
  assert.equal(seaZone(-10), 'Ocean Shallows');
  assert.equal(seaZone(-10.01), 'Deep Ocean');
  assert.equal(seaZone(-186), 'Deep Ocean');
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd viewer && node --test tests/zones.test.mjs`
Expected: FAIL, cannot find module `../src/zones.js`.

- [ ] **Step 3: Implement `seaZone` and use it in `main.js`**

The line becomes `if (elev <= 0.5 && m.lake <= NOT_SEA_MASK) zone = seaZone(elev);`.

- [ ] **Step 4: Run the viewer tests**

Run: `cd viewer && node --test "tests/*.test.mjs"`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add viewer/src/zones.js viewer/src/main.js viewer/tests/zones.test.mjs
git commit -m "Viewer: deep water reads Deep Ocean, not Ocean Shallows (terragrok-bsa)"
git push
```

---

### Task 10: Gate. The per-pixel sea rule against the spike

Nothing is committed in this task except a note on the bead. All output goes to a scratch folder outside the repository (called `SCRATCH` below).

**Interfaces:**
- Consumes: the cutters (Tasks 2, 3), `earth_bake.py --tile … --worlds` (Task 7), `check_tiles.py --share` (Task 8).

- [ ] **Step 1: Cut the depth bands and the ground for Europe**

Run: `uv run --extra diffusion --with netCDF4 python experiments/depth_pieces.py --out out/closeup_pieces --bands 2,6`
(Rows 4096..14335: 72.9°N down to 30.3°N.)
Run: `uv run --extra diffusion python experiments/ground_pieces.py --out out/closeup_pieces --set 90 --floors 36,72,-2,52`
Expected: both finish; the ground cut reports about 1,500 tiles. Free disk stays above 15 GB.

- [ ] **Step 2: Bake the three tiles**

Run, for each of `49,20` `43,29` `41,22`: `uv run --extra diffusion python experiments/earth_bake.py --tile <gi,gj> --force --worlds SCRATCH/gate`
Expected: three lines ending in river and lake counts. If one raises `MissingGround`, widen the floors or bands in step 1 by what it names and run it again.

- [ ] **Step 3: Compare the land shares with the spike's**

Run: `uv run --extra diffusion python experiments/check_tiles.py --worlds SCRATCH/gate --share earth_x49_y20 earth_x43_y29 earth_x41_y22`

| Tile | Spike | Passes within |
|---|---|---|
| `earth_x49_y20` (Kanin) | 0.8740 | 0.8720–0.8760 |
| `earth_x43_y29` (Adriatic) | 0.4235 | 0.4215–0.4255 |
| `earth_x41_y22` (Sognefjord) | 0.7868 | 0.7848–0.7888 |

For information, the spike's counts: Kanin 79 rivers and 77 lakes; Adriatic 87 and 40; Sognefjord 654 and 360.

- [ ] **Step 4: Look at Kanin**

Render `earth_x49_y20` (heights shaded, sea by depth, rivers and lakes from the masks) and look at the Mezen estuary, the long inlet on the tile's east side: it is sea from the coast to where the river's line begins, with no dry gap between them.

- [ ] **Step 5: Decide**

- All three shares in range and the estuary is sea: record the three numbers on the bead (`bd update terragrok-bsa --append-notes "…"`) and go on to Task 11.
- Otherwise: **stop.** Record what was found on the bead and report to the user with the numbers and the render. Do not change the rule.

---

### Task 11: Cut the whole world's depth and 90 m ground

Long-running (hours; about 65 GB is streamed). Nothing is committed except a bead note.

- [ ] **Step 1: Depth, every band**

Run in the background: `uv run --extra diffusion --with netCDF4 python experiments/depth_pieces.py --out out/closeup_pieces`
Expected: 22 bands (21 full and a last short one), about 4 GB in `out/closeup_pieces/depth/`.

- [ ] **Step 2: Look at the filled depth in four places**

For Pag (44.45°N 15.05°E), Sognefjord (61.1°N 6.5°E), Fiji (18°S 178°E) and the Larsen shelf (71°S 61°W), render a 2° × 2° window read through `earth_source.depth().at(...)` on a 15 arc-second grid, beside the same window from the raw GEBCO read. In each, the filled grid has no cell above −1, and along the coasts the shallow rim seen in the raw one is gone.

- [ ] **Step 3: Ground, every tile**

Run in the background: `uv run --extra diffusion python experiments/ground_pieces.py --out out/closeup_pieces --set 90 --drop-source`
Expected: about 26,475 tiles listed in `ground90/index.json`, about 17 GB. If it stops for disk, report to the user with the figures: the old local chunk folders (`out/closeup_pieces/copernicus`, `copernicus90`: about 21 GB, already on R2) and the Terrarium cache (4.6 GB) are theirs to release.

- [ ] **Step 4: Record sizes and times on the bead**

`bd update terragrok-bsa --append-notes "…"` with the two sets' sizes, tile and chunk counts, and how long each cut took.

---

### Task 12: Gate. The checks, the viewer, and the user's go-ahead

Output goes to `SCRATCH/checks`. Nothing is committed except a bead note.

- [ ] **Step 1: Bake the places**

The spike's tiles: `0,44` `79,44` (Fiji, both sides of 180°), `15,31` (Grand Canyon), `25,28` (Nova Scotia), `28,19` (Greenland ice edge), `41,22` (Sognefjord), `41,26` (the polders and the IJsselmeer), `43,29` (Adriatic), `46,33` (Qattara), `49,19` `49,20` (Kanin), `26,62` (Larsen coast). New places, by `--place lat,lon`: the Caspian shore `46.0,49.0`; the Amazon mouth `-0.5,-50.0`; the equator `0.5,32.5` (Lake Victoria's north shore). And three blocks for the edge check: `--tile 49,19 --ring 1`, `--tile 43,29 --ring 1`, `--tile 79,44 --ring 1`.
All with `--force --worlds SCRATCH/checks`.

- [ ] **Step 2: Edges**

Run: `uv run --extra diffusion python experiments/check_tiles.py --worlds SCRATCH/checks --edges`
Expected: every pair with 0 flips and a difference no greater than 1/64; exit 0.

- [ ] **Step 3: Renders, against today's tiles**

For each place, a side-by-side render of today's tile (from the main checkout's `viewer/public/worlds`, read only) and the new one. Look for: the polders dry and the IJsselmeer water; the Caspian shore land with the lake in it; the Amazon's mouth open to the sea with no step at a 1° line; Qattara dry; the fjord deep to its head with no shallow rim; Fiji joined across 180°.

- [ ] **Step 4: In the viewer**

Copy the tiles of four places (Pag's `43,29`, Kanin's `49,20`, the polders' `41,26`, Sognefjord's `41,22`) and Fiji's `79,44` with a manifest (`earth_bake.write_manifest`) into this worktree's `viewer/public/worlds` (those names are git-ignored), start the `viewer` preview, and at each: walk a shore, and look from the isometric view. On the polders, stand on ground below sea level beside the sea and read the zone and the look of the shore. On Fiji: sail a boat out over deep water, and check the minimap and the depth readout (`Deep Ocean` with a depth in the thousands). Check the console for errors. Screenshot each. Then remove the copied tiles and stop the preview.

- [ ] **Step 5: Report and stop**

Record the results on the bead, send the renders and screenshots to the user, and report: what passed, what looks different from today and why, anything unexplained. **Stop here.** The full re-bake overwrites the local tile set and takes most of a day: it starts only on the user's go-ahead.

---

### Task 13: The full re-bake (only after the user's go-ahead)

The target is the main checkout's `viewer/public/worlds` (called `WORLDS` below; give its real path on the command line, never in a committed file). Tiles there are git-ignored. The copy on R2 is untouched by this task.

- [ ] **Step 1: Bake every tile**

Run in the background: `uv run --extra diffusion python experiments/earth_bake.py --all --worlds WORLDS`
Expected: it runs north to south, skips nothing already at version 15, and ends with `finished rows 0..79: N baked this run, 0 failed`. It stops by itself under 15 GB free: if it does, report to the user as in Task 11 step 3, and run it again once there is room (it resumes).

- [ ] **Step 2: Remove what was not re-baked**

List the `earth_x*_y*.json` in `WORLDS` whose `earth.bake` is not 15 (tiles that no longer hold land and were never tried). Report the count and the ids; delete those tiles' files; then `write_manifest`. Close-ups (`earth_closeup_*`) and `earth_closeups.json` are not touched.

- [ ] **Step 3: Edges over the whole planet**

Run: `uv run --extra diffusion python experiments/check_tiles.py --worlds WORLDS --edges`
Expected: 0 flips, no difference above 1/64, exit 0. Any failing pair is reported with its ids, not patched.

- [ ] **Step 4: The overview**

Run: `uv run --extra diffusion python experiments/earth_bake.py --overview --worlds WORLDS`
Expected: `earth_overview.jpg` rewritten; open it and check the polders are land and the coasts match a few tiles.

- [ ] **Step 5: The whole test suite, and the close-up parity**

Run: `uv run --with pytest pytest tests/ -q`, `cd viewer && node --test "tests/*.test.mjs"`, `uv run --extra diffusion python experiments/compare_closeup_bakes.py`
Expected: all pass; the parity result is as before stage 1.

- [ ] **Step 6: Record and report**

On the bead: tile count in the manifest (against 3,544 before), tiles gained and lost, the folder's size (against 14 GB), how long it took. Report to the user. **Uploading the tiles and deploying the site (for Task 9's label) each wait for the user's explicit request.**
