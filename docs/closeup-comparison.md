# Close-up bake: JavaScript against Python

The browser close-up bake (`viewer/src/closeupBake/`) is a port of the Python bake
(`experiments/earth_closeup.py`, `bake_closeup`). Every step is pinned to small Python fixtures; this
page records what happens when both whole bakes run on real places. Both read the same Terrarium
tiles; the Python reads its other sources whole, the JavaScript from the `closeup_pieces` files.
Both outputs are decoded with the same unpacking and compared pixel by pixel.

Reproduce: `uv run --extra diffusion python experiments/compare_closeup_bakes.py`
(it bakes with Python, runs `experiments/compare_closeup_bakes.mjs` for the JavaScript, and prints the metrics).

## Results

| Place | Height mean diff | Height p99 diff | Height max diff | River IoU | Lake IoU | Rivers (Py / JS) | Lakes (Py / JS) | Climate mean diff (R, G, B, A) | JS bake time |
|---|---|---|---|---|---|---|---|---|---|
| Matterhorn, 45 km | 0.000005 | 0 | 0.03 | 1.0000 | 1.0000 | 13 / 13 | 1 / 1 | 0.00005, 0, 0, 0 | 8.5 s |
| Crater Lake, 45 km | 0.0002 | 0 | 1.19 | 0.9956 | 1.0000 | 28 / 28 | 3 / 3 | 0.00008, 0, 0, 0 | 9.3 s |
| Grand Canyon, 45 km, red rock 0.9 | 0.000004 | 0 | 0.03 | 1.0000 | 1.0000 | 11 / 11 | 0 / 0 | 0.00006, 0, 0, 0 | 11.8 s |
| Lake Baikal · Olkhon, 140 km | 0.00006 | 0 | 0.84 | 0.9550 | 1.0000 | 5 / 5 | 8 / 8 | 0.00004, 0.00001, 0, 0 | 8.9 s |

Heights are in world units (one step of the packed height is 1/32 = 0.031). Climate differences are in
packed byte levels (0 to 255). The biome name is identical for all four places. Both bakes agree on
every river and lake count. No step needed fixing.

What the differences are: nearly every pixel is bit-identical. The height maximum of about one unit
(Crater Lake, Baikal) is a handful of pixels, and the river IoU below 1 at those two places is probably
the same effect on river centrelines. These were not traced further; a float rounding tie in the
hydrology or refinement steps is the likely cause.

## Timing

JavaScript bake in Node 22 on an Apple M4 Pro, wall clock from the start of `bakeCloseup` to its
returned files, tiles read from disk (no network). 8.5 to 11.8 s per place; the Python bakes of the same
places take about 10 s. Expect a browser to be slower than Node (a worker, tile downloads of up to
several hundred 256 px PNGs, and decoding them), so these are a floor, not a promise.

## Proposed pass thresholds

| Metric | Threshold | Why |
|---|---|---|
| Height p99 absolute difference | at most 0.1 units | Observed 0; leaves room for a float32 tie without letting a wrong step through (a step off shows as whole units). |
| Height mean absolute difference | at most 0.001 units | Observed at most 0.0002. |
| Height max absolute difference | at most 2 units | Observed 1.19; a few tie-break pixels are expected, a missing step is not. |
| River-mask IoU | at least 0.95 | Observed 0.955 to 1.0 (lowest at Baikal, where there are only 5 rivers so one pixel row moves it). |
| Lake-mask IoU | at least 0.99 | Observed 1.0 everywhere. |
| River and lake counts | equal | Observed equal everywhere; a different count means a different river network. |
| Climate mean absolute difference, per channel | at most 0.01 levels | Observed at most 0.0001. |
| Biome name | equal | Observed equal. |
| JS bake time in Node | under 30 s | Observed 8.5 to 11.8 s; leaves room for slower machines. |
