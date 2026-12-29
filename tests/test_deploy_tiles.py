"""The tile upload picks the right files and refuses a close-up list that doesn't match the tiles."""

from __future__ import annotations

import gzip
import json
import shlex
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
        "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_manifest.json",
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


from deploy_tiles import (  # noqa: E402
    CACHE,
    INDEX_CACHE,
    check_remove,
    piece_commands,
    piece_files,
    piece_headers,
    piece_key,
    piece_summary,
    remove_commands,
)


def test_piece_headers():
    assert piece_headers("earth_x00_y02.climate.binz") == ("application/octet-stream", CACHE)
    assert piece_headers("ice/greenland/3_4.icez") == ("application/octet-stream", CACHE)
    assert piece_headers("index7.json") == ("application/json", INDEX_CACHE)
    assert piece_headers("ground30/index.json") == ("application/json", INDEX_CACHE)
    with pytest.raises(SystemExit):
        piece_headers("notes.txt")


def test_piece_key_keeps_relative_path():
    assert piece_key("ground30/T/1_2.binz") == "closeup_pieces/ground30/T/1_2.binz"


def whole_index7(**changes):
    index = {"version": 7, "tiles": {}, "ice": {}, "glaciers": {}, "climateGrid": {}, "depth": {"index": "depth/index.json"},
             "ground": {"30": {"folder": "ground30/", "cog": 10}, "90": {"folder": "ground90/", "cog": 30}}}
    return json.dumps({**index, **changes})


INDEX7 = whole_index7()


def _tree(tmp_path):
    for rel, n in {"ground30/index.json": 3, "earth_x00_y00.lakes.binz": 10, "ice/r/0_0.icez": 7, "ground30/T/1_2.binz": 4}.items():
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x" * n)
    (tmp_path / "index7.json").write_text(INDEX7)
    return piece_files(tmp_path)


def test_piece_files_summary_and_commands(tmp_path):
    files = _tree(tmp_path)
    assert sum(s for _, s in files) == 24 + len(INDEX7)
    summary = piece_summary(files)
    assert summary["application/octet-stream " + CACHE] == (3, 21)
    assert summary["application/json " + INDEX_CACHE] == (2, 3 + len(INDEX7))
    commands = piece_commands("b", "e", tmp_path, files)
    flat = [" ".join(c) for c in commands]
    assert all("Content-Encoding" not in f and "content-encoding" not in f for f in flat)
    assert commands[0][:3] == ["aws", "s3", "sync"]
    assert flat[-1].count("s3://b/closeup_pieces/index7.json") == 1  # root index last
    assert "s3://b/closeup_pieces/ground30/index.json" in flat[1]


def test_piece_files_needs_index7(tmp_path):
    (tmp_path / "a.binz").write_bytes(b"x")
    with pytest.raises(SystemExit):
        piece_files(tmp_path)


def test_root_index_is_uploaded_last_even_if_a_sub_index_sorts_after_it(tmp_path):
    _touch(tmp_path, ["ground90/zzz/index.json", "ground90/a.binz"])
    (tmp_path / "index7.json").write_text(INDEX7)
    commands = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    assert commands[-1][3] == str(tmp_path / "index7.json")


def test_piece_files_skips_dot_paths_and_tmp(tmp_path):
    _touch(tmp_path, ["ground30/.hidden/a.json", ".hidden", "ground30/b.json.tmp", "ground30/T/1_2.binz", "earth_x00_y00.rivers.binz.tmp"])
    (tmp_path / "index7.json").write_text(INDEX7)
    assert [r for r, _ in piece_files(tmp_path)] == ["ground30/T/1_2.binz", "index7.json"]


def test_upload_order_chunks_sub_indexes_root(tmp_path):
    _touch(tmp_path, ["ground30/index.json", "ground90/index.json", "depth/index.json", "earth_x00_y00.lakes.binz"])
    (tmp_path / "index7.json").write_text(INDEX7)
    commands = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    sources = [c[3] for c in commands[1:]]
    assert commands[0][:3] == ["aws", "s3", "sync"]
    assert sources == [str(tmp_path / r) for r in ("depth/index.json", "ground30/index.json", "ground90/index.json", "index7.json")]


def test_only_uploads_a_ground_set_with_its_entries_and_not_the_root_index(tmp_path):
    for rel in ("index.json", "index7.json", "dry.binz", "ground90/NAME/0_0.binz", "ground90/.entries/NAME.json", "ground90/index.json",
                "ground30/NAME/0_0.binz", "ground90/.entries/NAME.json.tmp"):
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    (tmp_path / "index7.json").write_text(INDEX7)
    only = ["ground90/", "index7.json"]
    files = piece_files(tmp_path, only=only)
    assert [rel for rel, _ in files] == ["ground90/.entries/NAME.json", "ground90/NAME/0_0.binz", "ground90/index.json", "index7.json"]
    assert piece_headers("ground90/.entries/NAME.json") == ("application/json", CACHE)
    assert piece_headers("index7.json") == ("application/json", INDEX_CACHE)
    cmds = piece_commands("b", "e", tmp_path, files, only=only)
    flat = [" ".join(c) for c in cmds]
    assert cmds[0][:3] == ["aws", "s3", "sync"]
    # From the folder itself to its place: a sync of the whole store lists its half million files first
    assert cmds[0][3:5] == [str(tmp_path / "ground90"), "s3://b/closeup_pieces/ground90/"]
    assert flat[0].count("--include *.binz") == 1 and "--include" in flat[0] and "ground30" not in flat[0]
    assert cmds[1][:3] == ["aws", "s3", "sync"] and flat[1].count("--include ground90/.entries/*.json") == 1  # entries: one sync, after the chunks
    assert "--content-type application/json" in flat[1] and f"--cache-control {CACHE}" in flat[1] and "*.binz" not in flat[1]
    assert [c[3] for c in cmds[2:]] == [str(tmp_path / r) for r in ("ground90/index.json", "index7.json")]
    assert len(cmds) == 4
    assert not any("dry.binz" in f or "closeup_pieces/index.json" in f for f in flat)
    assert cmds[-1][cmds[-1].index("--cache-control") + 1] == INDEX_CACHE


