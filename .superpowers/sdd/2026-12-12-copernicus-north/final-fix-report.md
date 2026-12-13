# Final-review fixes

- deploy_tiles.piece_files skips dot-path components and *.tmp; upload order is chunks (sync), other json, sub-indexes, root index last. Dry run on out/closeup_pieces_v6: 525,422 files (24.34 GB), 4 aws commands (sync, copernicus/index.json, copernicus90/index.json, index.json); no .entries.
- "30" sub-index now carries lonFloors [178,179,-180,-179] and latFloors [-86,85] (as v5). Added `--copernicus 30 --index-only` (cuts nothing, rewrites the sub-index from .entries). Regenerated out/closeup_pieces_v6/copernicus/index.json: 5443 tiles, tiles hash identical (a9f9c80ba513f72b), keys now chunk/lonFloors/latFloors/asked/tiles. Copernicus90 index untouched.
- "out of date" message now says to reload (if it persists, try again in a few minutes); deploy order is in the deploy script docstring.
- dateline.copernicusSource throws the same message if the sub-index lacks `asked`.
- Tests: pytest 253 pass; node 273 pass; vite build OK. No fixtures changed.
- Not done: Minor 4 (asked-covers-rects pre-deploy check), Minor 5 (memory peak).
