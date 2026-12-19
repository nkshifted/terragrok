# Close-up bake: JavaScript against Python

The browser close-up bake (`viewer/src/closeupBake/`) is a port of the Python bake
(`experiments/earth_closeup.py`, `bake_closeup`). Every step is pinned to small Python fixtures; this
page records what happens when both whole bakes run on real places. The comparisons below were run
when both read the same Terrarium tiles (Earth's ground is now Copernicus DEM with GEBCO sea floor;
the Terrarium source and the dateline blend have been removed); the Python reads its other sources whole, the JavaScript from the `closeup_pieces` files. Both
outputs are decoded with the same unpacking and compared pixel by pixel (2048 x 2048 = 4,194,304 pixels).

Reproduce: `uv run --extra diffusion python experiments/compare_closeup_bakes.py`. It always bakes
Python afresh (`--reuse` keeps an old bake), runs `experiments/compare_closeup_bakes.mjs` for the
JavaScript, and writes `out/compare_closeups/metrics.json`. The places are in
`experiments/compare_closeup_places.json`.

## Results

All ten places come out the same: the decoded height, mask and climate planes are equal byte for
byte, and `rivers.json` and `lakes.json` are equal (as parsed JSON; the files differ only in
whitespace). The `.json` meta differs only where it should (the `local_` id and the title, which the
comparison takes from the place's key).

| Place | Height pixels differing | River-mask / lake-mask pixels differing | Curvature / moisture pixels differing | Climate mean diff | rivers.json / lakes.json | Rivers, lakes | Python bake | JS bake (Node) |
|---|---|---|---|---|---|---|---|---|
| Matterhorn, 45 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 13, 1 | 12.4 s | 6.0 s |
| Crater Lake, 45 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 28, 3 | 8.6 s | 6.4 s |
| Grand Canyon, 45 km, red rock 0.9 | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 11, 0 | 8.1 s | 6.3 s |
| Lake Baikal · Olkhon, 140 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 5, 8 | 6.5 s | 4.8 s |
| Greenland ice edge (67.0N 50.0W), 45 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 15, 21 | 11.0 s | 7.8 s |
| Antarctic Peninsula (64.8S 63.5W), 45 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 0, 0 | 12.5 s | 7.2 s |
| Canadian Shield (52.0N 70.0W), 400 km | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 1063, 2131 | 36.7 s | 5.4 s |
| Taveuni (16.85S 179.95E), 45 km, across +180 | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 29, 0 | 13.9 s | 7.9 s |
| Wrangel Island west (71.2N 179.8W), 45 km, across -180 | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 8, 9 | 17.9 s | 8.5 s |
| North Greenland (83.5N 35.0W), 90 km, past CHELSA's top | 0 | 0 / 0 | 0 / 0 | 0 | equal / equal | 2, 3 | 16.9 s | 7.9 s |

The Canadian Shield place is the one that fetches most (lakes everywhere): since Task 10b the pieces
are gzipped and the lakes come from the window's tiles only, not the ring of neighbours the rivers need
(`real_lakes` draws only the rings whose bbox meets the window, and a ring is in every tile its bbox
touches); it still agrees to the bit. The Greenland and Antarctic places read BedMachine (Task 10): the JavaScript reads the ice chunks in `closeup_pieces/ice/`,
projects each point with its own port of PROJ's polar stereographic (`ice.js`), and weights the cells as
scipy's order-3 `map_coordinates` without prefilter does. Both places agree to the bit, ice and sea
included (the climate's ice channel is in the climate comparison). The projection itself is not always
PROJ's to the last bit: V8's `Math.sin`, `Math.exp` and `Math.atanh` are not the C library's, and on
20,000 random points 91% of x and y were the same double as rasterio's and the rest within 2 nm (a
10^-11 cell); none of it reached a float32 read here.

The last two (Task 11) straddle 180 degrees. There the ground comes from `earth_dateline`: land from
Copernicus GLO-30, which the JavaScript reads from the float32 chunks in `closeup_pieces/copernicus/`
(dateline.js, the same summed-area tables and float64 arithmetic), and sea from Terrarium zoom 6 (all of
this was later removed; Copernicus and GEBCO now supply the whole ground). The
climate, lakes and rivers are read across the line too. Taveuni's window runs past +180: rasterio clips
the CHELSA window to the raster and the last column is held. Wrangel's runs past -180, where Python's
read is shifted: `ds.read` returns only the columns inside the raster, starting at -180, while
`window_transform` keeps the window's own corner (about 0.28 degrees further west), so the climate there
is read about 33 cells west of where it belongs. climate.js reproduces that, since Python is the
reference (a follow-up could fix it in both). Both places agree to the bit in every plane. They
also exercise V8's `Math.cos`, `Math.tan` and `Math.log` in the dateline code (footprints and the
zoom-6 sea positions); none of their last-bit differences reached a float32 value here.

