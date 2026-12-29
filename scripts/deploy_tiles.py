"""Upload the Earth tiles to the R2 bucket and purge the zone cache.

Run `just deploy-tiles` after `tofu apply` in infra/cloudflare. `--dry-run` prints what
would be uploaded and touches neither the network nor tofu.

The Mercator and polar bakes live in separate folders: stage them into one first with
`scripts/stage_worlds.py MERCATOR_DIR POLAR_DIR STAGE_DIR`, then `--worlds STAGE_DIR`. The upload
refuses, before any aws call, a manifest that lists no Mercator tiles, and polar files whose pole the
manifest's "polar" key does not list. Order: the tiles' data, then the tiles' JSON, so a tile's JSON never
names a file that is not there yet; the close-up list and the manifest go last. aws s3 sync passes over a
changed file of the same size with an older date, so after it the bucket's checksums are compared with the
folder's, and the files that differ are sent again.

The public close-ups are kept in git, and a folder with old ones would put them back on the live site: the
upload fetches origin/main and refuses, before any aws call, close-up files that differ from it. Push a
re-baked close-up to main first. --dry-run compares with origin/main as last fetched.

The three overviews (the pictures the globe and the flat map show) are not part of this: only --sea-ice
sends them, painted. After baking one again, paint them again (experiments/earth_sea_ice.py --overviews)
and run --sea-ice. A new bucket needs one --sea-ice run.

A close-up pieces release (--closeup-pieces) sends what the site reads: the tile pieces, ice/ and
depth/, each ground set index7.json names (its chunks, its .entries and its index.json), and
index7.json last, with the five-minute cache. It needs index7.json. Nothing else at the top level
goes (no root index.json, dry.binz, copernicus/ or copernicus90/: the old path's files). Then deploy
the site; open tabs must be reloaded. No purge is needed for new keys.

--only PREFIX (repeatable, with --closeup-pieces) uploads just the files whose path under the pieces
folder starts with a prefix: ground90/, ground30/, depth/ or index7.json. The browser reads index7.json
and, per ground tile, ground<N>/.entries/<tile name>.json (the cutter writes it beside the chunks); a
full deploy carries the .entries of every ground set index7.json names, in one sync after the chunks,
as --only does for the sets it names. Order: the chunks (one aws s3 sync per folder, of that
folder alone), then the entries, then each set's index.json, then index7.json.

--regions DIR sends the natural regions (out/regions, made by experiments/earth_regions.py) under regions/:
the tiles' files, then index.json, then the cache is purged. It refuses a folder whose index is not whole.

--sea-ice DIR sends the sea ice (out/sea_ice, made by experiments/earth_sea_ice.py) to the bucket's root:
earth_sea_ice.u8z and the three overviews painted with it, and nothing else, then the cache is purged.
It refuses a folder that lacks one of the four, an ice file of the wrong size, or a picture that is not a
whole painted one.

--remove PREFIX (repeatable, with --closeup-pieces) deletes closeup_pieces/<PREFIX> from the bucket
(aws s3 rm --recursive for a folder prefix ending in /, aws s3 rm for a single file such as dry.binz),
then purges the cache. It refuses, before any aws call, an empty prefix, index7.json, depth/, ice/, a
ground set index7.json names, and anything inside those. Each command is printed with the endpoint
redacted. --dry-run prints them and calls nothing.

--generation N (default 1) names the tile generation: every key written, compared or removed, of every kind
above, is then under g<N>/ in the bucket. Generation 1 is the bucket's root. It must be the TILE_GENERATION
of viewer/src/earth/version.js that the site to be deployed reads; AGENTS.md says when to raise it.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLOSEUP_LIST = ROOT / "infra" / "public_closeups.txt"
TF_DIR = "infra/cloudflare"
CACHE = "public, max-age=3600"


def read_closeup_ids(path: Path) -> list[str]:
    lines = (line.strip() for line in path.read_text().splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def public_closeups(entries: list[dict], ids: list[str]) -> list[dict]:
    known = {e["id"] for e in entries}
    missing = [i for i in ids if f"earth_closeup_{i}" not in known]
    if missing:
        raise SystemExit(f"close-ups not in earth_closeups.json: {', '.join(missing)}")
    wanted = {f"earth_closeup_{i}" for i in ids}
    return [e for e in entries if e["id"] in wanted]


def generation_path(generation: int) -> str:
    """The bucket folder of a tile generation, as generationPath in viewer/src/earth/version.js."""
    return f"g{generation}/" if generation > 1 else ""


def generation_number(text: str) -> int:
    """--generation's value. argparse exits with status 2 on a refusal."""
    if not re.fullmatch(r"[0-9]+", text) or int(text) < 1:
        raise argparse.ArgumentTypeError(f"a whole number from 1, not {text!r}")
    return int(text)