def test_only_a_file_runs_no_chunk_sync(tmp_path):
    (tmp_path / "index7.json").write_text(INDEX7)
    files = piece_files(tmp_path, only=["index7.json"])
    cmds = piece_commands("b", "e", tmp_path, files, only=["index7.json"])
    assert [c[:3] for c in cmds] == [["aws", "s3", "cp"]]  # no sync that lists every remote key to send nothing
    assert cmds[0][3] == str(tmp_path / "index7.json")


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
    (tmp_path / "index7.json").write_text(INDEX7)
    for bad in ("ground90", "ground", "index7", "ground30/", "depth/", "nothing.json"):
        with pytest.raises(SystemExit):
            piece_files(tmp_path, only=[bad])
    assert piece_files(tmp_path, only=["ground90/", "index7.json"])


def test_a_full_deploy_carries_each_ground_sets_entries_with_its_chunks(tmp_path):
    _touch(tmp_path, ["ground90/NAME/0_0.binz", "ground90/.entries/NAME.json", "ground90/.entries/NAME.json.tmp", "ground90/index.json",
                      "ground30/.entries/OTHER.json", "other/.entries/a.json", "other/T/1_2.binz", ".hidden"])
    (tmp_path / "index7.json").write_text(INDEX7)
    files = piece_files(tmp_path)
    assert [r for r, _ in files] == ["ground30/.entries/OTHER.json", "ground90/.entries/NAME.json", "ground90/NAME/0_0.binz",
                                     "ground90/index.json", "index7.json"]
    cmds = piece_commands("b", "e", tmp_path, files)
    flat = [" ".join(c) for c in cmds]
    assert cmds[0][:3] == ["aws", "s3", "sync"] and "--include ground30/*.binz" in flat[0] and "--include *.binz" not in flat[0]  # the chunks first
    assert cmds[1][:3] == ["aws", "s3", "sync"]  # then the entries, in one sync
    assert "--include ground30/.entries/*.json" in flat[1] and "--include ground90/.entries/*.json" in flat[1] and "other" not in flat[1]
    assert "--content-type application/json" in flat[1] and f"--cache-control {CACHE}" in flat[1]
    assert [c[3] for c in cmds[2:]] == [str(tmp_path / r) for r in ("ground90/index.json", "index7.json")]  # no entry copied one by one


def _touch(folder, rels):
    for rel in rels:
        f = folder / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")


