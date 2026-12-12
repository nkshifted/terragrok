"""Deleting close-ups made from the explorer (earth_closeup.delete_closeup), and the list's kept flag."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_closeup import CLOSEUP_SUFFIXES, delete_closeup, write_manifest  # noqa: E402


def _make(worlds: Path, name: str, km: float = 45.0) -> None:
    wid = f"earth_closeup_{name}"
    for suffix in CLOSEUP_SUFFIXES[1:6]:
        (worlds / f"{wid}{suffix}").write_bytes(b"x")
    (worlds / f"{wid}.json").write_text(json.dumps({"closeup": {"name": name.title(), "latDeg": 1.0, "lonDeg": 2.0, "km": km}}))


def test_the_list_marks_the_close_ups_that_ship_with_the_project(tmp_path):
    _make(tmp_path, "matterhorn")
    _make(tmp_path, "kineret")
    listed = {c["id"]: c for c in write_manifest(tmp_path)}
    assert listed["earth_closeup_matterhorn"]["kept"] is True
    assert "kept" not in listed["earth_closeup_kineret"]


def test_delete_removes_the_files_and_the_line_and_nothing_else(tmp_path):
    _make(tmp_path, "kineret")
    _make(tmp_path, "kineret90", km=90.0)  # shares the name's start: must be left alone
    write_manifest(tmp_path)
    result = delete_closeup("earth_closeup_kineret", tmp_path)
    assert sorted(result["deleted"]) == sorted(f"earth_closeup_kineret{s}" for s in CLOSEUP_SUFFIXES[:6])
    assert not list(tmp_path.glob("earth_closeup_kineret.*"))
    assert len(list(tmp_path.glob("earth_closeup_kineret90.*"))) == 6
    listed = json.loads((tmp_path / "earth_closeups.json").read_text())
    assert [c["id"] for c in listed] == ["earth_closeup_kineret90"]


def test_delete_refuses_kept_close_ups_and_other_files(tmp_path):
    _make(tmp_path, "matterhorn")
    with pytest.raises(ValueError, match="ships with the project"):
        delete_closeup("earth_closeup_matterhorn", tmp_path)
    for bad in ("earth_closeup_../x", "earth_manifest", "earth_closeup_", "earth_x41_y28"):
        with pytest.raises(ValueError):
            delete_closeup(bad, tmp_path)
    with pytest.raises(FileNotFoundError):
        delete_closeup("earth_closeup_nowhere", tmp_path)
    assert len(list(tmp_path.glob("earth_closeup_matterhorn.*"))) == 6
