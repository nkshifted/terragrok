"""The tile upload picks the right files and refuses a close-up list that doesn't match the tiles."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from deploy_tiles import child_env, public_closeups, read_closeup_ids, select_files  # noqa: E402


def test_ids_skip_blanks_and_comments(tmp_path):
    p = tmp_path / "ids.txt"
    p.write_text("# shipped\neverest\n\nfuji\n")
    assert read_closeup_ids(p) == ["everest", "fuji"]


def test_public_closeups_keeps_list_order():
    entries = [{"id": "earth_closeup_fuji"}, {"id": "earth_closeup_baikal_olkhon"}, {"id": "earth_closeup_everest"}]
    assert [e["id"] for e in public_closeups(entries, ["everest", "fuji"])] == [
        "earth_closeup_fuji",
        "earth_closeup_everest",
    ]


def test_public_closeups_refuses_unknown_id():
    with pytest.raises(SystemExit, match="matterhorn"):
        public_closeups([{"id": "earth_closeup_fuji"}], ["matterhorn"])


def test_select_files():
    names = [
        "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_manifest.json", "earth_overview.jpg",
        "earth_closeups.json", "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z",
        "earth_closeup_baikal_olkhon.json", "planet_s1_x.json", "tile_s1_x.json", "catalog.json",
    ]  # fmt: skip
    assert sorted(select_files(names, ["fuji"])) == sorted([
        "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_manifest.json", "earth_overview.jpg",
        "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z",
    ])  # fmt: skip


def test_select_files_refuses_missing_closeup():
    with pytest.raises(SystemExit, match="everest"):
        select_files(["earth_manifest.json"], ["everest"])


def test_child_env_drops_stray_aws_settings_and_sets_r2_keys():
    base = {
        "PATH": "/bin",
        "AWS_PROFILE": "p",
        "AWS_SESSION_TOKEN": "t",
        "AWS_DEFAULT_PROFILE": "d",
        "AWS_ACCESS_KEY_ID": "old",
    }
    env = child_env(base, "id", "secret")
    assert env == {
        "PATH": "/bin",
        "AWS_ACCESS_KEY_ID": "id",
        "AWS_SECRET_ACCESS_KEY": "secret",
        "AWS_DEFAULT_REGION": "auto",
    }
    assert "AWS_PROFILE" in base


from deploy_tiles import CACHE, INDEX_CACHE, piece_commands, piece_files, piece_headers, piece_key, piece_summary  # noqa: E402


def test_piece_headers():
    assert piece_headers("earth_x00_y02.climate.binz") == ("application/octet-stream", CACHE)
    assert piece_headers("ice/greenland/3_4.icez") == ("application/octet-stream", CACHE)
    assert piece_headers("index.json") == ("application/json", INDEX_CACHE)
    assert piece_headers("copernicus/index.json") == ("application/json", INDEX_CACHE)
    with pytest.raises(SystemExit):
        piece_headers("notes.txt")


def test_piece_key_keeps_relative_path():
    assert piece_key("copernicus/T/1_2.binz") == "closeup_pieces/copernicus/T/1_2.binz"


def _tree(tmp_path):
    for rel, n in {"index.json": 5, "copernicus/index.json": 3, "a.lakes.binz": 10, "ice/r/0_0.icez": 7, "copernicus/T/1_2.binz": 4}.items():
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x" * n)
    return piece_files(tmp_path)


def test_piece_files_summary_and_commands(tmp_path):
    files = _tree(tmp_path)
    assert sum(s for _, s in files) == 29
    summary = piece_summary(files)
    assert summary["application/octet-stream " + CACHE] == (3, 21)
    assert summary["application/json " + INDEX_CACHE] == (2, 8)
    commands = piece_commands("b", "e", tmp_path, files)
    flat = [" ".join(c) for c in commands]
    assert all("Content-Encoding" not in f and "content-encoding" not in f for f in flat)
    assert commands[0][:3] == ["aws", "s3", "sync"]
    assert flat[-1].count("s3://b/closeup_pieces/index.json") == 1  # root index last
    assert "s3://b/closeup_pieces/copernicus/index.json" in flat[1]


def test_piece_files_needs_index(tmp_path):
    (tmp_path / "a.binz").write_bytes(b"x")
    with pytest.raises(SystemExit):
        piece_files(tmp_path)


def test_root_index_is_uploaded_last_even_if_a_sub_index_sorts_after_it(tmp_path):
    for rel in ("index.json", "zzz/index.json", "a.binz"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    commands = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    assert commands[-1][3] == str(tmp_path / "index.json")
    assert commands[-2][3] == str(tmp_path / "zzz/index.json")


def test_piece_files_skips_dot_paths_and_tmp(tmp_path):
    for rel in ("index.json", "copernicus/.entries/a.json", ".hidden", "copernicus/b.json.tmp", "copernicus/T/1_2.binz"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    assert [r for r, _ in piece_files(tmp_path)] == ["copernicus/T/1_2.binz", "index.json"]


def test_upload_order_chunks_sub_indexes_root(tmp_path):
    for rel in ("index.json", "copernicus/index.json", "copernicus90/index.json", "a.json", "z.json", "a.binz"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    commands = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    sources = [c[3] for c in commands[1:]]
    assert commands[0][:3] == ["aws", "s3", "sync"]
    assert sources == [str(tmp_path / r) for r in ("a.json", "z.json", "copernicus/index.json", "copernicus90/index.json", "index.json")]


def test_only_uploads_a_ground_set_with_its_entries_and_not_the_root_index(tmp_path):
    for rel in ("index.json", "index7.json", "dry.binz", "ground90/NAME/0_0.binz", "ground90/.entries/NAME.json", "ground90/index.json",
                "ground30/NAME/0_0.binz", "ground90/.entries/NAME.json.tmp"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    only = ["ground90/", "index7.json"]
    files = piece_files(tmp_path, only=only)
    assert [rel for rel, _ in files] == ["ground90/.entries/NAME.json", "ground90/NAME/0_0.binz", "ground90/index.json", "index7.json"]
    assert piece_headers("ground90/.entries/NAME.json") == ("application/json", CACHE)
    assert piece_headers("index7.json") == ("application/json", INDEX_CACHE)
    cmds = piece_commands("b", "e", tmp_path, files, only=only)
    flat = [" ".join(c) for c in cmds]
    assert cmds[0][:3] == ["aws", "s3", "sync"]
    assert flat[0].count("--include ground90/*.binz") == 1 and "dry" not in flat[0] and "ground30" not in flat[0]
    assert "--include *.binz" not in flat[0]
    assert cmds[1][:3] == ["aws", "s3", "sync"] and flat[1].count("--include ground90/.entries/*.json") == 1  # entries: one sync, after the chunks
    assert "--content-type application/json" in flat[1] and f"--cache-control {CACHE}" in flat[1] and "*.binz" not in flat[1]
    assert [c[3] for c in cmds[2:]] == [str(tmp_path / r) for r in ("ground90/index.json", "index7.json")]
    assert len(cmds) == 4
    assert not any("dry.binz" in f or "closeup_pieces/index.json" in f for f in flat)
    assert cmds[-1][cmds[-1].index("--cache-control") + 1] == INDEX_CACHE


def test_only_needs_no_root_index_and_finds_nothing_to_upload_loudly(tmp_path):
    (tmp_path / "ground90").mkdir()
    (tmp_path / "ground90" / "index.json").write_bytes(b"x")
    assert [r for r, _ in piece_files(tmp_path, only=["ground90/"])] == ["ground90/index.json"]
    with pytest.raises(SystemExit):
        piece_files(tmp_path, only=["depth/"])


def test_only_refuses_a_prefix_that_is_not_a_folder_with_slash_or_an_existing_file(tmp_path):
    for rel in ("ground90/index.json", "index7.json"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    for bad in ("ground90", "ground", "index7", "ground30/", "depth/", "nothing.json"):
        with pytest.raises(SystemExit):
            piece_files(tmp_path, only=[bad])
    assert piece_files(tmp_path, only=["ground90/", "index7.json"])


def test_a_full_deploy_carries_each_ground_sets_entries_with_its_chunks(tmp_path):
    index7 = {"version": 7, "ground": {"30": {"folder": "ground30/"}, "90": {"folder": "ground90/"}}}
    for rel in ("index.json", "ground90/NAME/0_0.binz", "ground90/.entries/NAME.json", "ground90/.entries/NAME.json.tmp", "ground90/index.json",
                "ground30/.entries/OTHER.json", "copernicus/.entries/a.json", "copernicus/T/1_2.binz", ".hidden"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    (tmp_path / "index7.json").write_text(json.dumps(index7))
    files = piece_files(tmp_path)
    assert [r for r, _ in files] == ["copernicus/T/1_2.binz", "ground30/.entries/OTHER.json", "ground90/.entries/NAME.json", "ground90/NAME/0_0.binz",
                                     "ground90/index.json", "index.json", "index7.json"]
    cmds = piece_commands("b", "e", tmp_path, files)
    flat = [" ".join(c) for c in cmds]
    assert cmds[0][:3] == ["aws", "s3", "sync"] and "--include *.binz" in flat[0]  # the chunks first
    assert cmds[1][:3] == ["aws", "s3", "sync"]  # then the entries, in one sync
    assert "--include ground30/.entries/*.json" in flat[1] and "--include ground90/.entries/*.json" in flat[1] and "copernicus" not in flat[1]
    assert "--content-type application/json" in flat[1] and f"--cache-control {CACHE}" in flat[1]
    assert [c[3] for c in cmds[2:]] == [str(tmp_path / r) for r in ("ground90/index.json", "index.json", "index7.json")]  # no entry copied one by one


def test_a_full_deploy_without_index7_has_no_entries_to_carry(tmp_path):
    for rel in ("index.json", "ground90/.entries/NAME.json", "ground90/NAME/0_0.binz"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    files = piece_files(tmp_path)
    assert [r for r, _ in files] == ["ground90/NAME/0_0.binz", "index.json"]
    assert len(piece_commands("b", "e", tmp_path, files)) == 2
