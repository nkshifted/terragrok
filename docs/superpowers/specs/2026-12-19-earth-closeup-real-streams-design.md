# Earth close-ups: real streams, not invented ones

## Why

At the Sea of Galilee, a close-up drew 23 rivers where the map draws three. Only the Jordan in,
the Yarmouk and the Jordan out were real: the bake invented the other 20 from the shape of the
ground (`solvePhysicalHydrology` step 4, "springs": the biggest drainage lines, up to a cap set
by the climate). Several ran side by side into the lake's north shore. On Earth the user wants
close-ups to show real data. Generated planets have no real data, so they keep inventing streams.

## Goals

- An Earth close-up draws real streams, small ones included: the streams of HydroRIVERS inside
  the window, not only the big rivers the map draws.
- No invented streams on Earth: every stream drawn starts where a real one does (or enters the
  window where a real one does). Lake outlets stay as they are (the solver finds them from the
  lakes, which are real).
- The hosted bake (the browser, `viewer/src/closeupBake/`) and the local bake
  (`experiments/earth_closeup.py`, which the viewer calls through `stage2_server.py`'s
  `/api/earth/closeup` when `app-config.json` is in "full" or "closeups" mode) give the same
  streams, so the parity
  compare (`experiments/compare_closeup_bakes.py`) stays meaningful.
- A big close-up (up to 400 km) is not covered in streams: fewer, bigger streams as the window
  grows.

## Non-goals

- The map tiles' rivers (still HydroRIVERS at 8 m³/s and more, unchanged).
- Generated planets' close-ups (`generate_planet.py`, `stage2_server.py`'s synthesize path): they
  keep the invented streams exactly as they are.
- Lakes, the ground, the sea.

## Anti-goals

- A stream climbing a valley side or cutting through a ridge.
- Dry desert wadis drawn as flowing water.
- Breaking the live site while the new data is uploaded.

## Approaches

The real river lines are chains of points about 500 m apart; a close-up's ground has a point
every 30 m (about 22 m at 45 km), so a line laid straight on the ground often sits on a hillside.

1. **Real starts, paths from the ground (chosen).** Take each real stream's starting point from
   the data; from there let the water run downhill on the close-up's own ground, as the solver
   already does, until it meets a lake, a bigger stream, the sea or the edge. Streams always lie in
   the valley bottoms; on very flat ground the route can drift from the real one. Reuses the
   solver's routing and carving.
2. Follow the real lines: cut each line into the ground, pulled sideways into the lowest nearby
   ground. Closer to the real route on flat ground, but it fails visibly where a line passes two
   valleys or crosses a ridge, and it is more new code to tune.
3. Keep the invented streams but drop those no real stream matches. Least new code, but which
   streams appear is still a heuristic, still capped by climate.

The user picked 1.

## Design

### The data: a river set with the small streams

- Download HydroRIVERS v10 again (the global shapefile,
  https://data.hydrosheds.org/file/HydroRIVERS/HydroRIVERS_v10_shp.zip) under
  `out/earth_cache/hydro/`. It holds every reach with at least 10 km² upstream or 0.1 m³/s.
- Build the close-up network from all of it: the same network building as `load_rivers`
  (`build_network`, vertices thinned by `_thin`), dropping only frozen reaches (the same ice rule
  as `drawn_reaches`) and reaches under the discharge floor (below). Cache it beside
  `rivers_drawn.npz` (e.g. `rivers_streams.npz`). The map's drawn set is untouched.
- **Split by size, so big close-ups do not download every small stream** (my call, after the
  builder check: one set holding the whole network would grow the rivers pieces many times over,
  and a 400 km close-up, which can only draw rivers near 8 m³/s, fetches about 25 tiles of them).
  - `<tile>.rivers.binz` stays exactly as it is: the map's drawn set, 8 m³/s and over (plus the
    lake outlets `drawn_reaches` adds). It is still fetched for the window's tiles and the ring of
    neighbours, for the big rivers arriving from outside.
  - A new piece kind, `<tile>.streams.binz`, in the same format (`pack_rivers`), holds the reaches
    of the new network that are not in the drawn set: under 8 m³/s, down to the floor. The bake
    fetches it only for the window's own tiles (the climate tiles of `piecesFor`, no ring), and
    only when q_min < 8. A small stream crossing the window's edge is in the window's tiles anyway
    (a reach is cut into every tile its bbox touches).
  - Each tile's `pieces` list in index7.json gains `"streams"` where there is one. The live bake
    asks only for the kinds it knows (`lakes`, `rivers`, `climate`), so it ignores the new kind:
    no index version bump, and the live site keeps working while the pieces are uploaded and
    before the new bake is deployed.
  - The two sets are not merged: a piece's reach ids index its own network (`pack_rivers` writes
    indices, not HydroRIVERS ids), and a stream's `down` is -1 where it flows into a drawn river.
    Starts and small arriving streams come from the streams set; big arriving rivers from the
    rivers set, as today. The rivers set is fed in down to min(q_min, RIVER_MIN_CMS), not 8: it
    also holds reaches under 8 m³/s (lake-outlet chains, heads run on to a lake), and one of
    those entering the window may feed a drawn river whose head is then no start.
  - The builder reports the size of the streams pieces (total, and the biggest tile) before the
    upload. A tile's streams piece over about 5 MB is a reason to stop and ask.