def test_full_deploy_sends_no_old_pieces(tmp_path):
    _touch(tmp_path, ["index.json", "dry.binz", "copernicus/a/0_0.binz", "copernicus90/a/0_0.binz", "ground30/x/0_0.binz",
                      "ground30/.entries/x.json", "ground30/index.json", "depth/0_0.binz", "depth/index.json", "ice/g/0_0.icez",
                      "earth_x00_y00.lakes.binz"])
    (tmp_path / "index7.json").write_text(INDEX7)
    files = [r for r, _ in piece_files(tmp_path)]
    assert files == ["depth/0_0.binz", "depth/index.json", "earth_x00_y00.lakes.binz", "ground30/.entries/x.json", "ground30/index.json",
                     "ground30/x/0_0.binz", "ice/g/0_0.icez", "index7.json"]
    cmds = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    flat = [" ".join(c) for c in cmds]
    assert not any("dry.binz" in f or "copernicus" in f or "closeup_pieces/index.json" in f for f in flat)
    assert flat[-1].count("closeup_pieces/index7.json") == 1
    # aws's * crosses /: what the chunk sync sends is every local file an --include matches and no --exclude * undoes
    import fnmatch

    includes = [cmds[0][i + 1] for i, a in enumerate(cmds[0]) if a == "--include"]
    sent = [r for r in (p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*") if p.is_file()) if any(fnmatch.fnmatchcase(r, i) for i in includes)]
    assert sorted(sent) == ["depth/0_0.binz", "earth_x00_y00.lakes.binz", "ground30/x/0_0.binz", "ice/g/0_0.icez"]


def test_full_deploy_needs_index7(tmp_path):
    _touch(tmp_path, ["index.json", "earth_x00_y00.lakes.binz"])
    with pytest.raises(SystemExit, match="index7.json"):
        piece_files(tmp_path)


def _remove_folder(tmp_path):
    _touch(tmp_path, ["ground30/index.json", "depth/index.json"])
    (tmp_path / "index7.json").write_text(json.dumps({"version": 7, "ground": {"30": {"folder": "ground30/"}, "90": {"folder": "ground90/"}}}))
    return tmp_path


@pytest.mark.parametrize("prefix", ["ground30/", "ground90/", "ground30/x/", "depth/", "depth/index.json", "ice/", "index7.json", "", "copernicus", "ground3", "/", "../x/", "a/*"])
def test_remove_refuses_live_prefixes(tmp_path, prefix):
    folder = _remove_folder(tmp_path)
    with pytest.raises(SystemExit):
        check_remove(folder, [prefix])


def test_remove_plans_one_recursive_rm_for_a_folder_and_a_plain_rm_for_a_file(tmp_path):
    folder = _remove_folder(tmp_path)
    prefixes = ["copernicus/", "dry.binz", "index.json"]
    check_remove(folder, prefixes)
    cmds = remove_commands("b", "<r2_endpoint>", prefixes)
    assert cmds[0] == ["aws", "s3", "rm", "s3://b/closeup_pieces/copernicus/", "--recursive", "--endpoint-url", "<r2_endpoint>", "--only-show-errors"]
    assert cmds[1][:4] == ["aws", "s3", "rm", "s3://b/closeup_pieces/dry.binz"] and "--recursive" not in cmds[1]
    assert cmds[2][3] == "s3://b/closeup_pieces/index.json" and "--recursive" not in cmds[2]
    assert len(cmds) == 3


def test_remove_needs_index7_to_know_the_live_folders(tmp_path):
    with pytest.raises(SystemExit, match="index7.json"):
        check_remove(tmp_path, ["copernicus/"])


@pytest.mark.parametrize("index", [{"version": 7}, {"version": 7, "ground": {}}, {"version": 7, "ground": []}])
def test_remove_refuses_when_index7_names_no_ground_sets(tmp_path, index):
    (tmp_path / "index7.json").write_text(json.dumps(index))
    with pytest.raises(SystemExit, match="ground"):
        check_remove(tmp_path, ["ground30/"])


def test_remove_refuses_before_any_aws_call_and_prints_no_endpoint(tmp_path, monkeypatch, capsys):
    import deploy_tiles

    folder = _remove_folder(tmp_path)

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(deploy_tiles.subprocess, "run", boom)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--closeup-pieces", str(folder), "--remove", "ground30/"])
    with pytest.raises(SystemExit):
        deploy_tiles.main()
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--closeup-pieces", str(folder), "--remove", "copernicus/", "--dry-run"])
    deploy_tiles.main()
    out = capsys.readouterr().out
    assert "s3://<bucket>/closeup_pieces/copernicus/" in out and "<r2_endpoint>" in out


def test_remove_needs_closeup_pieces_and_excludes_only(monkeypatch):
    import deploy_tiles

    for argv in (["--remove", "copernicus/"], ["--closeup-pieces", "x", "--remove", "copernicus/", "--only", "depth/"]):
        monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", *argv])
        with pytest.raises(SystemExit):
            deploy_tiles.main()


@pytest.mark.parametrize("missing", ["tiles", "ice", "glaciers", "climateGrid", "ground", "depth"])
def test_an_incomplete_index7_is_refused_in_a_full_deploy_and_with_only(tmp_path, missing):
    _touch(tmp_path, ["ground30/x/0_0.binz"])
    index = json.loads(INDEX7)
    del index[missing]
    (tmp_path / "index7.json").write_text(json.dumps(index))
    with pytest.raises(SystemExit, match="incomplete"):
        piece_files(tmp_path)
    with pytest.raises(SystemExit, match="incomplete"):
        piece_files(tmp_path, only=["index7.json"])
    assert piece_files(tmp_path, only=["ground30/"])  # a chunk-only upload does not send the index


def test_index7_needs_version_7_and_a_cog_in_each_ground_set(tmp_path):
    for bad in (whole_index7(version=6), whole_index7(ground={"30": {"folder": "ground30/"}})):
        (tmp_path / "index7.json").write_text(bad)
        with pytest.raises(SystemExit, match="incomplete"):
            piece_files(tmp_path)


def test_full_deploy_sends_streams_pieces(tmp_path):
    import fnmatch

    _touch(tmp_path, ["earth_x41_y22.streams.binz", "earth_x41_y22.rivers.binz"])
    (tmp_path / "index7.json").write_text(INDEX7)
    files = [r for r, _ in piece_files(tmp_path)]
    assert "earth_x41_y22.streams.binz" in files
    cmds = piece_commands("b", "e", tmp_path, piece_files(tmp_path))
    includes = [cmds[0][i + 1] for i, a in enumerate(cmds[0]) if a == "--include"]
    assert any(fnmatch.fnmatchcase("earth_x41_y22.streams.binz", i) for i in includes)


def test_select_files_includes_polar_tiles_but_not_overviews_or_sea_logs():
    names = [
        "earth_n_x17_y17.json", "earth_n_x17_y17.rivers.json", "earth_s_x03_y04.height.u16z",
        "earth_s_x03_y04.masks.u8z", "earth_x41_y28.ice.u8z", "earth_n_x01_y01.ice.u8z", "earth_overview_n.jpg", "earth_overview_s.jpg",
        "polar_sea_n.json", "polar_sea_s.json", "earth_manifest.json", "earth_overviewX.jpg",
        "earth_nx_y.json", "earth_notes.json",
    ]  # fmt: skip
    assert sorted(select_files(names, [])) == sorted([
        "earth_n_x17_y17.json", "earth_n_x17_y17.rivers.json", "earth_s_x03_y04.height.u16z",
        "earth_s_x03_y04.masks.u8z", "earth_x41_y28.ice.u8z", "earth_n_x01_y01.ice.u8z", "earth_manifest.json",
    ])  # fmt: skip


def test_upload_commands_cover_polar_files_with_content_types(tmp_path):
    import fnmatch

    from deploy_tiles import upload_commands

    commands = upload_commands("b", "e", tmp_path, [], tmp_path)

    def includes(cmd):
        return [cmd[i + 1] for i, a in enumerate(cmd) if a == "--include"]

    def ctype(cmd):
        return cmd[cmd.index("--content-type") + 1]

    json_sync = next(c for c in commands if c[2] == "sync" and ctype(c) == "application/json")
    octet_sync = next(c for c in commands if c[2] == "sync" and ctype(c) == "application/octet-stream")
    assert {"earth_n_x*.json", "earth_s_x*.json"} <= set(includes(json_sync))
    assert {"earth_n_x*", "earth_s_x*"} <= set(includes(octet_sync))
    for name in ("earth_x41_y28.ice.u8z", "earth_n_x01_y01.ice.u8z"):
        assert any(fnmatch.fnmatchcase(name, i) for i in includes(octet_sync))
    # the overviews are --sea-ice's alone: these are unpainted
    for name in ("earth_overview.jpg", "earth_overview_n.jpg", "earth_overview_s.jpg"):
        assert not any(fnmatch.fnmatchcase(name, i) for c in commands for i in includes(c))
    assert not any("polar_sea" in a for c in commands for a in c)


def test_a_tiles_json_goes_up_after_its_data_and_the_manifest_last(tmp_path):
    from deploy_tiles import upload_commands

    commands = upload_commands("b", "e", tmp_path, ["fuji"], tmp_path)
    assert [(c[2], c[c.index("--content-type") + 1]) for c in commands[:2]] == [
        ("sync", "application/octet-stream"), ("sync", "application/json"),
    ]  # fmt: skip
    assert [c[4] for c in commands[2:]] == ["s3://b/earth_closeups.json", "s3://b/earth_manifest.json"]
    # nor does the sync of the tiles' JSON send the manifest early
    assert not any("earth_manifest.json" in a for c in commands[:-1] for a in c)


def _worlds(tmp_path, manifest, names=()):
    folder = tmp_path / "worlds"
    folder.mkdir()
    (folder / "earth_manifest.json").write_text(json.dumps(manifest))
    (folder / "earth_closeups.json").write_text("[]")
    for n in ("earth_x40_y30.json", "earth_overview.jpg", *names):
        (folder / n).write_text("{}")
    return folder


def _run_main(monkeypatch, tmp_path, folder, dry_run):
    import deploy_tiles

    ids = tmp_path / "ids.txt"
    ids.write_text("# none\n")

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(deploy_tiles, "CLOSEUP_LIST", ids)
    monkeypatch.setattr(deploy_tiles.subprocess, "run", boom)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--worlds", str(folder), *(["--dry-run"] if dry_run else [])])
    deploy_tiles.main()


MERC = {"grid": 80, "tiles": [[40, 30]]}
POLAR_N = {"n": {"grid": 35, "tiles": [[17, 17]]}}


@pytest.mark.parametrize("dry_run", [True, False])
def test_deploy_refuses_a_manifest_with_no_mercator_tiles_before_any_aws_call(tmp_path, monkeypatch, dry_run):
    folder = _worlds(tmp_path, {"grid": 80, "tiles": [], "polar": POLAR_N}, ["earth_n_x17_y17.json"])
    with pytest.raises(SystemExit, match="no Mercator tiles"):
        _run_main(monkeypatch, tmp_path, folder, dry_run)


@pytest.mark.parametrize("dry_run", [True, False])
@pytest.mark.parametrize(
    ("polar", "files", "pole"),
    [
        (None, ["earth_n_x17_y17.json"], "n"),
        (POLAR_N, ["earth_n_x17_y17.json", "earth_s_x17_y17.height.u16z"], "s"),
        (POLAR_N, ["earth_overview_s.jpg"], "s"),
        ({"n": {"grid": 35, "tiles": []}}, ["earth_n_x17_y17.json"], "n"),
    ],
)
def test_deploy_refuses_polar_files_the_manifest_does_not_list(tmp_path, monkeypatch, dry_run, polar, files, pole):
    manifest = {**MERC, **({"polar": polar} if polar is not None else {})}
    folder = _worlds(tmp_path, manifest, files)
    with pytest.raises(SystemExit, match=f"no polar tiles for {pole}"):
        _run_main(monkeypatch, tmp_path, folder, dry_run)


def test_deploy_dry_run_with_mercator_and_listed_polar_files_prints_both(tmp_path, monkeypatch, capsys):
    folder = _worlds(tmp_path, {**MERC, "polar": POLAR_N}, ["earth_n_x17_y17.json", "earth_overview_n.jpg"])
    _run_main(monkeypatch, tmp_path, folder, True)
    out = capsys.readouterr().out
    assert "earth_x files: 1" in out
    assert "polar tile files: 1\n" in out
    assert "overview" not in out and ".jpg" not in out
    assert "1 Mercator tiles; polar tiles n: 1" in out


def test_deploy_without_polar_files_needs_no_polar_key(tmp_path, monkeypatch, capsys):
    folder = _worlds(tmp_path, MERC)
    _run_main(monkeypatch, tmp_path, folder, True)
    assert "polar tiles none" in capsys.readouterr().out


def _regions(tmp_path, tiles, files, **changes):
    folder = tmp_path / "regions"
    folder.mkdir()
    (folder / "index.json").write_text(json.dumps({"version": 1, "n": 256, "biomes": [0] * 848, "tiles": tiles, **changes}))
    _touch(folder, files)
    return folder


def _run_regions(monkeypatch, folder, *more, run=None):
    """main() with --regions. `run` stands in for subprocess.run; without it any call fails the test."""
    import deploy_tiles

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(deploy_tiles.subprocess, "run", run or boom)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--regions", str(folder), *more])
    deploy_tiles.main()


REGION_TILES = {"earth_x42_y10": [0, 2], "earth_x43_y10": [2], "earth_n_x17_y18": [1, 2]}
REGION_FILES = ["earth_x42_y10.u8z", "earth_n_x17_y18.u8z"]


def test_regions_dry_run_prints_the_plan_and_calls_nothing(tmp_path, monkeypatch, capsys):
    folder = _regions(tmp_path, REGION_TILES, REGION_FILES)
    _run_regions(monkeypatch, folder, "--dry-run")
    out = capsys.readouterr().out
    assert "2 tile files" in out and "3 tiles" in out
    assert "s3://<bucket>/regions/index.json" in out and "<r2_endpoint>" in out
    assert out.rstrip().endswith("purge the zone cache (purge_everything)")


def test_regions_go_up_tiles_first_then_the_index_then_the_purge(tmp_path, monkeypatch, capsys):
    import deploy_tiles

    folder = _regions(tmp_path, REGION_TILES, REGION_FILES)
    done = []
    monkeypatch.setattr(deploy_tiles, "tofu_output", lambda name: f"secret-{name}")
    monkeypatch.setattr(deploy_tiles, "purge_cache", lambda zone, token: done.append(["purge", zone, token]))
    _run_regions(monkeypatch, folder, run=lambda command, env, check: done.append(command))
    tiles, index, purge = done
    dest = "s3://secret-bucket_name/regions/"
    assert tiles[:5] == ["aws", "s3", "sync", str(folder), dest]
    assert [tiles[i + 1] for i, a in enumerate(tiles) if a in ("--exclude", "--include")] == ["*", "earth_*.u8z"]
    assert tiles[tiles.index("--content-type") + 1] == "application/octet-stream"
    assert tiles[tiles.index("--cache-control") + 1] == "public, max-age=3600"
    # cp, not sync, which can pass over a changed file of the same size
    assert index[:5] == ["aws", "s3", "cp", str(folder / "index.json"), dest + "index.json"]
    assert index[index.index("--content-type") + 1] == "application/json"
    assert index[index.index("--cache-control") + 1] == "no-cache"
    assert purge == ["purge", "secret-zone_id", "secret-deploy_token"]
    out = capsys.readouterr().out
    assert not any(name in out for name in ("secret-r2", "secret-zone", "secret-deploy"))


@pytest.mark.parametrize("dry_run", [True, False])
@pytest.mark.parametrize(
    ("changes", "files", "says"),
    [
        ({"version": 2}, REGION_FILES, "version 1"),
        ({"n": 128}, REGION_FILES, "256"),
        ({"biomes": [0] * 847}, REGION_FILES, "848"),
        ({"biomes": None}, REGION_FILES, "848"),
        ({"tiles": {}}, REGION_FILES, "no tiles"),
        ({}, REGION_FILES[:1], "earth_n_x17_y18"),
    ],
)
def test_regions_refuses_a_folder_that_is_not_whole(tmp_path, monkeypatch, dry_run, changes, files, says):
    folder = _regions(tmp_path, **{"tiles": REGION_TILES, "files": files, **changes})
    with pytest.raises(SystemExit, match=says):
        _run_regions(monkeypatch, folder, *(["--dry-run"] if dry_run else []))


@pytest.mark.parametrize("text", [None, "<!doctype html>", "[]"])
def test_regions_refuses_a_missing_or_unreadable_index(tmp_path, monkeypatch, text):
    if text is not None:
        (tmp_path / "index.json").write_text(text)
    with pytest.raises(SystemExit, match="index.json"):
        _run_regions(monkeypatch, tmp_path, "--dry-run")


def test_regions_goes_alone(tmp_path, monkeypatch):
    folder = _regions(tmp_path, REGION_TILES, REGION_FILES)
    for more in (["--closeup-pieces", "x"], ["--only", "depth/"], ["--remove", "copernicus/"]):
        with pytest.raises(SystemExit):
            _run_regions(monkeypatch, folder, *more, "--dry-run")


# the head and the end of a painted picture, which is all the upload looks at
PAINTED_JPEG = b"\xff\xd8\xff\xfe\x00\x12terragrok sea ice\xff\xd9"


def _sea_ice(tmp_path, ice=None):
    folder = tmp_path / "sea_ice"
    folder.mkdir()
    for name in ("earth_overview.jpg", "earth_overview_n.jpg", "earth_overview_s.jpg"):
        (folder / name).write_bytes(PAINTED_JPEG)
    _touch(folder, ["notes.txt"])
    (folder / "earth_sea_ice.u8z").write_bytes(gzip.compress(bytes(448 * 448 * 2)) if ice is None else ice)
    return folder


def _run_sea_ice(monkeypatch, folder, *more, run=None):
    """main() with --sea-ice; as _run_regions."""
    import deploy_tiles

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(deploy_tiles.subprocess, "run", run or boom)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--sea-ice", str(folder), *more])
    deploy_tiles.main()


SEA_ICE_FILES = {
    "earth_sea_ice.u8z": "application/octet-stream",
    "earth_overview.jpg": "image/jpeg",
    "earth_overview_n.jpg": "image/jpeg",
    "earth_overview_s.jpg": "image/jpeg",
}


def test_sea_ice_sends_four_files_and_nothing_else(tmp_path, monkeypatch, capsys):
    folder = _sea_ice(tmp_path)
    _run_sea_ice(monkeypatch, folder, "--dry-run")
    lines = capsys.readouterr().out.splitlines()
    commands = [shlex.split(line) for line in lines if line.startswith("aws ")]
    assert [c[3:5] for c in commands] == [[str(folder / n), f"s3://<bucket>/{n}"] for n in SEA_ICE_FILES]
    assert [c[c.index("--content-type") + 1] for c in commands] == list(SEA_ICE_FILES.values())
    assert all(c[:3] == ["aws", "s3", "cp"] and c[c.index("--cache-control") + 1] == "public, max-age=3600" for c in commands)
    assert lines[-1].endswith("purge the zone cache (purge_everything)")


def test_sea_ice_is_uploaded_and_then_the_cache_is_purged(tmp_path, monkeypatch, capsys):
    import deploy_tiles

    done = []
    monkeypatch.setattr(deploy_tiles, "tofu_output", lambda name: f"secret-{name}")
    monkeypatch.setattr(deploy_tiles, "purge_cache", lambda zone, token: done.append(["purge", zone, token]))
    _run_sea_ice(monkeypatch, _sea_ice(tmp_path), run=lambda command, env, check: done.append(command))
    assert len(done) == 5 and done[-1] == ["purge", "secret-zone_id", "secret-deploy_token"]
    assert not any(name in capsys.readouterr().out for name in ("secret-r2", "secret-zone", "secret-deploy"))


@pytest.mark.parametrize("ice", [b"<!doctype html>", gzip.compress(bytes(448 * 448)), gzip.compress(bytes(448 * 448 * 2))[:-9], b""])
def test_a_bad_ice_file_is_refused(tmp_path, monkeypatch, ice):
    with pytest.raises(SystemExit, match="earth_sea_ice.u8z"):
        _run_sea_ice(monkeypatch, _sea_ice(tmp_path, ice))


@pytest.mark.parametrize("name", list(SEA_ICE_FILES))
def test_sea_ice_refuses_a_folder_that_lacks_a_file(tmp_path, monkeypatch, name):
    folder = _sea_ice(tmp_path)
    (folder / name).unlink()
    with pytest.raises(SystemExit, match=name):
        _run_sea_ice(monkeypatch, folder)


def test_sea_ice_goes_alone(tmp_path, monkeypatch):
    folder = _sea_ice(tmp_path)
    for more in (["--regions", "x"], ["--closeup-pieces", "x"], ["--only", "depth/"], ["--remove", "copernicus/"]):
        with pytest.raises(SystemExit):
            _run_sea_ice(monkeypatch, folder, *more, "--dry-run")


@pytest.mark.parametrize(
    "data",
    [b"", PAINTED_JPEG[:-2], b"\xff\xd8 an original \xff\xd9", b"<!doctype html>", PAINTED_JPEG[2:]],
    ids=["empty", "cut off", "unpainted", "a page", "no head"],
)
@pytest.mark.parametrize("name", ["earth_overview.jpg", "earth_overview_n.jpg", "earth_overview_s.jpg"])
def test_sea_ice_refuses_a_picture_that_is_not_a_whole_painted_one(tmp_path, monkeypatch, name, data):
    folder = _sea_ice(tmp_path)
    (folder / name).write_bytes(data)
    with pytest.raises(SystemExit, match=name):
        _run_sea_ice(monkeypatch, folder)


def test_the_uploads_painted_mark_is_the_painters(tmp_path):
    """Against a picture the painter really wrote."""
    sys.path.insert(0, str(ROOT / "experiments"))
    import deploy_tiles
    import earth_sea_ice
    from PIL import Image

    assert deploy_tiles.PAINTED == earth_sea_ice.PAINTED
    path = tmp_path / "a.jpg"
    Image.new("RGB", (8, 8)).save(path, quality=86, comment=earth_sea_ice.PAINTED)
    assert deploy_tiles.is_painted(path)


def _git(repo, *args):
    import subprocess

    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=repo, check=True, capture_output=True)


CLOSEUP_FILES = {
    "earth_closeup_fuji.json": '{"riverCount": 47}',
    "earth_closeup_fuji.height.u16z": "new heights",
    "earth_closeups.json": '[{"id": "earth_closeup_fuji"}]',
}


@pytest.fixture
def kept(tmp_path, monkeypatch):
    """A clone whose origin/main holds fuji's files, and a separate worlds folder with equal ones."""
    import deploy_tiles

    origin, clone = tmp_path / "origin", tmp_path / "clone"
    worlds = origin / "viewer/public/worlds"
    worlds.mkdir(parents=True)
    for name, text in CLOSEUP_FILES.items():
        (worlds / name).write_text(text)
    _git(origin, "init", "-b", "main")
    _git(origin, "add", ".")
    _git(origin, "commit", "-m", "close-ups")
    _git(tmp_path, "clone", str(origin), str(clone))
    monkeypatch.setattr(deploy_tiles, "ROOT", clone)
    folder = _worlds(tmp_path, MERC)
    for name, text in CLOSEUP_FILES.items():
        (folder / name).write_text(text)
    return folder


def test_close_ups_equal_to_origin_main_are_accepted_through_links(kept, tmp_path):
    from deploy_tiles import check_closeups

    stage = tmp_path / "stage"
    stage.mkdir()
    for path in kept.iterdir():
        (stage / path.name).symlink_to(path)
    check_closeups(stage, ["fuji"], fetch=False)


def test_close_ups_not_on_the_public_list_are_not_compared(kept):
    from deploy_tiles import check_closeups

    (kept / "earth_closeup_fiji.json").write_text("not in git")
    check_closeups(kept, ["fuji"], fetch=False)


def test_an_old_entry_in_the_close_up_list_is_refused_but_one_of_an_unlisted_close_up_is_not(kept):
    from deploy_tiles import check_closeups

    entries = [{"id": "earth_closeup_fuji"}, {"id": "earth_closeup_fiji"}]
    (kept / "earth_closeups.json").write_text(json.dumps(entries))
    check_closeups(kept, ["fuji"], fetch=False)
    entries[0]["name"] = "an old name"
    (kept / "earth_closeups.json").write_text(json.dumps(entries))
    with pytest.raises(SystemExit, match="earth_closeups.json"):
        check_closeups(kept, ["fuji"], fetch=False)


@pytest.mark.parametrize("name", ["earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z"])
def test_a_close_up_file_that_differs_from_origin_main_is_refused(kept, name):
    from deploy_tiles import check_closeups

    (kept / name).write_text("old")
    with pytest.raises(SystemExit, match=name):
        check_closeups(kept, ["fuji"], fetch=False)


def test_a_close_up_file_missing_from_the_folder_is_refused(kept):
    from deploy_tiles import check_closeups

    (kept / "earth_closeup_fuji.height.u16z").unlink()
    with pytest.raises(SystemExit, match="earth_closeup_fuji.height.u16z"):
        check_closeups(kept, ["fuji"], fetch=False)


def test_a_close_up_file_git_does_not_have_is_refused(kept):
    from deploy_tiles import check_closeups

    (kept / "earth_closeup_fuji.rivers.json").write_text("{}")
    with pytest.raises(SystemExit, match="earth_closeup_fuji.rivers.json"):
        check_closeups(kept, ["fuji"], fetch=False)


def test_a_real_upload_fetches_first_so_an_old_checkout_is_caught(kept, tmp_path):
    from deploy_tiles import check_closeups

    (tmp_path / "origin/viewer/public/worlds/earth_closeup_fuji.json").write_text('{"riverCount": 59}')
    _git(tmp_path / "origin", "commit", "-am", "re-bake")
    check_closeups(kept, ["fuji"], fetch=False)  # a dry run uses no network
    with pytest.raises(SystemExit, match="earth_closeup_fuji.json"):
        check_closeups(kept, ["fuji"], fetch=True)


def test_a_failed_fetch_is_refused(kept, tmp_path):
    from deploy_tiles import check_closeups

    (tmp_path / "origin").rename(tmp_path / "gone")
    with pytest.raises(SystemExit, match="fetch"):
        check_closeups(kept, ["fuji"], fetch=True)


@pytest.mark.parametrize("dry_run", [True, False])
def test_deploy_refuses_old_close_ups_before_any_aws_call(kept, tmp_path, monkeypatch, dry_run):
    import deploy_tiles

    (kept / "earth_closeup_fuji.json").write_text("old")
    ids = tmp_path / "ids.txt"
    ids.write_text("fuji\n")
    monkeypatch.setattr(deploy_tiles, "CLOSEUP_LIST", ids)

    def no_tofu(name):
        raise AssertionError("tofu was called")

    monkeypatch.setattr(deploy_tiles, "tofu_output", no_tofu)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--worlds", str(kept), *(["--dry-run"] if dry_run else [])])
    with pytest.raises(SystemExit, match="earth_closeup_fuji.json"):
        deploy_tiles.main()


def test_file_etag_is_the_md5_and_for_a_big_file_the_md5_of_its_parts(tmp_path):
    import hashlib

    from deploy_tiles import file_etag

    part = 8 * 1024 * 1024
    f = tmp_path / "f"
    f.write_bytes(b"abc")
    assert file_etag(f) == hashlib.md5(b"abc").hexdigest()
    f.write_bytes(b"x" * part + b"yz")
    parts = hashlib.md5(b"x" * part).digest() + hashlib.md5(b"yz").digest()
    assert file_etag(f) == hashlib.md5(parts).hexdigest() + "-2"
    f.write_bytes(b"x" * part)  # aws uploads a file of exactly the threshold in (one) part
    assert file_etag(f) == hashlib.md5(hashlib.md5(b"x" * part).digest()).hexdigest() + "-1"


def test_what_the_sync_passed_over_is_sent_data_first_then_json(tmp_path, monkeypatch, capsys):
    import hashlib
    import subprocess

    import deploy_tiles

    folder = _worlds(tmp_path, MERC, ["earth_x40_y30.height.u16z", "earth_x41_y30.height.u16z", "earth_x41_y30.json"])
    same = hashlib.md5(b"{}").hexdigest()
    live = [
        {"Key": "earth_x40_y30.json", "ETag": '"stale"'},
        {"Key": "earth_x40_y30.height.u16z", "ETag": '"stale"'},
        {"Key": "earth_x41_y30.height.u16z", "ETag": f'"{same}"'},
        # earth_x41_y30.json is not in the bucket at all
    ]
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(live), stderr="")

    ids = tmp_path / "ids.txt"
    ids.write_text("# none\n")
    monkeypatch.setattr(deploy_tiles, "CLOSEUP_LIST", ids)
    monkeypatch.setattr(deploy_tiles, "tofu_output", lambda name: name)
    monkeypatch.setattr(deploy_tiles, "purge_cache", lambda *a: calls.append(["purge"]))
    monkeypatch.setattr(deploy_tiles.subprocess, "run", run)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--worlds", str(folder)])
    deploy_tiles.main()

    assert [c[2] if c[0] == "aws" else c[0] for c in calls] == ["sync", "sync", "list-objects-v2", "cp", "cp", "cp", "cp", "cp", "purge"]
    sent = [(c[4].rsplit("/", 1)[-1], c[c.index("--content-type") + 1], c[c.index("--cache-control") + 1]) for c in calls if c[2:3] == ["cp"]]
    assert sent == [
        ("earth_x40_y30.height.u16z", "application/octet-stream", CACHE),
        ("earth_x40_y30.json", "application/json", CACHE),
        ("earth_x41_y30.json", "application/json", CACHE),
        ("earth_closeups.json", "application/json", "no-cache"),
        ("earth_manifest.json", "application/json", "no-cache"),
    ]
    assert "3 files" in capsys.readouterr().out