def bucket_url(bucket: str, generation: int = 1) -> str:
    """Where a generation's keys go: every destination of an upload or a removal starts with this."""
    return f"s3://{bucket}/{generation_path(generation)}"


POLAR_TILES = ("earth_n_x", "earth_s_x")  # earth_<pole>_xII_yJJ.*; polar_sea_<pole>.json is bake bookkeeping and stays home
POLAR_OVERVIEWS = ("earth_overview_n.jpg", "earth_overview_s.jpg")


def select_files(names: list[str], ids: list[str]) -> list[str]:
    missing = [i for i in ids if f"earth_closeup_{i}.json" not in names]
    if missing:
        raise SystemExit(f"no earth_closeup_<id>.json for: {', '.join(missing)}")
    prefixes = tuple(f"earth_closeup_{i}." for i in ids)
    return [
        n
        for n in names
        if n != "earth_closeups.json"
        and (n.startswith(("earth_x", *POLAR_TILES)) or n == "earth_manifest.json" or n.startswith(prefixes))
    ]


def check_manifest(worlds: Path, selected: list[str]) -> dict:
    """SystemExit, before any aws call, unless worlds/earth_manifest.json lists Mercator tiles and,
    for each pole whose tiles or overview are among `selected` (the folder's file names), a `polar[pole]` with tiles. The live site
    reads an empty "tiles" as every tile open sea, and polar files without their manifest entry as
    a polar map of sea. Returns the manifest."""
    path = worlds / "earth_manifest.json"
    try:
        manifest = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        raise SystemExit(f"{path} is unreadable: {error}") from error
    if not manifest.get("tiles"):
        raise SystemExit(f"{path} lists no Mercator tiles: stage the worlds with scripts/stage_worlds.py first")
    polar = manifest.get("polar") if isinstance(manifest.get("polar"), dict) else {}
    # earth_<pole>_xII_yJJ.* and earth_overview_<pole>.jpg
    poles = sorted({n.split("_")[1] for n in selected if n.startswith(POLAR_TILES)} | {n[-5] for n in selected if n in POLAR_OVERVIEWS})
    missing = [p for p in poles if not (isinstance(polar.get(p), dict) and polar[p].get("tiles"))]
    if missing:
        raise SystemExit(f"{path} has no polar tiles for {', '.join(missing)} but its files are here: stage with scripts/stage_worlds.py, or bake --polar into the manifest")
    return manifest


WORLDS_IN_GIT = "viewer/public/worlds"
KEPT_REF = "origin/main"