- Upload the new pieces and the updated index7.json (with the user's go-ahead), then deploy the
  site.

### Which streams a close-up draws

- **Discharge, not area, decides.** A reach is drawn when its mean discharge (DIS_AV_CMS) is at
  least `q_min(km) = min(8.0, Q0 · (km / 45)²)` m³/s, `km` the close-up's side. Discharge
  rather than catchment area keeps desert wadis out (their modelled discharge is near 0) and lets
  wet country have more streams than dry, as it should. The cap at 8 keeps a close-up from ever
  showing fewer rivers than the map.
- **Q0 is the builder's to tune**, starting from 0.1 m³/s (my call), by looking at the places in
  the checks below: the aim is the main real valleys drawn and no carpet of streams. The pieces'
  discharge floor is the smallest q_min used (Q0 at 8 km), so nothing a close-up could draw is
  cut away.
- **A start** is the head (first vertex) of a drawn reach that no drawn reach flows into: the
  place where the real stream first carries q_min. Starts inside the window, outside any lake,
  are traced. Starts outside the window are not traced; a drawn reach that crosses into the
  window is fed in at the edge, as `entering_rivers` does today, with q_min instead of
  RIVER_MIN_CMS.
- **A start is snapped** to the lowest ground within a small radius (the builder picks it: big
  enough to reach the valley floor under a 500 m line, small enough not to jump into the next
  valley; ENTRY_SNAP_PX = 28 px is what entering rivers use today).

### The solver

- `solvePhysicalHydrology` (JS) and `solve_physical_hydrology` (Python) get one new option, the
  real starts as cells. When it is given (Earth), step 4's invented springs (coastal mouths and
  inland tributaries) are skipped, and each start is traced downstream instead, after the
  arriving rivers and the lake outlets, in order of discharge, largest first. They are
  registered with source 'spring' so carving treats them as it treats springs today.
- When it is not given (generated planets, and any existing caller), nothing changes: the
  existing Python-pinned fixtures must still pass unchanged.
- `solve_hydrology_multires` / `solveHydrologyMultires` pass the starts through, scaled to the
  solve grid as the inflow points are.
- A real start's trace is kept if it has at least 8 cells (`traceDownstream`'s own minimum), not
  the 16 or 18 the invented springs need: a real stream is drawn even when short (my call). If
  the checks show stubs that join a bigger stream almost at once, the builder may raise this to a
  length in metres and say what it chose. The dead-end invariant stays.

### Checks

- Sea of Galilee (32.82, 35.59) at 45 km: the Jordan in and out, the Yarmouk, and the real small
  streams of the Golan and the Galilee hills as HydroRIVERS has them; no parallel channels into
  the north shore that HydroRIVERS does not have. Compare against a plot of the HydroRIVERS
  lines for the same window.
- A desert window (e.g. central Sahara): no streams.
- A wet mountain window (e.g. Sognefjord, already in the compare places): streams in the real
  valleys, readable, not a carpet.
- 8 km, 45 km and 400 km at one place: fewer, bigger streams as the window grows.
- The parity compare: the JS and Python bakes agree, as now.
- Bake time and download size stay close to today's (the pieces grow; say by how much).
- A generated planet's close-up is byte-identical to before.

### Existing close-ups

- The close-ups that ship with the site (the ones listed in `experiments/earth_closeup.py`'s
  CLOSEUPS and committed under `viewer/public/worlds/`) are re-baked with real streams at the end,
  committed and deployed (the user's decision). Only the committed ones: never the user's own
  uncommitted close-up files in the main checkout.
- Close-ups people made on the hosted site, kept in their own browser, are left alone: they keep
  their invented streams until their owner makes them again.

## Left to the builder

- Q0, the snap radius, the cache file name, and whether starts carry their real discharge into
  the carve's widths (the solver's own accumulation sets widths today).
- The order of work and the tests.

## Later: rivers that turned back (terragrok-4tv, 2026-12-25)

A river is fed in 48 px inside the window. Where its way on has to rise over a bar higher than the ground
back to the edge, all its water ran out again by the edge it came in by: the Colorado at the Grand Canyon,
the Snake at Hells Canyon. So the solver's edge is closed (`arrivals`, `edge_dam`) about where a river of
either set crosses it and about where it is fed in, which for a slanting river is far along the edge: 192 px
either way, and at least 4.2 km. It stays open where a river goes out as near or nearer; but one that goes
out within 192 px counts only if it carries at least half as much, so that a brook does not let a river out
(farther off it does count, or the brook's own water would be shut in and stand high over the ground). The routing alone sees the dam; the ground is not changed, the sea is never dammed, and a
dam that would leave the water no way out is left off.

Limits. On 107 rivers of 5 m3/s or more, in 22.5 km windows cut from eight places, 46 turned back without
the dam and 1 does with it (the Colorado at 36.201, -112.1, where a higher bar stands further on); 7 more
leave somewhere else than the map says, 4 of them the Colorado. At 45 km all 17 leave where the map says. In very deep gorges the water can stand high over the ground (terragrok-p6i), more so now
that the river goes through. A closed lake whose lowest rim is the valley its river comes in by would spill
over its next rim; no real case is known.