def _destinations(out):
    """Every s3:// address in the commands a run printed."""
    return [a for line in out.splitlines() if line.startswith("aws ") for a in shlex.split(line) if a.startswith("s3://")]


def _dry_run(monkeypatch, capsys, *argv):
    """main() with --dry-run; any aws or tofu call fails the test."""
    import deploy_tiles

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(deploy_tiles.subprocess, "run", boom)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", *argv, "--dry-run"])
    deploy_tiles.main()
    return _destinations(capsys.readouterr().out)


def _each_upload(tmp_path, monkeypatch):
    """For each kind of run, its arguments and the keys it writes or removes in generation 1."""
    import deploy_tiles

    ids = tmp_path / "ids.txt"
    ids.write_text("# none\n")
    monkeypatch.setattr(deploy_tiles, "CLOSEUP_LIST", ids)
    worlds = _worlds(tmp_path, MERC)
    pieces = tmp_path / "pieces"
    _touch(pieces, ["ground30/index.json", "ground30/T/1_2.binz", "ground30/.entries/T.json", "earth_x00_y00.lakes.binz"])
    (pieces / "index7.json").write_text(INDEX7)
    regions = _regions(tmp_path, REGION_TILES, REGION_FILES)
    sea_ice = _sea_ice(tmp_path)
    return [
        (["--worlds", str(worlds)], ["", "", "earth_closeups.json", "earth_manifest.json"]),
        (["--closeup-pieces", str(pieces)], ["closeup_pieces/", "closeup_pieces/", "closeup_pieces/ground30/index.json", "closeup_pieces/index7.json"]),
        (["--closeup-pieces", str(pieces), "--only", "ground30/"], ["closeup_pieces/ground30/", "closeup_pieces/", "closeup_pieces/ground30/index.json"]),
        (["--closeup-pieces", str(pieces), "--remove", "copernicus/", "--remove", "dry.binz"], ["closeup_pieces/copernicus/", "closeup_pieces/dry.binz"]),
        (["--regions", str(regions)], ["regions/", "regions/index.json"]),
        (["--sea-ice", str(sea_ice)], list(SEA_ICE_FILES)),
    ]


