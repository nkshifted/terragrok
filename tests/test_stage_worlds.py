"""Staging the Mercator and polar bakes into one folder for the upload."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from stage_worlds import stage  # noqa: E402

MERC_FILES = [
    "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_x41_y28.ice.u8z", "earth_overview.jpg", "earth_closeups.json",
    "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z",
    # not the Earth's, or not deployable from here
    "catalog.json", "planet_s1_x.json", "tile_s1_x.json", "earth_n_x01_y01.json", "earth_x40_y30.json.123.tmp",
]  # fmt: skip
POLAR_FILES = [
    "earth_n_x17_y17.json", "earth_n_x17_y17.height.u16z", "earth_n_x01_y01.ice.u8z", "earth_s_x03_y04.masks.u8z",
    "earth_overview_n.jpg", "earth_overview_s.jpg",
    # the bake's bookkeeping, and things that are not polar tiles
    "polar_sea_n.json", "polar_sea_s.json", "earth_n_x17_y17.json.99.tmp", "earth_x40_y30.json", "earth_overview.jpg",
]  # fmt: skip
MERC_MANIFEST = {"grid": 80, "tilePx": 2048, "tiles": [[40, 30], [41, 30]]}
POLAR_MANIFEST = {"grid": 80, "tiles": [], "polar": {"n": {"grid": 35, "tiles": [[17, 17]]}, "s": {"grid": 35, "tiles": [[3, 4], [17, 17]]}}}


def _bakes(tmp_path, merc_manifest=MERC_MANIFEST, polar_manifest=POLAR_MANIFEST):
    merc, polar = tmp_path / "merc", tmp_path / "polar"
    for folder, names, manifest in ((merc, MERC_FILES, merc_manifest), (polar, POLAR_FILES, polar_manifest)):
        folder.mkdir()
        for n in names:
            (folder / n).write_text(f"{folder.name}:{n}")
        (folder / "earth_manifest.json").write_text(json.dumps(manifest))
    return merc, polar


def test_stage_links_every_deployable_file_and_merges_the_manifest(tmp_path):
    merc, polar = _bakes(tmp_path)
    out = tmp_path / "stage"
    counts = stage(merc, polar, out)
    names = sorted(p.name for p in out.iterdir())
    assert names == sorted([
        "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_x41_y28.ice.u8z", "earth_overview.jpg", "earth_closeups.json",
        "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z",
        "earth_n_x17_y17.json", "earth_n_x17_y17.height.u16z", "earth_n_x01_y01.ice.u8z", "earth_s_x03_y04.masks.u8z",
        "earth_overview_n.jpg", "earth_overview_s.jpg", "earth_manifest.json",
    ])  # fmt: skip
    for p in out.iterdir():
        if p.name == "earth_manifest.json":
            assert not p.is_symlink()
            continue
        assert p.is_symlink() and p.resolve().is_absolute()
        # Mercator's files from the Mercator bake, polar ones from the polar bake
        want = "polar" if p.name.startswith(("earth_n_", "earth_s_", "earth_overview_")) else "merc"
        assert p.read_text() == f"{want}:{p.name}"
    manifest = json.loads((out / "earth_manifest.json").read_text())
    assert manifest == {**MERC_MANIFEST, "polar": POLAR_MANIFEST["polar"]}
    assert counts == {"mercator": 7, "polar": 6, "tiles": 2, "polar_n": 1, "polar_s": 2}
    # The sources are untouched
    assert json.loads((merc / "earth_manifest.json").read_text()) == MERC_MANIFEST
    assert json.loads((polar / "earth_manifest.json").read_text()) == POLAR_MANIFEST


def test_stage_into_an_existing_empty_folder(tmp_path):
    merc, polar = _bakes(tmp_path)
    out = tmp_path / "stage"
    out.mkdir()
    stage(merc, polar, out)
    assert (out / "earth_manifest.json").is_file()


@pytest.mark.parametrize(
    ("merc_manifest", "polar_manifest", "message"),
    [
        ({"grid": 80, "tiles": []}, POLAR_MANIFEST, "lists no tiles"),
        ({"grid": 80}, POLAR_MANIFEST, "lists no tiles"),
        (POLAR_MANIFEST, POLAR_MANIFEST, "lists no tiles"),  # the two folders swapped
        (MERC_MANIFEST, MERC_MANIFEST, "no \"polar\" key"),
        (MERC_MANIFEST, {"tiles": [], "polar": {}}, "no \"polar\" key"),
    ],
)
def test_stage_refuses_a_manifest_without_its_half(tmp_path, merc_manifest, polar_manifest, message):
    merc, polar = _bakes(tmp_path, merc_manifest, polar_manifest)
    out = tmp_path / "stage"
    with pytest.raises(SystemExit, match=message):
        stage(merc, polar, out)
    assert not out.exists()


def test_stage_refuses_a_folder_that_is_not_empty(tmp_path):
    merc, polar = _bakes(tmp_path)
    out = tmp_path / "stage"
    out.mkdir()
    (out / "earth_manifest.json").write_text("{}")
    with pytest.raises(SystemExit, match="not empty"):
        stage(merc, polar, out)
    assert (out / "earth_manifest.json").read_text() == "{}"


def test_the_command_exits_non_zero_with_the_reason(tmp_path):
    merc, polar = _bakes(tmp_path, polar_manifest=MERC_MANIFEST)
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "stage_worlds.py"), str(merc), str(polar), str(tmp_path / "stage")],
        capture_output=True, text=True,
    )  # fmt: skip
    assert result.returncode != 0
    assert "polar" in result.stderr


def test_the_command_prints_what_it_staged(tmp_path):
    merc, polar = _bakes(tmp_path)
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "stage_worlds.py"), str(merc), str(polar), str(tmp_path / "stage")],
        capture_output=True, text=True, check=True,
    )  # fmt: skip
    assert "staged 7 Mercator files and 6 polar files" in result.stdout
    assert "manifest: 2 tiles, polar tiles n: 1, s: 2" in result.stdout
