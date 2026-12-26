"""Stage the Earth tiles for an upload: the Mercator bake and the polar bake, in one folder.

    uv run python scripts/stage_worlds.py MERCATOR_DIR POLAR_DIR STAGE_DIR
    uv run python scripts/deploy_tiles.py --worlds STAGE_DIR --dry-run

The two bakes live apart (the polar maps are baked into their own folder), and each has its own
earth_manifest.json: the Mercator one lists the tiles, the polar one only its `polar` key. STAGE_DIR
gets a symlink to every file the site reads from either folder, and one merged earth_manifest.json:
MERCATOR_DIR's, with POLAR_DIR's "polar" key added. Neither source folder is changed.

From MERCATOR_DIR: earth_x*, earth_overview.jpg, earth_closeup_* and earth_closeups.json (the upload
picks the public close-ups; it leaves the overviews, which only its --sea-ice sends). From POLAR_DIR: earth_n_x*, earth_s_x*, earth_overview_n.jpg and
earth_overview_s.jpg. Never the bake's bookkeeping (polar_sea_*.json) or temp files.

Refuses (exit 1, nothing made) when MERCATOR_DIR's manifest lists no tiles, POLAR_DIR's has no
"polar" key, or STAGE_DIR exists and is not empty.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

MANIFEST = "earth_manifest.json"
MERCATOR_PREFIXES = ("earth_x", "earth_closeup_")
MERCATOR_NAMES = ("earth_overview.jpg", "earth_closeups.json")
POLAR_PREFIXES = ("earth_n_x", "earth_s_x")
POLAR_NAMES = ("earth_overview_n.jpg", "earth_overview_s.jpg")


def _read_manifest(folder: Path) -> dict:
    path = folder / MANIFEST
    try:
        manifest = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        raise SystemExit(f"{path} is unreadable: {error}") from error
    if not isinstance(manifest, dict):
        raise SystemExit(f"{path} is not a manifest")
    return manifest


def _wanted(names: list[str], prefixes: tuple[str, ...], exact: tuple[str, ...]) -> list[str]:
    return [n for n in names if (n.startswith(prefixes) or n in exact) and ".tmp" not in n]


def staged_files(mercator: Path, polar: Path) -> list[tuple[str, Path]]:
    """(name in the stage, source path), sorted by name: the deployable files of both bakes."""

    def files(folder: Path) -> list[str]:
        return sorted(p.name for p in folder.iterdir() if p.is_file())

    picked = [(n, mercator / n) for n in _wanted(files(mercator), MERCATOR_PREFIXES, MERCATOR_NAMES)]
    picked += [(n, polar / n) for n in _wanted(files(polar), POLAR_PREFIXES, POLAR_NAMES)]
    return sorted(picked)


def merged_manifest(mercator: Path, polar: Path) -> dict:
    """MERCATOR_DIR's manifest with POLAR_DIR's "polar" key; SystemExit if either half is missing."""
    merc = _read_manifest(mercator)
    if not merc.get("tiles"):
        raise SystemExit(f"{mercator / MANIFEST} lists no tiles: is MERCATOR_DIR the Mercator bake?")
    pol = _read_manifest(polar)
    if not isinstance(pol.get("polar"), dict) or not pol["polar"]:
        raise SystemExit(f"{polar / MANIFEST} has no \"polar\" key: run earth_bake.py --polar n|s into it first")
    return {**merc, "polar": pol["polar"]}


def stage(mercator: Path, polar: Path, out: Path) -> dict[str, int]:
    """Make `out` and fill it; returns counts for the summary."""
    for folder in (mercator, polar):
        if not folder.is_dir():
            raise SystemExit(f"{folder} is not a folder")
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        raise SystemExit(f"{out} exists and is not empty: give a new folder")
    manifest = merged_manifest(mercator, polar)
    files = staged_files(mercator, polar)
    out.mkdir(parents=True, exist_ok=True)
    for name, source in files:
        (out / name).symlink_to(source.absolute())
    (out / MANIFEST).write_text(json.dumps(manifest))
    return {
        "mercator": sum(n.startswith(MERCATOR_PREFIXES) or n in MERCATOR_NAMES for n, _ in files),
        "polar": sum(n.startswith(POLAR_PREFIXES) or n in POLAR_NAMES for n, _ in files),
        "tiles": len(manifest["tiles"]),
        **{f"polar_{p}": len(v.get("tiles", [])) for p, v in sorted(manifest["polar"].items())},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mercator", type=Path, metavar="MERCATOR_DIR", help="the Mercator bake (viewer/public/worlds)")
    parser.add_argument("polar", type=Path, metavar="POLAR_DIR", help="the polar bake")
    parser.add_argument("stage", type=Path, metavar="STAGE_DIR", help="a new or empty folder to fill")
    args = parser.parse_args()
    counts = stage(args.mercator, args.polar, args.stage)
    polar_tiles = ", ".join(f"{k[-1]}: {v}" for k, v in counts.items() if k.startswith("polar_"))
    print(
        f"staged {counts['mercator']} Mercator files and {counts['polar']} polar files in {args.stage}; "
        f"manifest: {counts['tiles']} tiles, polar tiles {polar_tiles}"
    )


if __name__ == "__main__":
    main()
