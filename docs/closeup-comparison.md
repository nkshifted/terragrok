# Close-up bake: JavaScript against Python

The browser close-up bake (`viewer/src/closeupBake/`) is a port of the Python bake
(`experiments/earth_closeup.py`, `bake_closeup`). Every step is pinned to small Python fixtures; this
page records what happens when both whole bakes run on four real places. Both read the same Terrarium
tiles; the Python reads its other sources whole, the JavaScript from the `closeup_pieces` files. Both
outputs are decoded with the same unpacking and compared pixel by pixel (2048 x 2048 = 4,194,304 pixels).

Reproduce: `uv run --extra diffusion python experiments/compare_closeup_bakes.py`. It always bakes
Python afresh (`--reuse` keeps an old bake), runs `experiments/compare_closeup_bakes.mjs` for the
JavaScript, and writes `out/compare_closeups/metrics.json`. The places are in
`experiments/compare_closeup_places.json`.

## Results

| Place | River IoU | Lake IoU | Rivers Py / JS | Lakes Py / JS | Python bake | JS bake (Node) |
|---|---|---|---|---|---|---|
| Matterhorn, 45 km | 1.0000 | 1.0000 | 13 / 13 | 1 / 1 | 12.4 s | 9.2 s |
| Crater Lake, 45 km | 0.9956 | 1.0000 | 28 / 28 | 3 / 3 | 8.6 s | 9.5 s |
| Grand Canyon, 45 km, red rock 0.9 | 1.0000 | 1.0000 | 11 / 11 | 0 / 0 | 8.0 s | 11.5 s |
| Lake Baikal · Olkhon, 140 km | 0.9550 | 1.0000 | 5 / 5 | 8 / 8 | 6.5 s | 8.7 s |

Pixel counts (of 4,194,304):

| Place | Height pixels differing | ... by more than one step (1/32) | Largest height diff (units) | River-mask pixels differing | Lake-mask pixels differing | Curvature plane differing | Moisture plane differing (mean level diff) |
|---|---|---|---|---|---|---|---|
| Matterhorn | 712 | 0 | 0.031 | 0 | 0 | 1,395 | 883 (0.0002) |
| Crater Lake | 2,348 | 1,626 | 1.19 | 881 | 0 | 6,003 | 14,226 (0.009) |
| Grand Canyon | 536 | 0 | 0.031 | 0 | 0 | 783 | 5 (0.0000) |
| Baikal · Olkhon | 781 | 624 | 0.84 | 460 | 0 | 2,485 | 9,099 (0.006) |

Heights are in world units. The climate planes (512 x 512, four channels) differ by a mean of at most
0.0001 byte levels per channel. The biome name is identical everywhere.

The JSON files:
- `lakes.json` is identical at Matterhorn and Grand Canyon. At Crater Lake and Baikal one lake record
  differs (of 3 and of 8).
- `rivers.json` is never byte-identical. Only the discharge `q` differs for most rivers, by at most
  0.0005% at Matterhorn, Grand Canyon and Baikal. Besides `q`, 4 of 13 rivers differ at Matterhorn, 4 of 11
  at Grand Canyon, 2 of 5 at Baikal and 17 of 28 at Crater Lake, where `q` is off by up to 9.6%. I did
  not look at what else differs in those records.

Where the height differences are: nearly all pixels are within one packed step, which is rounding. The
ones further off are not scattered. At Crater Lake 1,626 pixels (1,555 of them on a river or lake pixel of
either bake) fall in one block along the right-hand edge of the map (columns 1910 to 2047, rows 702 to
1672). At Baikal 624 fall in a block of about 40 x 32 pixels. That looks like one river reach carved
slightly differently, which also fits the river-mask differences. I did not trace it to a step, and do
not know whether the cause is the port or float rounding in the Python (a different carve path at a tie).

## Timing

Node v22.17.0, Darwin 25.6.0, Apple M4 Pro (recorded by the scripts in `metrics.json`). Wall clock around
`bakeCloseup` and around `bake_closeup`, tiles read from disk (no network). The JavaScript runs one
throwaway bake first so the timed ones do not include the JIT warming up. The Python times are a single run
each and include reading the sources. The two are close (6 to 12 s each) and neither is consistently
faster. A browser will be slower than Node (a worker, and downloading and decoding several hundred 256 px PNG tiles), so these are a floor.

## Proposed pass thresholds

| Metric | Threshold | Why |
|---|---|---|
| Height pixels differing by more than one step | at most 0.1% (4,194) | Observed at most 1,626 (0.04%), all in one block; a wrong step would move far more. |
| Largest height difference | at most 2 units | Observed 1.19. |
| River-mask IoU | at least 0.95 | Observed 0.955 to 1.0; Baikal has only 5 rivers, so a short reach moves it. |
| Lake-mask IoU | at least 0.99 | Observed 1.0 everywhere. |
| River and lake counts | equal | Observed equal everywhere. |
| Climate mean absolute difference, per channel | at most 0.01 levels | Observed at most 0.0001. |
| Moisture and curvature planes, mean difference | at most 0.05 levels | Observed moisture at most 0.009; curvature pixel counts are 0.1% or fewer of the plane. |
| Biome name | equal | Observed equal. |
| JS bake time in Node | under 30 s | Observed 8.7 to 11.5 s; leaves room for slower machines. |

Not proposed as a threshold: `rivers.json` equality. It never holds, and `q` is a sum that moves with any
small change upstream. If the owner wants one, "same river count and `q` within 10%" fits what was seen.
