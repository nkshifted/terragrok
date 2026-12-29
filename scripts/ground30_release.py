"""Cut the planet's GLO-30 ground a latitude row at a time, upload each row to R2, check it and clear it.

    uv run --extra diffusion python scripts/ground30_release.py --stage DIR [--rows LA0,LA1] [--workers N] [--dry-run]

Rows go north to south (--rows 89,-90 by default; both ends inclusive, in either order). For each row:

  1. cut it into DIR/ground30/ with ground_pieces.cut_ground: the row's longitudes are split into
     4 x --workers contiguous segments, cut by a pool of --workers processes. The cached source of the row above is then
     deleted (every tile that needed it as a neighbour is cut); the row's own source stays for the row below;
  2. list the row's keys on R2 (closeup_pieces/ground30/<row prefix> and .entries/<row prefix>, never the
     whole set), then send every tile folder and entry that is missing there or differs in size (a sent
     folder takes its entry along): the chunks first, then the entries (one `aws s3 cp --recursive` each, an
     --include per tile), with 32 requests at once through a temporary AWS config in DIR (no credentials);
  3. list the row again and check that every file the row's entries name is there at its size (other
     keys under the row's prefixes, such as chunks left by an earlier cut of a tile, are reported and
     left in place: no entry names them, so no reader asks for them);
  4. only when every file matches, delete the row's local chunk files and write DIR/ground30/.uploaded/<la>.json
     ({"tiles": tiles with ground, "files": chunks + entries, "bytes": their total}). The entries stay, so
     a re-run neither recuts nor re-sends the row.

Steps 2-4 of a row run on a background thread while the next row is cut (step 1), so the upload of a row
overlaps the cut of the row below; at most one upload is in flight (the next one waits for it), and the
per-row log line, with the row's wall time from cut start to record, is printed when its upload ends. A
failed upload lets the cut in progress finish, then the run stops with no further cut or upload.

It stops (exit 1, nothing deleted for the row) when free disk is under 15 GB before a row that still needs
cutting (a cut row is always uploaded and cleared, which frees disk) or when step 3 finds a file missing
or of another size;
running it again resumes. A row with an .uploaded record is skipped, after the source of the row above it
is deleted. DIR may not be the repo's
out/closeup_pieces, which holds the on-demand cuts. --dry-run runs no tofu, no network, no cut and no
deletion: it prints each row's segments, the keys it would upload from what DIR already holds, and the aws
commands with <bucket> and <r2_endpoint> in place of the real ones. The R2 keys come from `tofu output` at
run time and are never printed or written.

It does not know tile generations: it writes to the bucket's root, and refuses to run, --dry-run included,
when the site reads a generation above 1 (TILE_GENERATION in viewer/src/earth/version.js; terragrok-33y).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future, ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "experiments"))

import closeup_pieces as cp
import ground_pieces as gp
from deploy_tiles import PIECES_PREFIX, child_env, piece_headers, tofu_output
from paths import main_checkout_root

WHICH = "30"
FOLDER = gp.GROUND_FOLDERS[WHICH]  # ground30
KEY_PREFIX = f"{PIECES_PREFIX}{FOLDER}/"  # closeup_pieces/ground30/
LONS = (-180, 179)
DIFF_SHOWN = 10
SEGMENTS_PER_WORKER = 4  # a row is cut in this many segments per process, so ocean segments do not leave processes idle
AWS_MAX_CONCURRENT = 32  # the aws uploads' s3 max_concurrent_requests (its default is 10)
AWS_RETRY_MODE = "adaptive"  # the CLI's own retries back off when R2 asks for a lower request rate
AWS_MAX_ATTEMPTS = 10  # per request, the first included
UPLOAD_RETRIES = 3  # a failed upload step (some PutObjects still failing) is run again this many times
UPLOAD_PAUSE_S = 30  # before each such retry
AWS_CONFIG_NAME = ".aws_upload_config"  # in the stage folder, beside ground30/; holds no credentials
VERSION_FILE = ROOT / "viewer/src/earth/version.js"


def tile_generation(path: Path) -> int:
    """TILE_GENERATION as `path` (the site's version.js) states it. SystemExit if it does not."""
    found = re.search(r"^export const TILE_GENERATION = (\d+);", path.read_text(), re.MULTILINE)
    if found is None:
        raise SystemExit(f"{path}: no TILE_GENERATION to read")
    return int(found[1])


def refuse_generation() -> None:
    """SystemExit when the site reads a tile generation this script cannot write to: every key here is at the
    bucket's root, and a row's local chunks are deleted once they are there."""
    generation = tile_generation(VERSION_FILE)
    if generation > 1:
        raise SystemExit(f"the site reads tile generation {generation}, and this script only writes generation 1: see issue terragrok-33y")


def row_prefix(la: int) -> str:
    """The start every tile name of latitude row `la` shares and no other row's does."""
    prefix = f"Copernicus_DSM_COG_10_{'N' if la >= 0 else 'S'}{abs(la):02d}_00_"
    assert cp._tile_name(WHICH, la, 0).startswith(prefix)
    return prefix


def segments(n: int) -> list[tuple[int, int]]:
    """-180..179 in min(n, 360) contiguous inclusive (lo0, lo1) pieces whose widths differ by at most one."""
    if n < 1:
        raise ValueError("at least one segment")
    lons = LONS[1] - LONS[0] + 1
    n = min(n, lons)
    out, lo = [], LONS[0]
    for i in range(n):
        width = lons // n + (1 if i < lons % n else 0)
        out.append((lo, lo + width - 1))
        lo += width
    return out


def row_segments(workers: int) -> list[tuple[int, int]]:
    """The segments one row is cut in by a pool of `workers` processes."""
    return segments(SEGMENTS_PER_WORKER * workers)


def aws_config_text() -> str:
    """The temporary AWS config of the uploads (AWS_CONFIG_FILE): retries and concurrency, never a credential."""
    return (
        f"[default]\nretry_mode = {AWS_RETRY_MODE}\nmax_attempts = {AWS_MAX_ATTEMPTS}\n"
        f"s3 =\n  max_concurrent_requests = {AWS_MAX_CONCURRENT}\n"
    )


def _chunk_name(k: int, shape: list[int]) -> str:
    n_cols = -(-shape[1] // gp.CHUNK)
    return f"{k // n_cols}_{k % n_cols}.{cp.PIECE_EXT}"


def plan_row(la: int, entries_dir: Path) -> dict:
    """What row `la` uploads and then deletes, from its entries in `entries_dir` (DIR/ground30/.entries):
    {"upload": [(local path, key)], "delete": [local chunk path], "sizes": {key: size}, "tiles": tiles with
    ground}. Every entry of the row is uploaded, and every chunk its entry lists (its size is the entry's;
    a chunk already deleted is still planned, so a row cleared before its record was written verifies
    against R2 alone). Only chunk files that exist are deleted: never an entry or an .uploaded record. A
    row with an .uploaded record plans nothing. ValueError where a chunk's file size is not its entry's."""
    ground = entries_dir.parent
    plan: dict = {"upload": [], "delete": [], "sizes": {}, "tiles": 0}
    if (ground / ".uploaded" / f"{la}.json").exists():
        return plan
    for entry_path in sorted(entries_dir.glob(f"{row_prefix(la)}*.json")):
        name = entry_path.stem
        entry = json.loads(entry_path.read_text())
        key = f"{KEY_PREFIX}.entries/{entry_path.name}"
        plan["upload"].append((entry_path, key))
        plan["sizes"][key] = entry_path.stat().st_size
        if entry.get("missing"):
            continue
        plan["tiles"] += 1
        for k, size in zip(entry["chunks"], entry["bytes"], strict=True):
            local = ground / name / _chunk_name(k, entry["shape"])
            key = f"{KEY_PREFIX}{name}/{local.name}"
            plan["upload"].append((local, key))
            plan["sizes"][key] = size
            if local.exists():
                if local.stat().st_size != size:
                    raise ValueError(f"{name}/{local.name} is {local.stat().st_size} bytes, its entry says {size}")
                plan["delete"].append(local)
    return plan


def verified(local: dict[str, int], remote: dict[str, int]) -> bool:
    """True when R2 holds every one of the row's keys at the same size (an empty row never verifies).
    Other keys under the row's prefixes (strays) do not count: a recut tile with fewer chunks leaves
    some, and they would otherwise stop the row from ever verifying. They are reported (strays)."""
    return bool(local) and all(remote.get(k) == size for k, size in local.items())


def strays(local: dict[str, int], remote: dict[str, int]) -> list[str]:
    """The keys under the row's prefixes on R2 that the row's entries do not list."""
    return sorted(remote.keys() - local.keys())


def differences(local: dict[str, int], remote: dict[str, int]) -> list[str]:
    out = [f"missing on R2: {k}" for k in sorted(local.keys() - remote.keys())]
    out += [f"size differs: {k} local {local[k]} R2 {remote[k]}" for k in sorted(local.keys() & remote.keys()) if local[k] != remote[k]]
    out += [f"only on R2: {k}" for k in sorted(remote.keys() - local.keys())]
    return out


def tiles_to_send(sizes: dict[str, int], remote: dict[str, int]) -> tuple[list[str], list[str]]:
    """(tile folders, entry file names) holding a key that R2 lacks or holds at another size. A tile folder
    that is sent takes its entry with it."""
    tiles, entries = set(), set()
    for key, size in sizes.items():
        if remote.get(key) == size:
            continue
        rel = key.removeprefix(KEY_PREFIX)
        folder, file = rel.split("/", 1)
        (entries.add(file) if folder == ".entries" else tiles.add(folder))
    entries |= {f"{t}.json" for t in tiles}
    return sorted(tiles), sorted(entries)


def upload_commands(bucket: str, endpoint: str, ground: Path, tiles: list[str], entries: list[str]) -> list[list[str]]:
    """The chunks of `tiles`, then the `entries`: one recursive cp each (cp, not sync: a sync would list the
    whole ground30 prefix on R2), an --include per tile or entry."""
    common = ["--recursive", "--endpoint-url", endpoint, "--only-show-errors", "--exclude", "*"]
    commands = []
    if tiles:
        ctype, cache = piece_headers(f"{FOLDER}/{tiles[0]}/0_0.{cp.PIECE_EXT}")
        commands.append(
            ["aws", "s3", "cp", str(ground), f"s3://{bucket}/{KEY_PREFIX}", *common,
             *[a for t in tiles for a in ("--include", f"{t}/*.{cp.PIECE_EXT}")],
             "--content-type", ctype, "--cache-control", cache]
        )  # fmt: skip
    if entries:
        ctype, cache = piece_headers(f"{FOLDER}/.entries/{entries[0]}")
        commands.append(
            ["aws", "s3", "cp", str(ground / ".entries"), f"s3://{bucket}/{KEY_PREFIX}.entries/", *common,
             *[a for e in entries for a in ("--include", e)],
             "--content-type", ctype, "--cache-control", cache]
        )  # fmt: skip
    return commands


def list_commands(bucket: str, endpoint: str, la: int) -> list[list[str]]:
    """The row's chunks and its entries (the CLI follows the pages itself)."""
    return [
        ["aws", "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix, "--endpoint-url", endpoint,
         "--query", "Contents[].[Key,Size]", "--output", "json"]
        for prefix in (f"{KEY_PREFIX}{row_prefix(la)}", f"{KEY_PREFIX}.entries/{row_prefix(la)}")
    ]  # fmt: skip


def remote_sizes(bucket: str, endpoint: str, env: dict[str, str], la: int) -> dict[str, int]:
    out: dict[str, int] = {}
    for command in list_commands(bucket, endpoint, la):
        result = subprocess.run(command, check=False, env=env, capture_output=True, text=True)
        if result.returncode != 0:
            last = (result.stderr.strip().splitlines() or ["(no message)"])[-1]
            raise SystemExit(f"listing row {la} on R2 failed (exit {result.returncode}): {last}")
        for key, size in json.loads(result.stdout or "null") or []:
            out[key] = int(size)
    return out


def refuse_stage(stage: Path) -> None:
    """SystemExit when `stage` is the repo's out/closeup_pieces (or the main checkout's, from a worktree)."""
    roots = [ROOT] + [r for r in [main_checkout_root(ROOT)] if r is not None]
    banned = {(r / "out" / "closeup_pieces").resolve() for r in roots}
    if stage.resolve() in banned:
        raise SystemExit(f"--stage {stage}: out/closeup_pieces holds the on-demand cuts; give another folder")


def _cut_segment(stage: str, la: int, lo0: int, lo1: int, known: set[tuple[int, int]]) -> str | None:
    """One process's share of a row; the message of a stop (low disk), else None."""
    try:
        gp.cut_ground(Path(stage), WHICH, (la, la, lo0, lo1), known=known)
    except SystemExit as stop:
        return str(stop)
    return None


def cut_row(stage: Path, la: int, workers: int, known: set[tuple[int, int]]) -> int:
    """Cuts what row `la` still lacks, `workers` segments at once; returns the tiles cut now. No two
    segments touch one entry: the stale missing entries cut_ground would delete and recut are deleted here
    first, so a segment's rebuild of ground30/index.json never reads an entry another segment removes (the
    racing rebuilds of that sub-index are harmless: nothing in the stage folder reads it)."""
    entries = stage / FOLDER / ".entries"
    entries.mkdir(parents=True, exist_ok=True)
    have = set()
    for lo in range(LONS[0], LONS[1] + 1):
        path = entries / f"{cp._tile_name(WHICH, la, lo)}.json"
        if path.exists():
            if gp._stale_missing(path, la, lo, known):
                path.unlink()
            else:
                have.add(path.name)
    if len(have) == LONS[1] - LONS[0] + 1:
        return 0
    check_free(stage, f"before cutting row {la}")  # only here: a cut row that needs uploading frees disk, never stop it
    segs = row_segments(workers)
    with ProcessPoolExecutor(max_workers=min(workers, len(segs))) as pool:
        futures = [pool.submit(_cut_segment, str(stage), la, lo0, lo1, known) for lo0, lo1 in segs]
        stops = [m for m in (f.result() for f in futures) if m]
    if stops:
        raise SystemExit(f"row {la}: {stops[0]}")
    return len({p.name for p in entries.glob(f"{row_prefix(la)}*.json")} - have)


def _free(stage: Path) -> int:
    return shutil.disk_usage(stage).free


def check_free(stage: Path, where: str) -> None:
    free = _free(stage)
    if free < cp.MIN_FREE_BYTES:
        raise SystemExit(
            f"stopping {where}: {free / 1e9:.1f} GB free is under {cp.MIN_FREE_BYTES / 1e9:.0f} GB; make room and run again (it resumes)"
        )


def drop_row_above(la: int) -> None:
    """Delete the cached source of row la + 1: every tile that needed it as a neighbour is cut."""
    if la + 1 <= 89:
        gp._drop_row(WHICH, la + 1, list(range(LONS[0], LONS[1] + 1)))


_run = subprocess.run  # the aws upload calls; tests replace these two
_sleep = time.sleep
_stopping = threading.Event()  # set when the main thread stops (Ctrl-C, a failed cut): no further upload retry


def upload_row(bucket: str, endpoint: str, env: dict[str, str], la: int, ground: Path, sizes: dict[str, int]) -> tuple[set[str], set[str]]:
    """Sends what R2 lacks of the row, listing it first each time; an upload command that fails (R2 refusing
    a burst, say) is followed by a pause and another round, up to UPLOAD_RETRIES. Returns the tile folders
    and entries sent; CalledProcessError when the last round still fails."""
    sent_tiles: set[str] = set()
    sent_entries: set[str] = set()
    for attempt in range(UPLOAD_RETRIES + 1):
        tiles, entries = tiles_to_send(sizes, remote_sizes(bucket, endpoint, env, la))
        sent_tiles |= set(tiles)
        sent_entries |= set(entries)
        failed = None
        for command in upload_commands(bucket, endpoint, ground, tiles, entries):
            result = _run(command, env=env, check=False)
            if result.returncode != 0:
                failed = subprocess.CalledProcessError(result.returncode, command)
                break
        if failed is None:
            return sent_tiles, sent_entries
        if attempt == UPLOAD_RETRIES or _stopping.is_set():
            raise failed
        print(
            f"row {la}: upload exited {failed.returncode}; retry {attempt + 1}/{UPLOAD_RETRIES} in {UPLOAD_PAUSE_S} s (only what R2 lacks)",
            flush=True,
        )
        _sleep(UPLOAD_PAUSE_S)
    raise AssertionError("unreachable")


def cut_phase(stage: Path, la: int, workers: int, known) -> dict | None:
    """Row `la`'s cut and the drop of the source above it: {"t0", "cut_now", "cut_s"} for its upload, or
    None when the row has an .uploaded record (skipped; the source above is still dropped)."""
    if (stage / FOLDER / ".uploaded" / f"{la}.json").exists():
        print(f"row {la}: already uploaded, skipped", flush=True)
        drop_row_above(la)  # a skipped row must not strand the source above it
        return None
    t0 = time.monotonic()
    cut_now = cut_row(stage, la, workers, known)
    drop_row_above(la)
    return {"t0": t0, "cut_now": cut_now, "cut_s": time.monotonic() - t0}


def release_row(stage: Path, la: int, workers: int, known, bucket: str, endpoint: str, env: dict[str, str]) -> None:
    """One row, cut then uploaded, with no overlap."""
    cut = cut_phase(stage, la, workers, known)
    if cut is not None:
        upload_phase(stage, la, cut, bucket, endpoint, env)


def release_rows(rows: list[int], cut: Callable[[int], dict | None], upload: Callable[[int, dict], None]) -> None:
    """Cuts the rows in order, one at a time, while the row cut before is uploaded on one background thread:
    row la's upload (verify, delete, record) overlaps row la-1's cut, and waits for row la+1's upload to end
    before it starts, so at most one upload is in flight. An upload that fails lets the cut in progress
    finish, then raises its error: no further cut or upload starts. A cut that fails waits for the upload
    in flight (which retries no more) and raises."""
    pending: Future | None = None
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="upload") as uploader:
        try:
            for la in rows:
                if pending is not None and pending.done():
                    pending.result()  # an upload that already failed: start no further cut
                got = cut(la)
                if pending is not None:
                    pending.result()  # the row above's upload ends before this row's starts
                    pending = None
                if got is not None:
                    pending = uploader.submit(upload, la, got)
            if pending is not None:
                pending.result()
        except BaseException:
            _stopping.set()
            if pending is not None and not pending.done():
                print("waiting for the upload in flight to end (nothing unverified is deleted)...", flush=True)
            raise


def upload_phase(stage: Path, la: int, cut: dict, bucket: str, endpoint: str, env: dict[str, str]) -> None:
    """Row `la`'s upload, check, deletion and record, after its cut (`cut` from cut_phase)."""
    ground = stage / FOLDER
    record = ground / ".uploaded" / f"{la}.json"
    cut_now, cut_s = cut["cut_now"], cut["cut_s"]
    t1 = time.monotonic()
    plan = plan_row(la, ground / ".entries")
    sizes = plan["sizes"]
    n_entries = sum(1 for k in sizes if k.startswith(f"{KEY_PREFIX}.entries/"))
    if n_entries != LONS[1] - LONS[0] + 1:
        raise SystemExit(f"row {la}: {n_entries}/360 entries after the cut; nothing uploaded, run again to resume")
    sent_tiles, entries = upload_row(bucket, endpoint, env, la, ground, sizes)
    remote = remote_sizes(bucket, endpoint, env, la)
    up_s = time.monotonic() - t1
    sent_chunks = [s for k, s in sizes.items() if k.removeprefix(KEY_PREFIX).split("/", 1)[0] in sent_tiles]
    sent_entries = [sizes[f"{KEY_PREFIX}.entries/{e}"] for e in sorted(entries)]
    if not verified(sizes, remote):
        diff = differences(sizes, remote)
        print(f"row {la}: R2 does not match ({len(diff)} differences; nothing deleted):", flush=True)
        for line in diff[:DIFF_SHOWN]:
            print(f"  {line}")
        raise SystemExit(f"row {la}: upload not verified; run again to resume")
    extra = strays(sizes, remote)
    if extra:  # no chunk the row's entries list points at them: reported, left in place
        print(f"row {la}: {len(extra)} key{'s' if len(extra) != 1 else ''} on R2 the row does not list (left in place):", flush=True)
        for key in extra[:DIFF_SHOWN]:
            print(f"  {key}")

    for path in plan["delete"]:
        path.unlink()
    for folder in {p.parent for p in plan["delete"]}:
        if not any(folder.iterdir()):
            folder.rmdir()
    totals = {"tiles": plan["tiles"], "files": len(sizes), "bytes": sum(sizes.values())}
    record.parent.mkdir(exist_ok=True)
    tmp = record.with_suffix(".tmp")
    tmp.write_text(json.dumps(totals, separators=(",", ":")))
    os.replace(tmp, record)
    print(
        f"row {la}: {cut_now} tiles cut now in {cut_s:.0f} s ({plan['tiles']} with ground of {n_entries}); "
        f"sent {len(sent_chunks)} chunk files {sum(sent_chunks)} bytes ({sum(sent_chunks) / 1e9:.2f} GB) and "
        f"{len(sent_entries)} entries {sum(sent_entries)} bytes in {up_s:.0f} s; "
        f"row total {len(sizes) - n_entries} chunk files {totals['bytes']} bytes; verified, deleted {len(plan['delete'])} local chunks; "
        f"row wall {time.monotonic() - cut['t0']:.0f} s from cut start to record; {_free(stage) / 1e9:.0f} GB free",
        flush=True,
    )


def dry_run_row(stage: Path, la: int, workers: int) -> None:
    ground = stage / FOLDER
    if (ground / ".uploaded" / f"{la}.json").exists():
        print(f"row {la}: already uploaded, would skip")
        return
    entries_dir = ground / ".entries"
    have = len(list(entries_dir.glob(f"{row_prefix(la)}*.json"))) if entries_dir.is_dir() else 0
    drop = f", then delete the cached source of row {la + 1}" if la + 1 <= 89 else ""
    print(
        f"row {la}: {have}/360 entries in the stage; would cut the rest in {len(row_segments(workers))} segments on {workers} processes "
        f"{row_segments(workers)}{drop}"
    )
    plan = plan_row(la, entries_dir)
    sizes = plan["sizes"]
    n_entries = sum(1 for k in sizes if k.startswith(f"{KEY_PREFIX}.entries/"))
    print(
        f"  from what the stage holds now: {len(sizes) - n_entries} chunk files and {n_entries} entries, "
        f"{sum(sizes.values())} bytes, {plan['tiles']} tiles with ground; {len(plan['delete'])} local chunks to delete after the check"
    )
    for _, key in plan["upload"]:
        print(f"  {key} {sizes[key]}")
    for command in list_commands("<bucket>", "<r2_endpoint>", la):
        print("  " + shlex.join(command))
    tiles, entries = tiles_to_send(sizes, {})
    commands = upload_commands("<bucket>", "<r2_endpoint>", ground, tiles, entries)
    if not commands:
        print("  (no upload commands yet: the row's tiles are not cut; after the cut, one cp for the chunks and one for the entries)")
    for command in commands:
        print("  " + shlex.join(command))
    print(f"  the aws commands run with AWS_CONFIG_FILE={stage / AWS_CONFIG_NAME}: {aws_config_text()!r}")
    print("  then list again, compare, delete the row's chunks and write " + str(ground / ".uploaded" / f"{la}.json"))


def parse_rows(text: str) -> list[int]:
    a, b = (int(x) for x in text.split(","))
    if not (-90 <= a <= 89 and -90 <= b <= 89):
        raise SystemExit("--rows: latitude floors run from -90 to 89")
    return list(range(max(a, b), min(a, b) - 1, -1))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--stage", type=Path, required=True, help="the folder the rows are cut into (not out/closeup_pieces)")
    ap.add_argument("--rows", default="89,-90", metavar="LA0,LA1", help="latitude floors, both inclusive; cut north to south")
    ap.add_argument("--workers", type=int, default=8, help="processes cutting one row at once (default 8)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan; no tofu, no network, no cut, no deletion")
    args = ap.parse_args()
    refuse_stage(args.stage)
    refuse_generation()
    rows = parse_rows(args.rows)
    segments(args.workers)  # refuses fewer than one
    stage: Path = args.stage.resolve()
    if args.dry_run:
        print(
            f"rows {rows[0]}..{rows[-1]}: cut one at a time, north to south; each row's upload runs while the next row is cut (one upload at a time)"
        )
        for la in rows:
            dry_run_row(stage, la, args.workers)
        return
    stage.mkdir(parents=True, exist_ok=True)
    bucket = tofu_output("bucket_name")
    endpoint = tofu_output("r2_endpoint")
    env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
    config = stage / AWS_CONFIG_NAME
    config.write_text(aws_config_text())
    env["AWS_CONFIG_FILE"] = str(config)
    known = gp.known_tiles(WHICH)
    t0 = time.monotonic()
    release_rows(
        rows,
        lambda la: cut_phase(stage, la, args.workers, known),
        lambda la, cut: upload_phase(stage, la, cut, bucket, endpoint, env),
    )
    print(f"rows {rows[0]}..{rows[-1]} done in {time.monotonic() - t0:.0f} s; {_free(stage) / 1e9:.0f} GB free")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"upload failed: {error.cmd[:4]} exited {error.returncode}")