North Greenland's climate window reaches past CHELSA's top edge (83.99986 N). rasterio clips the rows
the same way it clips columns at -180: only the rows inside the raster are read, into the array's first
rows, under the window's unclipped corner, so the climate is read shifted south. climate.js clips rows
and columns against the raster's grid, which the index carried then (`climateGrid`, index version 5; the root index is now `index7.json`, version 7).
Before that fix this place differed in 94% of its temperature pixels (by up to 6.8 C). It also needed
climate pieces for tiles with no land (the Arctic Ocean north of it): read_climate reads CHELSA over the
sea too, where the JavaScript had been filling from the nearest cell it had. `closeup_pieces.py`
now writes a climate piece for every tile CHELSA covers (2,702 more, 531 MB).

### What made them differ before

The first comparison (commit d1c3883) found `rivers.json` different everywhere (discharge `q` off by up
to 9.6% at Crater Lake), 1,626 height pixels more than a step off at Crater Lake and 624 at Baikal, and
14,226 moisture pixels different at Crater Lake. Dumping both bakes' intermediates at Crater Lake and
comparing them step by step found four places where the port rounded differently from Python. Each was an
ulp or so; the hydrology then turned those ulps into a different carve and different sums of `q`.

1. `gaussianFilter` (ndimage.js) was not scipy's to the bit. scipy stores the first pass in the output's
   dtype (float32) before the second, sums each pair of taps, `(before + after) * weight` from the
   outermost in, and computes the kernel as `exp(-0.5 / sigma^2 * x^2)`. The port kept the first pass in
   doubles and summed tap by tap. The blur of the Terrarium mosaic was off by an ulp on 3.0 M of its
   19 M pixels, so `read_elevation` differed on 686 k pixels: the first divergence, and the main cause.
2. The CHELSA pieces were scaled in doubles. `read_climate` scales in float32 (numpy 2 takes the Python
   floats `scale` and `offset` as float32), so 4.6 M temperature pixels were an ulp off. pieces.js now
   undoes closeup_pieces' int16 shift and scales as Python does.
3. `distanceTransformEdt` returned float32 distances. scipy's are float64, and `real_lakes` subtracts
   `0.35 * distance` from a lake's level: 296 lake-bed pixels at Crater Lake rounded the other way, which
   changed one lake cell's depth in `lakes.json`.
4. The window's Mercator position. `((x % 1) + 1) % 1` rounds where Python's `x % 1.0` does not (Grand
   Canyon's and Baikal's `u` were an ulp off), and `(x * PI) / 180` is not `math.radians(x)`
   (`x * (PI / 180)`); likewise for degrees. These are in geo.js and bake.js now. They move positions by
   far less than a pixel, and I did not measure what they changed on their own: with 1 to 3 fixed,
   Crater Lake's rivers and lakes were already equal.

The bilinear sample (`mapCoordinates1`, `zoom1`) was also changed to scipy's order of operations (corner
by corner, value times row weight times column weight). That agrees with scipy in doubles; in float32
the old order happened to agree on everything compared here.

What is left: the intermediate climate still differs from Python's on a handful of pixels (8 of 4.7 M
temperature values at Crater Lake, by an ulp; none of it reaches the packed outputs at these places). Two
causes, neither worth more code: V8's `Math.atan`, `Math.sinh`, `Math.tan`, `Math.log` and `Math.cos`
are not the C library's and differ in the last bit now and then (3 of the 8 pixels); and the climate
window's corner is computed from a piece's corner rather than from the raster's own origin as rasterio
does (7 of the 8), which would need the raster origin stored in each piece. A browser other than Chrome
has its own `Math` functions, so these ulps can differ there too. A place where such an ulp lands on a
tie in the hydrology could still give a slightly different river; none of the four does.

## Timing

Node v22.17.0, Darwin 25.6.0, Apple M4 Pro (recorded by the scripts in `metrics.json`). Wall clock around
`bakeCloseup` and around `bake_closeup`, tiles read from disk (no network). The JavaScript runs one
throwaway bake first so the timed ones do not include the JIT warming up. The Python times are a single run
each and include reading the sources. The JavaScript is now the faster of the two (4.8 to 6.4 s against
6.5 to 12.4 s): the exact Gaussian blur is also quicker than the one it replaced. A browser will be slower
than Node (a worker, and downloading and decoding several hundred 256 px PNG tiles), so these are a floor.

## Proposed pass thresholds

The bakes now agree exactly at all ten places, so the thresholds can be tight. They leave a little room
for the last-bit differences above (JavaScript's `Math` functions) landing on a tie somewhere else.

| Metric | Threshold | Why |
|---|---|---|
| Height pixels differing by more than one step | at most 0.01% (419) | Observed 0. |
| Largest height difference | at most 2 units | Observed 0. |
| River-mask IoU | at least 0.99 | Observed 1.0. |
| Lake-mask IoU | at least 0.99 | Observed 1.0. |
| River and lake counts | equal | Observed equal. |
| `rivers.json` | same count, `q` within 1% | Observed equal. |
| Climate mean absolute difference, per channel | at most 0.01 levels | Observed 0. |
| Moisture and curvature planes, mean difference | at most 0.01 levels | Observed 0. |
| Biome name | equal | Observed equal. |
| JS bake time in Node | under 30 s | Observed 4.8 to 6.4 s; leaves room for slower machines. |
