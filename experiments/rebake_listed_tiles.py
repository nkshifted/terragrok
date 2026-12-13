"""Re-bake a listed set of Earth map tiles into any worlds dir, once each, resumably.

Reads the list written by list_copernicus_tiles.py (keys north, box, new_land), forces each
tile through earth_bake.bake_tile, and records it in a done-list so a re-run skips it.
Stops cleanly when the disk has less than --min-free-gb. Tiles that bake to ocean lose their
files (bake_tile) and are added to sea_tiles.json, as earth_bake does.
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
from pathlib import Path

import earth_bake as eb


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--tiles", type=Path, required=True)
    ap.add_argument("--worlds", type=Path, required=True)
    ap.add_argument("--done", type=Path, required=True)
    ap.add_argument("--min-free-gb", type=float, default=15.0)
    ap.add_argument("--limit", type=int, help="bake at most this many tiles this run")
    ap.add_argument("--only", action="append", default=[], help="gi,gj: bake just these (repeatable)")
    ap.add_argument("--no-sea-log", action="store_true", help="do not touch sea_tiles.json")
    args = ap.parse_args()

    lists = json.loads(args.tiles.read_text())
    todo = sorted({(gi, gj) for k in ("north", "box", "new_land") for gi, gj in lists[k]}, key=lambda t: (t[1], t[0]))
    if args.only:
        todo = [tuple(int(v) for v in s.split(",")) for s in args.only]
    done = set(args.done.read_text().split()) if args.done.exists() else set()
    sea_log = eb.CACHE_DIR / "sea_tiles.json"
    args.worlds.mkdir(parents=True, exist_ok=True)
    print(f"{len(todo)} tiles listed, {len(done)} already done; worlds {args.worlds}", flush=True)
    n = failed = 0
    t0 = time.perf_counter()
    for gi, gj in todo:
        wid = eb.tile_id(gi, gj)
        if wid in done:
            continue
        if args.limit is not None and n >= args.limit:
            break
        free_gb = shutil.disk_usage(args.worlds).free / 1e9
        if free_gb < args.min_free_gb:
            eb.write_manifest(args.worlds)
            raise SystemExit(f"stopped before {wid}: {free_gb:.1f} GB free is under {args.min_free_gb}")
        try:
            meta = eb.bake_tile(gi, gj, worlds_dir=args.worlds)
        except Exception as exc:
            failed += 1
            print(f"  FAILED {wid}: {type(exc).__name__}: {exc}", flush=True)
            continue
        if meta.get("ocean"):
            print(f"  {wid}: ocean, files removed", flush=True)
        if not args.no_sea_log:
            # Kept in step both ways, as earth_bake does: a tile that bakes to land leaves the list
            # (bake_all skips listed tiles)
            sea = set(json.loads(sea_log.read_text())) if sea_log.exists() else set()
            before = set(sea)
            (sea.add if meta.get("ocean") else sea.discard)(wid)
            if sea != before:
                sea_log.write_text(json.dumps(sorted(sea)))
        with args.done.open("a") as f:
            f.write(wid + "\n")
        n += 1
        if n % 20 == 0:
            eb.write_manifest(args.worlds)
            print(f"  -- {n} this run, {failed} failed, {(time.perf_counter() - t0) / n:.1f} s a tile, {free_gb:.0f} GB free", flush=True)
    m = eb.write_manifest(args.worlds)
    print(f"finished: {n} baked this run, {failed} failed; manifest lists {len(m['tiles'])} tiles", flush=True)
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