@pytest.mark.parametrize("generation", [[], ["--generation", "1"]])
def test_generation_1_is_the_root_as_before(tmp_path, monkeypatch, capsys, generation):
    for argv, keys in _each_upload(tmp_path, monkeypatch):
        assert _dry_run(monkeypatch, capsys, *argv, *generation) == [f"s3://<bucket>/{k}" for k in keys], argv


def test_generation_2_goes_to_its_own_folder(tmp_path, monkeypatch, capsys):
    for argv, keys in _each_upload(tmp_path, monkeypatch):
        assert _dry_run(monkeypatch, capsys, *argv, "--generation", "2") == [f"s3://<bucket>/g2/{k}" for k in keys], argv


@pytest.mark.parametrize("value", ["0", "-1", "1.5", "x", ""])
def test_generation_must_be_a_whole_number_from_1(tmp_path, monkeypatch, capsys, value):
    with pytest.raises(SystemExit) as stopped:
        _dry_run(monkeypatch, capsys, "--worlds", str(_worlds(tmp_path, MERC)), f"--generation={value}")
    assert stopped.value.code == 2
    assert "--generation: a whole number from 1" in capsys.readouterr().err


def test_a_new_generation_is_compared_with_its_own_folder_and_then_purged(tmp_path, monkeypatch):
    import hashlib
    import subprocess

    import deploy_tiles

    folder = _worlds(tmp_path, MERC, ["earth_x40_y30.height.u16z"])
    same = hashlib.md5(b"{}").hexdigest()
    live = [{"Key": "g2/earth_x40_y30.height.u16z", "ETag": f'"{same}"'}]  # the JSON is not there yet
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(live), stderr="")

    ids = tmp_path / "ids.txt"
    ids.write_text("# none\n")
    monkeypatch.setattr(deploy_tiles, "CLOSEUP_LIST", ids)
    monkeypatch.setattr(deploy_tiles, "tofu_output", lambda name: name)
    monkeypatch.setattr(deploy_tiles, "purge_cache", lambda *a: calls.append(["purge", *a]))
    monkeypatch.setattr(deploy_tiles.subprocess, "run", run)
    monkeypatch.setattr(sys, "argv", ["deploy_tiles.py", "--worlds", str(folder), "--generation", "2"])
    deploy_tiles.main()

    listing = next(c for c in calls if c[2:3] == ["list-objects-v2"])
    assert listing[listing.index("--bucket") + 1] == "bucket_name"
    assert listing[listing.index("--prefix") + 1] == "g2/earth_"
    assert [c[4] for c in calls if c[2:3] == ["cp"]] == [
        f"s3://bucket_name/g2/{n}" for n in ("earth_x40_y30.json", "earth_closeups.json", "earth_manifest.json")
    ]
    assert calls[-1] == ["purge", "zone_id", "deploy_token"]