def git(*args: str) -> bytes:
    result = subprocess.run(["git", *args], cwd=ROOT, capture_output=True)
    if result.returncode != 0:
        raise SystemExit(f"git {args[0]} failed, so the close-ups cannot be compared with {KEPT_REF}:\n{result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def git_blob_id(path: Path) -> str:
    data = path.read_bytes()
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def check_closeups(worlds: Path, ids: list[str], fetch: bool) -> None:
    """SystemExit unless the files of the public close-ups in `worlds`, and their entries in
    earth_closeups.json, are those of origin/main. `fetch` brings origin/main up to date first."""
    if not ids:
        return
    if fetch:
        git("fetch", "--quiet", "origin", "main")
    prefixes = tuple(f"earth_closeup_{i}." for i in ids)
    kept = {}
    for line in git("ls-tree", "-z", KEPT_REF, f"{WORLDS_IN_GIT}/").decode().split("\0"):
        if line:
            info, path = line.split("\t", 1)
            name = path.rsplit("/", 1)[-1]
            if name.startswith(prefixes):
                kept[name] = info.split()[2]
    here = {p.name: git_blob_id(p) for p in worlds.iterdir() if p.name.startswith(prefixes) and p.is_file()}
    differ = sorted(n for n in kept.keys() | here.keys() if kept.get(n) != here.get(n))
    kept_list = json.loads(git("show", f"{KEPT_REF}:{WORLDS_IN_GIT}/earth_closeups.json"))
    if public_closeups(json.loads((worlds / "earth_closeups.json").read_text()), ids) != public_closeups(kept_list, ids):
        differ.append("earth_closeups.json")
    if differ:
        raise SystemExit(f"{worlds}: {len(differ)} close-up files differ from {KEPT_REF}: {', '.join(differ)}. Take them from there, or push the new ones to main first")


MULTIPART = 8 * 1024 * 1024  # the aws CLI's default threshold and part size


def file_etag(path: Path) -> str:
    """The ETag the bucket gives this file when the aws CLI uploads it: its MD5, or for a file sent in
    parts the MD5 of the parts' MD5s and their count."""
    if path.stat().st_size < MULTIPART:
        return hashlib.md5(path.read_bytes()).hexdigest()
    with path.open("rb") as file:
        parts = [hashlib.md5(part).digest() for part in iter(lambda: file.read(MULTIPART), b"")]
    return f"{hashlib.md5(b''.join(parts)).hexdigest()}-{len(parts)}"


def bucket_etags(bucket: str, endpoint: str, env: dict[str, str], generation: int = 1) -> dict[str, str]:
    """{file name: ETag} of the generation's earth_ files in the bucket."""
    folder = generation_path(generation)
    command = ["aws", "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", f"{folder}earth_", "--endpoint-url", endpoint,
               "--query", "Contents[].{Key: Key, ETag: ETag}", "--output", "json"]  # fmt: skip
    listed = json.loads(subprocess.run(command, env=env, check=True, stdout=subprocess.PIPE, text=True).stdout) or []
    return {o["Key"].removeprefix(folder): o["ETag"].strip('"') for o in listed}


def resend_commands(bucket: str, endpoint: str, worlds: Path, selected: list[str], live: dict[str, str], generation: int = 1) -> list[list[str]]:
    """One aws s3 cp per file whose bucket copy is not the folder's, data before JSON. Not the manifest,
    which upload_commands always sends."""
    stale = [n for n in selected if n != "earth_manifest.json" and live.get(n) != file_etag(worlds / n)]
    return [
        ["aws", "s3", "cp", str(worlds / n), bucket_url(bucket, generation) + n, "--endpoint-url", endpoint, "--only-show-errors",
         "--cache-control", CACHE, "--content-type", "application/json" if n.endswith(".json") else "application/octet-stream"]
        for n in sorted(stale, key=lambda n: (n.endswith(".json"), n))
    ]  # fmt: skip


def upload_commands(bucket: str, endpoint: str, worlds: Path, ids: list[str], staged: Path, generation: int = 1) -> list[list[str]]:
    """The aws calls, one include per pattern. Later filters win, so their order matters. So does the
    calls' own: data, then the JSON that names it, then the close-up list and the manifest."""
    dest = bucket_url(bucket, generation)
    common = ["--endpoint-url", endpoint, "--only-show-errors"]

    def sync(includes: list[str], *tail: str) -> list[str]:
        flags = ["--exclude", "*"]
        for pattern in includes:
            flags += ["--include", pattern]
        return ["aws", "s3", "sync", str(worlds), dest, *common, *flags, *tail, "--cache-control", CACHE]

    closeups = [f"earth_closeup_{i}.*" for i in ids]
    polar_json = [f"{p}*.json" for p in POLAR_TILES]
    json_includes = ["earth_x*.json", *polar_json] + [
        p for i in ids for p in (f"earth_closeup_{i}.json", f"earth_closeup_{i}.*.json")
    ]
    return [
        sync(["earth_x*", *[f"{p}*" for p in POLAR_TILES], *closeups], "--exclude", "*.json", "--content-type", "application/octet-stream"),
        sync(json_includes, "--content-type", "application/json"),
        ["aws", "s3", "cp", str(staged / "earth_closeups.json"), dest + "earth_closeups.json", *common,
         "--cache-control", "no-cache", "--content-type", "application/json"],
        ["aws", "s3", "cp", str(worlds / "earth_manifest.json"), dest + "earth_manifest.json", *common,
         "--cache-control", "no-cache", "--content-type", "application/json"],
    ]  # fmt: skip


PIECES_PREFIX = "closeup_pieces/"
INDEX_CACHE = "public, max-age=300"  # the indexes change when pieces are re-cut; the tiles have no mutable file but no-cache ones
OCTET_SUFFIXES = (".binz", ".icez")


def piece_headers(rel: str) -> tuple[str, str]:
    """(Content-Type, Cache-Control) for a file under out/closeup_pieces. Never a Content-Encoding:
    the .binz/.icez/chunk files are gzip inside, and the browser unzips them itself."""
    if rel.endswith(".json"):
        return "application/json", INDEX_CACHE if rel == "index7.json" or rel.rsplit("/", 1)[-1] == "index.json" else CACHE
    if rel.endswith(OCTET_SUFFIXES):
        return "application/octet-stream", CACHE
    raise SystemExit(f"unexpected file in the close-up pieces: {rel}")


def piece_key(rel: str) -> str:
    return PIECES_PREFIX + rel


def ground_folders(folder: Path) -> tuple[str, ...]:
    """The ground set folders index7.json names ("ground30/", "ground90/"): the browser reads each one's
    per-tile .entries, so they travel with the chunks. None without an index7.json."""
    path = folder / "index7.json"
    if not path.is_file():
        return ()
    return tuple(sorted(s["folder"] for s in json.loads(path.read_text()).get("ground", {}).values()))


INDEX7_KEYS = ("tiles", "ice", "glaciers", "climateGrid", "ground", "depth")


def check_index7(folder: Path) -> None:
    """SystemExit unless folder/index7.json is a whole version 7 root index: a cut that stopped part
    way (before add_ice or add_climate_grid) leaves one without ice or climateGrid, which must not go live."""
    path = folder / "index7.json"
    try:
        index = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        raise SystemExit(f"{path} is unreadable: {error}") from error
    missing = [k for k in INDEX7_KEYS if k not in index]
    if index.get("version") != 7 or missing or not all("cog" in s for s in index["ground"].values()):
        raise SystemExit(f"{path} is incomplete (needs version 7, {', '.join(INDEX7_KEYS)}, and a cog in each ground set; missing: {', '.join(missing) or 'none'}): finish the cut first")


def piece_files(folder: Path, only: list[str] | None = None) -> list[tuple[str, int]]:
    """(relative path with /, size) of the files to upload under folder, sorted. With `only`, just the
    files whose path starts with one of those prefixes, the cutter's .entries folders included. Without
    it, index7.json needs to be there, and what goes is index7.json, the tile pieces at the top level
    (earth_x*.binz), ice/ and depth/, and each ground set index7.json names, with its .entries (the
    browser reads them; a recut changes them with the chunks). Dot paths and temp files never go."""
    if only is not None:
        for prefix in only:
            target = folder / prefix
            if not (target.is_dir() if prefix.endswith("/") else target.is_file()):
                raise SystemExit(f"--only {prefix}: not a folder (end it with /) or a file under {folder}")
    elif not (folder / "index7.json").is_file():
        raise SystemExit(f"{folder / 'index7.json'} is missing: cut the close-up pieces first")
    if (only is None or "index7.json" in only):
        check_index7(folder)
    grounds = ground_folders(folder) if only is None else ()

    def wanted(rel: Path) -> bool:
        if rel.suffix == ".tmp":
            return False
        if only is None:
            top = rel.parts[0]
            if len(rel.parts) == 3 and rel.parts[1] == ".entries" and f"{top}/" in grounds:  # <set>/.entries/<tile name>.json
                return True
            if any(part.startswith(".") for part in rel.parts):
                return False
            return rel.as_posix() == "index7.json" or (
                (len(rel.parts) == 1 and top.startswith("earth_x") and top.endswith(".binz")) or (len(rel.parts) > 1 and f"{top}/" in ("ice/", "depth/", *grounds))
            )
        return rel.as_posix().startswith(tuple(only)) and all(not part.startswith(".") or part == ".entries" for part in rel.parts)

    found = sorted((rel.as_posix(), p.stat().st_size) for p in folder.rglob("*") if p.is_file() for rel in [p.relative_to(folder)] if wanted(rel))
    if only is not None and not found:
        raise SystemExit(f"nothing under {folder} starts with {', '.join(only)}")
    return found


def piece_summary(files: list[tuple[str, int]]) -> dict[str, tuple[int, int]]:
    """{content type + cache: (count, bytes)} for the dry run."""
    out: dict[str, tuple[int, int]] = {}
    for rel, size in files:
        kind = " ".join(piece_headers(rel))
        n, b = out.get(kind, (0, 0))
        out[kind] = (n + 1, b + size)
    return out


def piece_commands(bucket: str, endpoint: str, folder: Path, files: list[tuple[str, int]], only: list[str] | None = None, generation: int = 1) -> list[list[str]]:
    """The aws calls: the unchanged-skipping sync of the pieces, then the index files last, so an index
    never names a piece that is not there yet. With `only`, one sync for each folder
    among them, of that folder alone (a file among them needs none). Without it, the includes are the allowed set
    piece_files picks (aws's * crosses /, so a bare *.binz would send dry.binz and copernicus/ too).
    index7.json is the very last."""
    if only is None:
        sources = [("", ["earth_x*.binz", "ice/*.icez", "depth/*.binz", *[f"{g}*.binz" for g in ground_folders(folder)]])]
    else:
        sources = [(prefix, [f"*{suffix}" for suffix in OCTET_SUFFIXES]) for prefix in only if prefix.endswith("/")]
    dest = bucket_url(bucket, generation) + PIECES_PREFIX
    common = ["--endpoint-url", endpoint, "--only-show-errors"]
    # Only files selected: no chunk sync, which would list every remote key to send nothing
    commands = [
        ["aws", "s3", "sync", str(folder / prefix), dest + prefix, *common, "--exclude", "*",
         *[a for pattern in includes for a in ("--include", pattern)],
         "--content-type", "application/octet-stream", "--cache-control", CACHE]
        for prefix, includes in sources
    ]  # fmt: skip
    def order(rel: str) -> int:
        return 2 if rel == "index7.json" else 1 if rel.endswith("index.json") else 0

    # The per-tile entries in one more sync (it also skips the unchanged ones), after the chunks they list
    entry_prefixes = sorted({rel.split(".entries/", 1)[0] for rel, _ in files if "/.entries/" in rel})
    if entry_prefixes:
        commands.append(
            ["aws", "s3", "sync", str(folder), dest, *common, "--exclude", "*",
             *[a for prefix in entry_prefixes for a in ("--include", f"{prefix}.entries/*.json")],
             "--content-type", "application/json", "--cache-control", CACHE]
        )  # fmt: skip
    jsons = sorted((rel for rel, _ in files if rel.endswith(".json") and "/.entries/" not in rel), key=order)
    for rel in jsons:  # other json first, then the sets' index.json, index7.json last
        ctype, cache = piece_headers(rel)
        commands.append(
            ["aws", "s3", "cp", str(folder / rel), bucket_url(bucket, generation) + piece_key(rel), *common,
             "--cache-control", cache, "--content-type", ctype]
        )  # fmt: skip
    return commands


def deploy_pieces(folder: Path, dry_run: bool, only: list[str] | None = None, generation: int = 1) -> None:
    to = generation_path(generation) + PIECES_PREFIX
    files = piece_files(folder, only)
    total = sum(size for _, size in files)
    if dry_run:
        print(f"close-up pieces under {to}{' (selection: ' + ', '.join(only) + ')' if only else ''}: {len(files)} files, {total} bytes ({total / 1e9:.2f} GB)")
        for kind, (n, b) in piece_summary(files).items():
            print(f"  {kind}: {n} files, {b} bytes")
        for prefix in only or []:
            n = [size for rel, size in files if rel.startswith(prefix)]
            print(f"  {prefix}: {len(n)} files, {sum(n)} bytes ({sum(n) / 1e9:.2f} GB)")
        for command in piece_commands("<bucket>", "<r2_endpoint>", folder, files, only, generation):
            print(shlex.join(command))
        return
    print(f"uploading {len(files)} files, {total} bytes ({total / 1e9:.2f} GB) to {to}")
    bucket = tofu_output("bucket_name")
    endpoint = tofu_output("r2_endpoint")
    env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
    for command in piece_commands(bucket, endpoint, folder, files, only, generation):
        subprocess.run(command, env=env, check=True)
    print(f"uploaded the close-up pieces to {bucket}/{to}")


REMOVE_FILE_SUFFIXES = (".json", ".binz", ".icez")


def check_remove(folder: Path, prefixes: list[str]) -> None:
    """SystemExit, before any aws call, for a --remove prefix that could take a live file or more than
    asked: empty, with a wildcard or a .., not a folder ending in / or a single file (.json, .binz or
    .icez), or index7.json, ice/, depth/ or a ground set index7.json names (or anything inside them).
    Needs folder/index7.json, for the ground sets."""
    if not (folder / "index7.json").is_file():
        raise SystemExit(f"--remove needs {folder / 'index7.json'}: it names the live ground sets, which are never removed")
    try:
        ground = json.loads((folder / "index7.json").read_text()).get("ground")
    except (OSError, ValueError) as error:
        raise SystemExit(f"--remove: {folder / 'index7.json'} is unreadable: {error}") from error
    if not isinstance(ground, dict) or not ground:
        raise SystemExit(f"--remove: {folder / 'index7.json'} names no ground sets, so the live ones cannot be protected")
    live =("index7.json", "ice/", "depth/", *ground_folders(folder))
    for prefix in prefixes:
        if not prefix or prefix.startswith("/") or "*" in prefix or ".." in prefix.split("/"):
            raise SystemExit(f"--remove {prefix!r}: give a folder under closeup_pieces/ ending in /, or one file")
        if not prefix.endswith("/") and not prefix.endswith(REMOVE_FILE_SUFFIXES):
            raise SystemExit(f"--remove {prefix}: end a folder with /; a file must end in {', '.join(REMOVE_FILE_SUFFIXES)}")
        hit = next((p for p in live if prefix.startswith(p)), None)
        if hit is None and prefix.endswith("/"):
            hit = next((p for p in live if p.startswith(prefix)), None)  # a parent of a live folder
        if hit is not None:
            raise SystemExit(f"--remove {prefix}: {hit} is live (index7.json or a folder it names, ice/ or depth/)")


def remove_commands(bucket: str, endpoint: str, prefixes: list[str], generation: int = 1) -> list[list[str]]:
    """One aws s3 rm per prefix: --recursive for a folder, a plain rm for a file."""
    common = ["--endpoint-url", endpoint, "--only-show-errors"]
    return [
        ["aws", "s3", "rm", f"{bucket_url(bucket, generation)}{PIECES_PREFIX}{prefix}", *(["--recursive"] if prefix.endswith("/") else []), *common]
        for prefix in prefixes
    ]


def remove_pieces(folder: Path, prefixes: list[str], dry_run: bool, generation: int = 1) -> None:
    check_remove(folder, prefixes)
    shown = remove_commands("<bucket>", "<r2_endpoint>", prefixes, generation)  # what is printed: the real endpoint has the account id in it
    if dry_run:
        for command in shown:
            print(shlex.join(command))
        print("then: purge the zone cache (purge_everything)")
        return
    bucket = tofu_output("bucket_name")
    endpoint = tofu_output("r2_endpoint")
    env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
    for command, line in zip(remove_commands(bucket, endpoint, prefixes, generation), shown):
        print(shlex.join(line).replace("<bucket>", bucket), flush=True)
        subprocess.run(command, env=env, check=True)
    purge_cache(tofu_output("zone_id"), tofu_output("deploy_token"))
    print(f"removed {', '.join(prefixes)} under {generation_path(generation)}{PIECES_PREFIX} and purged the cache")


REGIONS_PREFIX = "regions/"


def check_regions(folder: Path) -> dict[str, list[int]]:
    """The tiles folder/index.json lists, by id. SystemExit, before any aws call, unless it is an index
    the explorer can read and every tile of two or more regions has its file."""
    path = folder / "index.json"
    try:
        index = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        raise SystemExit(f"{path} is unreadable: {error}") from error
    if not isinstance(index, dict) or index.get("version") != 1:
        raise SystemExit(f"{path} is not a version 1 index of regions")
    biomes = index.get("biomes")
    if index.get("n") != 256 or not isinstance(biomes, list) or len(biomes) != 848:
        raise SystemExit(f"{path} needs n 256 and a list of 848 biomes: the explorer reads no other")
    tiles = index.get("tiles")
    if not tiles:
        raise SystemExit(f"{path} lists no tiles: make the regions first (experiments/earth_regions.py)")
    missing = [t for t, codes in tiles.items() if len(codes) > 1 and not (folder / f"{t}.u8z").is_file()]
    if missing:
        raise SystemExit(f"{path} lists {len(missing)} tiles of two or more regions with no file: {', '.join(missing[:5])}")
    return tiles


def region_commands(bucket: str, endpoint: str, folder: Path, generation: int = 1) -> list[list[str]]:
    """The aws calls: the tiles' files, then the index that names them. The index by cp: sync can pass
    over a changed file of the same size."""
    dest = bucket_url(bucket, generation) + REGIONS_PREFIX
    common = ["--endpoint-url", endpoint, "--only-show-errors"]
    return [
        ["aws", "s3", "sync", str(folder), dest, *common, "--exclude", "*", "--include", "earth_*.u8z",
         "--content-type", "application/octet-stream", "--cache-control", CACHE],
        ["aws", "s3", "cp", str(folder / "index.json"), dest + "index.json", *common,
         "--cache-control", "no-cache", "--content-type", "application/json"],
    ]  # fmt: skip


def deploy_regions(folder: Path, dry_run: bool, generation: int = 1) -> None:
    to = generation_path(generation) + REGIONS_PREFIX
    tiles = check_regions(folder)
    sizes = [p.stat().st_size for p in folder.glob("earth_*.u8z")]
    print(f"regions under {to}: {len(sizes)} tile files, {sum(sizes)} bytes, and an index of {len(tiles)} tiles")
    if dry_run:
        for command in region_commands("<bucket>", "<r2_endpoint>", folder, generation):
            print(shlex.join(command))
        print("then: purge the zone cache (purge_everything)")
        return
    bucket = tofu_output("bucket_name")
    endpoint = tofu_output("r2_endpoint")
    env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
    for command in region_commands(bucket, endpoint, folder, generation):
        subprocess.run(command, env=env, check=True)
    purge_cache(tofu_output("zone_id"), tofu_output("deploy_token"))
    print(f"uploaded the regions to {bucket}/{to} and purged the cache")


SEA_ICE_FILE = "earth_sea_ice.u8z"
SEA_ICE_BYTES = 448 * 448 * 2  # unpacked: experiments/earth_sea_ice.py's two planes
PAINTED = b"terragrok sea ice"  # earth_sea_ice.PAINTED, the painted pictures' JPEG comment


def is_painted(path: Path) -> bool:
    """A whole JPEG with the painter's comment in its head."""
    data = path.read_bytes()
    return data.startswith(b"\xff\xd8") and PAINTED in data[:1024] and data.endswith(b"\xff\xd9")


def check_sea_ice(folder: Path) -> list[Path]:
    """The four files to send. SystemExit, before any aws call, unless all are there and the ice file
    is whole: the explorer would show open sea for a bad one."""
    files = [folder / name for name in (SEA_ICE_FILE, "earth_overview.jpg", *POLAR_OVERVIEWS)]
    missing = [p.name for p in files if not p.is_file()]
    if missing:
        raise SystemExit(f"{folder} lacks {', '.join(missing)}: make them with experiments/earth_sea_ice.py")
    try:
        size = len(gzip.decompress(files[0].read_bytes()))
    except (OSError, EOFError, zlib.error) as error:
        raise SystemExit(f"{files[0]} does not unpack: {error}") from error
    if size != SEA_ICE_BYTES:
        raise SystemExit(f"{files[0]} unpacks to {size} bytes, not 448 x 448 x 2")
    bad = [p.name for p in files[1:] if not is_painted(p)]
    if bad:
        raise SystemExit(f"{folder}: not whole painted pictures: {', '.join(bad)}: make them with experiments/earth_sea_ice.py --overviews")
    return files


def sea_ice_commands(bucket: str, endpoint: str, files: list[Path], generation: int = 1) -> list[list[str]]:
    """The aws calls. By cp: sync can pass over a changed file of the same size."""
    common = ["--endpoint-url", endpoint, "--only-show-errors"]
    return [
        ["aws", "s3", "cp", str(path), bucket_url(bucket, generation) + path.name, *common,
         "--cache-control", CACHE, "--content-type", "image/jpeg" if path.suffix == ".jpg" else "application/octet-stream"]
        for path in files
    ]  # fmt: skip


def deploy_sea_ice(folder: Path, dry_run: bool, generation: int = 1) -> None:
    files = check_sea_ice(folder)
    print(f"sea ice: {len(files)} files, {sum(p.stat().st_size for p in files)} bytes")
    if dry_run:
        for command in sea_ice_commands("<bucket>", "<r2_endpoint>", files, generation):
            print(shlex.join(command))
        print("then: purge the zone cache (purge_everything)")
        return
    bucket = tofu_output("bucket_name")
    endpoint = tofu_output("r2_endpoint")
    env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
    for command in sea_ice_commands(bucket, endpoint, files, generation):
        subprocess.run(command, env=env, check=True)
    purge_cache(tofu_output("zone_id"), tofu_output("deploy_token"))
    print(f"uploaded the sea ice to {(bucket + '/' + generation_path(generation)).rstrip('/')} and purged the cache")


def child_env(base: dict[str, str], access_key_id: str, secret_access_key: str) -> dict[str, str]:
    """The upload's environment: R2 keys set, stray AWS settings that could break R2 auth dropped."""
    env = {k: v for k, v in base.items() if k not in ("AWS_PROFILE", "AWS_SESSION_TOKEN", "AWS_DEFAULT_PROFILE")}
    env.update(
        AWS_ACCESS_KEY_ID=access_key_id,
        AWS_SECRET_ACCESS_KEY=secret_access_key,
        AWS_DEFAULT_REGION="auto",
    )
    return env


def tofu_output(name: str) -> str:
    result = subprocess.run(
        ["tofu", f"-chdir={TF_DIR}", "output", "-raw", name], cwd=ROOT, capture_output=True, text=True
    )
    if result.returncode != 0:
        raise SystemExit(f"tofu output {name} failed (has `tofu apply` run?):\n{result.stderr.strip()}")
    return result.stdout.strip()


def purge_cache(zone_id: str, token: str) -> None:
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/zones/{zone_id}/purge_cache",
        data=json.dumps({"purge_everything": True}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"cache purge failed: HTTP {error.code} {error.read().decode(errors='replace')}") from error
    if not body.get("success"):
        raise SystemExit(f"cache purge failed: {body.get('errors')}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worlds", type=Path, default=ROOT / "viewer/public/worlds")
    parser.add_argument("--dry-run", action="store_true", help="print the plan; no tofu, no network")
    parser.add_argument("--closeup-pieces", type=Path, help="upload this folder (out/closeup_pieces) under closeup_pieces/ instead of the tiles")
    parser.add_argument("--only", action="append", metavar="PREFIX", help="with --closeup-pieces: upload only the files under this prefix (ground90/, depth/, ground30/, index7.json); repeatable")
    parser.add_argument("--remove", action="append", metavar="PREFIX", help="with --closeup-pieces: delete closeup_pieces/PREFIX from the bucket (a folder ending in /, or one file), then purge the cache; repeatable")
    parser.add_argument("--regions", type=Path, metavar="DIR", help="upload this folder (out/regions) under regions/ instead of the tiles, then purge the cache")
    parser.add_argument("--sea-ice", type=Path, metavar="DIR", help="upload the sea ice file and the painted overviews of this folder (out/sea_ice), then purge the cache")
    parser.add_argument("--generation", type=generation_number, default=1, metavar="N", help="the tile generation to write to: from 2 on, under g<N>/ in the bucket (default 1, the root)")
    args = parser.parse_args()
    if args.sea_ice and (args.regions or args.closeup_pieces or args.only or args.remove):
        parser.error("--sea-ice goes alone")
    if args.sea_ice:
        deploy_sea_ice(args.sea_ice, args.dry_run, args.generation)
        return
    if args.regions and (args.closeup_pieces or args.only or args.remove):
        parser.error("--regions goes alone")
    if args.regions:
        deploy_regions(args.regions, args.dry_run, args.generation)
        return
    if (args.only or args.remove) and not args.closeup_pieces:
        parser.error("--only and --remove need --closeup-pieces")
    if args.only and args.remove:
        parser.error("--only and --remove do not go together")
    if args.remove:
        remove_pieces(args.closeup_pieces, args.remove, args.dry_run, args.generation)
        return
    if args.closeup_pieces:
        deploy_pieces(args.closeup_pieces, args.dry_run, args.only, args.generation)
        return
    worlds: Path = args.worlds

    if not (worlds / "earth_manifest.json").is_file():
        raise SystemExit(f"{worlds / 'earth_manifest.json'} is missing: bake the Earth tiles first")

    ids = read_closeup_ids(CLOSEUP_LIST)
    names = sorted(p.name for p in worlds.iterdir() if p.is_file())
    manifest = check_manifest(worlds, names)
    selected = select_files(names, ids)
    check_closeups(worlds, ids, fetch=not args.dry_run)
    entries = public_closeups(json.loads((worlds / "earth_closeups.json").read_text()), ids)

    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp)
        (staged / "earth_closeups.json").write_text(json.dumps(entries))

        if args.dry_run:
            tiles = [n for n in selected if n.startswith("earth_x")]
            closeup_files = [n for n in selected if n.startswith("earth_closeup_")]
            polar = [n for n in selected if n.startswith(POLAR_TILES)]
            print(f"earth_x files: {len(tiles)}")
            print(f"polar tile files: {len(polar)}")
            polar_tiles = ", ".join(f"{p}: {len(v.get('tiles', []))}" for p, v in sorted((manifest.get("polar") or {}).items()))
            print(f"manifest: 1 ({len(manifest['tiles'])} Mercator tiles; polar tiles {polar_tiles or 'none'})")
            print(f"close-up files: {len(closeup_files)} ({len(ids)} close-ups)")
            print(f"earth_closeups.json: {len(entries)} entries: {', '.join(e['id'] for e in entries)}")
            *syncs, closeup_list, manifest_cp = upload_commands("<bucket>", "<r2_endpoint>", worlds, ids, staged, args.generation)
            for command in syncs:
                print(shlex.join(command))
            print("then: compare the bucket's checksums with the folder's and send the files that differ")
            for command in (closeup_list, manifest_cp):
                print(shlex.join(command))
            print("then: purge the zone cache (purge_everything)")
            return

        bucket = tofu_output("bucket_name")
        endpoint = tofu_output("r2_endpoint")
        env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
        *syncs, closeup_list, manifest_cp = upload_commands(bucket, endpoint, worlds, ids, staged, args.generation)
        for command in syncs:
            subprocess.run(command, env=env, check=True)
        resend = resend_commands(bucket, endpoint, worlds, selected, bucket_etags(bucket, endpoint, env, args.generation), args.generation)
        print(f"the sync passed over {len(resend)} files that differ from the bucket's; sending them")
        for command in (*resend, closeup_list, manifest_cp):
            subprocess.run(command, env=env, check=True)

    purge_cache(tofu_output("zone_id"), tofu_output("deploy_token"))
    print(f"uploaded {len(selected) + 1} files to {(bucket + '/' + generation_path(args.generation)).rstrip('/')} and purged the cache")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"upload failed: {error.cmd[:4]} exited {error.returncode}")
