"""The comparison's verdict on a refused place: only the refusal the places file names is allowed."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import compare_closeup_bakes as ccb
from earth_closeup import SEA_TOO_DEEP

LIMIT = {"name": "big", "browserRefuses": "over the limit", "error": "too much ground data"}
SEA = {"name": "cliffs", "bothRefuse": "deep sea beside high ground", "error": SEA_TOO_DEEP}


def test_browser_refusal_must_be_the_named_one():
    js = "there is too much ground data to fetch for a close-up this big (25.4 MB, over 25 MB): try a smaller one"
    assert ccb.allowed_refusal(LIMIT, None, js) == "over the limit"
    assert ccb.allowed_refusal(LIMIT, None, "the piece x could not be loaded") is None  # any other error is not allowed
    assert ccb.allowed_refusal(LIMIT, "ValueError: boom", js) is None  # a Python failure never is
    assert ccb.allowed_refusal({"name": "plain"}, None, js) is None


def test_both_sides_must_refuse_with_the_sea_message():
    assert ccb.allowed_refusal(SEA, f"ReliefTooGreat: {SEA_TOO_DEEP}", SEA_TOO_DEEP) == "deep sea beside high ground"
    assert ccb.allowed_refusal(SEA, f"ReliefTooGreat: {SEA_TOO_DEEP}", None) is None  # the browser baked it
    assert ccb.allowed_refusal(SEA, None, SEA_TOO_DEEP) is None  # Python baked it
    assert ccb.allowed_refusal(SEA, f"ReliefTooGreat: {SEA_TOO_DEEP}", "relief too great for the packed heights") is None


def test_the_places_file_names_its_refusals():
    sea = [p for p in ccb.PLACES.values() if "bothRefuse" in p]
    assert sea and all(p["error"] == SEA_TOO_DEEP and p["km"] <= 10 for p in sea)
    assert all("error" in p for p in ccb.PLACES.values() if "browserRefuses" in p)


def test_the_ice_file_counts_and_neither_side_having_one_agrees(tmp_path):
    from gzip import compress

    py, js = tmp_path / "py", tmp_path / "js"
    for d, stem in ((py, "earth_closeup_x."), (js, "")):
        d.mkdir()
        for f in ("height.u16z", "masks.u8z", "climate.u8z"):
            (d / f"{stem}{f}").write_bytes(compress(b"same"))
        for f in ("rivers.json", "lakes.json", "json"):
            (d / f"{stem}{f}").write_text("{}")
    ice = lambda: ccb.compare_files(py, "earth_closeup_x.", js)["ice.u8z"]["content_equal"]  # noqa: E731
    assert ice()
    (py / "earth_closeup_x.ice.u8z").write_bytes(compress(b"ice"))
    assert not ice()  # one side only
    (js / "ice.u8z").write_bytes(compress(b"other"))
    assert not ice()
    (js / "ice.u8z").write_bytes(compress(b"ice", 1))
    assert ice()
