"""The 30 m release plans a row's upload and deletion from its entries, and only trusts an exact remote match."""

from __future__ import annotations

import itertools
import json
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import ground30_release as g
from ground30_release import plan_row, refuse_stage, row_segments, segments, tiles_to_send, verified

N61 = "Copernicus_DSM_COG_10_N61_00_E006_00_DEM"
N61_W = "Copernicus_DSM_COG_10_N61_00_W001_00_DEM"
N60 = "Copernicus_DSM_COG_10_N60_00_E006_00_DEM"
KEY = "closeup_pieces/ground30/"


def _tile(ground: Path, name: str, shape: list[int], chunks: list[int], sizes: list[int], files: dict[str, int]) -> None:
    entries = ground / ".entries"
    entries.mkdir(parents=True, exist_ok=True)
    (entries / f"{name}.json").write_text(json.dumps({"shape": shape, "transform": [0, 0, 0, 0, 0, 0], "chunks": chunks, "bytes": sizes}))
    (ground / name).mkdir()
    for rel, size in files.items():
        (ground / name / rel).write_bytes(b"x" * size)


@pytest.fixture(autouse=True)
def _not_stopping():
    g._stopping.clear()
    yield
    g._stopping.clear()


@pytest.fixture
def ground(tmp_path):
    g = tmp_path / "ground30"
    # 600 x 300 pixels: 3 rows of 2 chunk columns; chunks 0 (0_0), 3 (1_1) and 4 (2_0) have ground
    _tile(g, N61, [600, 300], [0, 3, 4], [5, 7, 9], {"0_0.binz": 5, "1_1.binz": 7, "2_0.binz": 9})
    (g / ".entries" / f"{N61_W}.json").write_text('{"missing":true}')
    _tile(g, N60, [256, 256], [0], [4], {"0_0.binz": 4})  # another row: never in row 61's plan
    (g / ".uploaded").mkdir()
    (g / ".uploaded" / "59.json").write_text('{"tiles":0,"files":0,"bytes":0}')
    return g


def test_verified_needs_every_expected_file_at_its_size():
    local = {"a/0_0.binz": 10, ".entries/a.json": 3}
    assert verified(local, dict(local))
    assert not verified(local, {"a/0_0.binz": 10})  # a key missing
    assert not verified(local, {"a/0_0.binz": 11, ".entries/a.json": 3})  # a size differs
    assert verified(local, {**local, "a/9_9.binz": 1})  # a stray remote key (a recut tile with fewer chunks) is reported, not failing
    assert not verified({}, {})  # nothing to check is not a verified row


def test_strays_are_the_remote_keys_the_row_does_not_list():
    local = {"a/0_0.binz": 10, ".entries/a.json": 3}
    assert g.strays(local, {**local, "a/9_9.binz": 1, "b/0_0.binz": 2}) == ["a/9_9.binz", "b/0_0.binz"]
    assert g.strays(local, dict(local)) == []


def test_plan_row_uploads_every_chunk_and_entry_of_the_row(ground):
    plan = plan_row(61, ground / ".entries")
    keys = {key for _, key in plan["upload"]}
    assert keys == {
        f"{KEY}{N61}/0_0.binz", f"{KEY}{N61}/1_1.binz", f"{KEY}{N61}/2_0.binz",
        f"{KEY}.entries/{N61}.json", f"{KEY}.entries/{N61_W}.json",
    }  # fmt: skip
    for local, key in plan["upload"]:
        assert key == KEY + local.relative_to(ground).as_posix()
    assert plan["sizes"][f"{KEY}{N61}/1_1.binz"] == 7
    assert plan["sizes"][f"{KEY}.entries/{N61_W}.json"] == len('{"missing":true}')
    assert plan["tiles"] == 1


def test_plan_row_deletes_only_the_row_chunks(ground):
    plan = plan_row(61, ground / ".entries")
    assert sorted(p.relative_to(ground).as_posix() for p in plan["delete"]) == [f"{N61}/0_0.binz", f"{N61}/1_1.binz", f"{N61}/2_0.binz"]
    for p in plan["delete"]:
        assert not {".entries", ".uploaded"} & set(p.relative_to(ground).parts)


def test_plan_row_takes_sizes_from_the_entry_when_chunks_are_gone(ground):
    (ground / N61 / "1_1.binz").unlink()  # deleted after the upload, before the record was written
    plan = plan_row(61, ground / ".entries")
    assert plan["sizes"][f"{KEY}{N61}/1_1.binz"] == 7
    assert len(plan["delete"]) == 2


def test_plan_row_refuses_a_chunk_whose_size_is_not_the_entry(ground):
    (ground / N61 / "0_0.binz").write_bytes(b"xx")
    with pytest.raises(ValueError, match="0_0"):
        plan_row(61, ground / ".entries")


def test_a_row_with_an_uploaded_record_plans_nothing(ground):
    (ground / ".uploaded" / "61.json").write_text('{"tiles":1,"files":5,"bytes":21}')
    assert plan_row(61, ground / ".entries") == {"upload": [], "delete": [], "sizes": {}, "tiles": 0}
    assert plan_row(59, ground / ".entries")["upload"] == []


def test_tiles_to_send_names_the_folders_with_a_missing_or_different_file():
    sizes = {
        f"{KEY}A/0_0.binz": 5,
        f"{KEY}A/0_1.binz": 6,
        f"{KEY}B/0_0.binz": 7,
        f"{KEY}C/0_0.binz": 8,
        f"{KEY}.entries/A.json": 2,
        f"{KEY}.entries/B.json": 2,
    }
    remote = {f"{KEY}A/0_0.binz": 5, f"{KEY}A/0_1.binz": 6, f"{KEY}B/0_0.binz": 99, f"{KEY}.entries/A.json": 2}
    assert tiles_to_send(sizes, remote) == (["B", "C"], ["B.json", "C.json"])  # a sent folder takes its entry along
    assert tiles_to_send(sizes, {**sizes}) == ([], [])


@pytest.mark.parametrize("n", [1, 2, 7, 8, 14, 359, 360, 361, 1000])
def test_segments_cover_every_longitude_once(n):
    segs = segments(n)
    assert segs[0][0] == -180 and segs[-1][1] == 179
    assert all(lo0 <= lo1 for lo0, lo1 in segs)  # never empty
    assert all(b[0] == a[1] + 1 for a, b in itertools.pairwise(segs))  # contiguous
    assert [lo for lo0, lo1 in segs for lo in range(lo0, lo1 + 1)] == list(range(-180, 180))
    assert len(segs) == min(n, 360)
    widths = [lo1 - lo0 + 1 for lo0, lo1 in segs]
    assert max(widths) - min(widths) <= 1


@pytest.mark.parametrize("workers", [1, 2, 8, 14, 89, 90, 91, 1000])
def test_a_row_is_cut_in_four_segments_per_worker(workers):
    segs = row_segments(workers)
    assert len(segs) == min(4 * workers, 360)
    assert all(lo0 <= lo1 for lo0, lo1 in segs)
    assert all(b[0] == a[1] + 1 for a, b in itertools.pairwise(segs))
    assert [lo for lo0, lo1 in segs for lo in range(lo0, lo1 + 1)] == list(range(-180, 180))


def test_the_aws_config_sets_concurrency_and_holds_no_credential():
    text = g.aws_config_text()
    assert text.startswith("[default]\n") and f"max_concurrent_requests = {g.AWS_MAX_CONCURRENT}" in text
    assert "key" not in text.lower() and "secret" not in text.lower()


def test_the_aws_config_retries_adaptively():
    lines = g.aws_config_text().splitlines()
    head = lines[: lines.index("s3 =")]  # under [default], not inside the s3 block
    assert head[0] == "[default]"
    assert "retry_mode = adaptive" in head and f"max_attempts = {g.AWS_MAX_ATTEMPTS}" in head and g.AWS_MAX_ATTEMPTS == 10


def _row_entries(stage: Path, la: int, count: int) -> None:
    entries = stage / "ground30" / ".entries"
    entries.mkdir(parents=True, exist_ok=True)
    for lo in range(-180, -180 + count):
        (entries / f"{g.cp._tile_name('30', la, lo)}.json").write_text('{"missing":true}')


def test_low_disk_stops_a_row_that_needs_cutting(tmp_path, monkeypatch):
    monkeypatch.setattr(g, "_free", lambda stage: 0)
    _row_entries(tmp_path, 61, 359)
    with pytest.raises(SystemExit, match="15 GB"):
        g.cut_row(tmp_path, 61, 8, set())


def test_low_disk_never_stops_a_row_already_cut(tmp_path, monkeypatch):
    monkeypatch.setattr(g, "_free", lambda stage: 0)
    _row_entries(tmp_path, 61, 360)
    assert g.cut_row(tmp_path, 61, 8, set()) == 0  # it goes on to the upload, which frees disk


@pytest.mark.parametrize(("la", "dropped"), [(61, [62]), (89, [])])
def test_a_skipped_row_drops_the_source_above(tmp_path, monkeypatch, la, dropped):
    calls = []
    monkeypatch.setattr(g.gp, "_drop_row", lambda which, row, los: calls.append((which, row, los)))
    (tmp_path / "ground30" / ".uploaded").mkdir(parents=True)
    (tmp_path / "ground30" / ".uploaded" / f"{la}.json").write_text("{}")
    g.release_row(tmp_path, la, 8, set(), "<bucket>", "<r2_endpoint>", {})
    assert [(w, r) for w, r, _ in calls] == [("30", r) for r in dropped]
    assert all(los == list(range(-180, 180)) for _, _, los in calls)


def test_segments_refuse_no_workers():
    with pytest.raises(ValueError):
        segments(0)


def test_refuses_the_on_demand_folder(tmp_path):
    with pytest.raises(SystemExit):
        refuse_stage(ROOT / "out" / "closeup_pieces")
    with pytest.raises(SystemExit):
        refuse_stage(ROOT / "out" / "closeup_pieces" / ".." / "closeup_pieces")
    refuse_stage(tmp_path / "stage")


class _FakeR2:
    """R2 for release_row: the first `failures` upload calls exit 1, a later one stores the whole row."""

    def __init__(self, stage: Path, failures: int) -> None:
        self.stage, self.failures, self.calls, self.sleeps, self.held = stage, failures, 0, [], {}

    def run(self, command, env, check):
        assert command[:3] == ["aws", "s3", "cp"] and not check
        self.calls += 1
        if self.calls <= self.failures:
            return subprocess.CompletedProcess(command, 1)
        self.held.update(plan_row(61, self.stage / "ground30" / ".entries")["sizes"])
        return subprocess.CompletedProcess(command, 0)


@pytest.fixture
def cut_row61(tmp_path, monkeypatch):
    monkeypatch.setattr(g.gp, "_drop_row", lambda *a: None)  # never the real source cache
    _row_entries(tmp_path, 61, 360)
    (tmp_path / "ground30" / ".entries" / f"{N61}.json").unlink()
    _tile(tmp_path / "ground30", N61, [600, 300], [0, 3], [5, 7], {"0_0.binz": 5, "1_1.binz": 7})
    return tmp_path


def _fake(monkeypatch, stage: Path, failures: int) -> _FakeR2:
    r2 = _FakeR2(stage, failures)
    monkeypatch.setattr(g, "_run", r2.run)
    monkeypatch.setattr(g, "_sleep", r2.sleeps.append)
    monkeypatch.setattr(g, "remote_sizes", lambda bucket, endpoint, env, la: dict(r2.held))
    return r2


def test_a_transient_upload_failure_is_retried_then_verified(cut_row61, monkeypatch):
    r2 = _fake(monkeypatch, cut_row61, failures=2)
    g.release_row(cut_row61, 61, 8, set(), "<bucket>", "<r2_endpoint>", {})
    assert r2.sleeps == [g.UPLOAD_PAUSE_S, g.UPLOAD_PAUSE_S]
    assert json.loads((cut_row61 / "ground30" / ".uploaded" / "61.json").read_text())["files"] == 362
    assert not (cut_row61 / "ground30" / N61).exists()  # verified, so cleared


def test_a_stray_key_on_r2_is_reported_and_the_row_still_verifies(cut_row61, monkeypatch, capsys):
    r2 = _fake(monkeypatch, cut_row61, failures=0)
    r2.held[f"{g.KEY_PREFIX}{N61}/9_9.binz"] = 4  # left by an earlier cut of the tile
    g.release_row(cut_row61, 61, 8, set(), "<bucket>", "<r2_endpoint>", {})
    assert (cut_row61 / "ground30" / ".uploaded" / "61.json").exists() and not (cut_row61 / "ground30" / N61).exists()
    out = capsys.readouterr().out
    assert "1 key on R2 the row does not list" in out and f"{N61}/9_9.binz" in out


def test_an_upload_that_keeps_failing_deletes_nothing(cut_row61, monkeypatch):
    r2 = _fake(monkeypatch, cut_row61, failures=10**6)
    with pytest.raises(subprocess.CalledProcessError):
        g.release_row(cut_row61, 61, 8, set(), "<bucket>", "<r2_endpoint>", {})
    assert len(r2.sleeps) == g.UPLOAD_RETRIES and r2.calls == g.UPLOAD_RETRIES + 1
    assert (cut_row61 / "ground30" / N61 / "0_0.binz").exists() and (cut_row61 / "ground30" / N61 / "1_1.binz").exists()
    assert not (cut_row61 / "ground30" / ".uploaded" / "61.json").exists()


class _Pipeline:
    """A fake cutter and uploader that log their start and end, with uploads slower than cuts."""

    def __init__(self, cut_s: float = 0.05, upload_s: float = 0.15, fail: int | None = None) -> None:
        self.cut_s, self.upload_s, self.fail = cut_s, upload_s, fail
        self.events: list[tuple[str, int]] = []
        self.lock = threading.Lock()
        self.in_flight = self.most_in_flight = 0

    def log(self, what: str, la: int) -> None:
        with self.lock:
            self.events.append((what, la))

    def cut(self, la: int) -> dict:
        self.log("cut start", la)
        time.sleep(self.cut_s)
        self.log("cut end", la)
        return {"t0": time.monotonic(), "cut_now": 0, "cut_s": 0.0}

    def upload(self, la: int, cut: dict) -> None:
        with self.lock:
            self.in_flight += 1
            self.most_in_flight = max(self.most_in_flight, self.in_flight)
        self.log("upload start", la)
        time.sleep(self.upload_s)
        with self.lock:
            self.in_flight -= 1
        if la == self.fail:
            self.log("upload failed", la)
            raise SystemExit(f"row {la}: upload not verified; run again to resume")
        self.log("upload end", la)


def test_the_next_cut_starts_before_the_row_above_is_uploaded():
    p = _Pipeline()
    g.release_rows([61, 60, 59], p.cut, p.upload)
    e = p.events
    assert e.index(("cut start", 60)) < e.index(("upload end", 61))
    assert e.index(("cut start", 59)) < e.index(("upload end", 60))
    assert [la for what, la in e if what == "cut start"] == [61, 60, 59]  # north to south, one at a time
    assert all(e.index(("cut end", la)) < e.index(("cut start", la - 1)) for la in (61, 60))
    assert [la for what, la in e if what == "upload end"] == [61, 60, 59]


def test_two_uploads_never_overlap():
    p = _Pipeline(cut_s=0.01, upload_s=0.1)  # cuts far faster than uploads: the uploads queue up
    g.release_rows([5, 4, 3, 2, 1], p.cut, p.upload)
    assert p.most_in_flight == 1
    e = p.events
    assert all(e.index(("upload end", la)) < e.index(("upload start", la - 1)) for la in (5, 4, 3, 2))


def test_a_skipped_row_uploads_nothing_and_the_rest_go_on():
    p = _Pipeline()
    g.release_rows([3, 2, 1], lambda la: None if la == 2 else p.cut(la), p.upload)
    assert [la for what, la in p.events if what == "upload end"] == [3, 1]


def test_a_failed_upload_stops_after_the_cut_in_progress():
    p = _Pipeline(cut_s=0.3, upload_s=0.05, fail=61)  # the upload of 61 fails during the cut of 60
    with pytest.raises(SystemExit, match="row 61"):
        g.release_rows([61, 60, 59, 58], p.cut, p.upload)
    e = p.events
    assert e.index(("upload failed", 61)) < e.index(("cut end", 60))
    assert [la for what, la in e if what == "cut start"] == [61, 60]  # the cut in progress finished, no more
    assert ("cut end", 60) in e
    assert [la for what, la in e if what.startswith("upload start")] == [61]  # 60 is not uploaded


def test_a_failed_background_upload_deletes_nothing_of_its_row(cut_row61, monkeypatch):
    r2 = _fake(monkeypatch, cut_row61, failures=10**6)
    p = _Pipeline(cut_s=0.01)

    def cut(la):
        return p.cut(la) if la != 61 else {"t0": time.monotonic(), "cut_now": 0, "cut_s": 0.0}

    with pytest.raises(subprocess.CalledProcessError):
        g.release_rows([61, 60, 59], cut, lambda la, c: g.upload_phase(cut_row61, la, c, "<bucket>", "<r2_endpoint>", {}))
    assert r2.calls >= 1
    assert (cut_row61 / "ground30" / N61 / "0_0.binz").exists() and (cut_row61 / "ground30" / N61 / "1_1.binz").exists()
    assert not (cut_row61 / "ground30" / ".uploaded" / "61.json").exists()
    assert [la for what, la in p.events if what == "cut start"] == [60]  # 60's cut finished, 59's never began


def test_the_tile_generation_is_read_from_the_sites_version_file():
    assert g.tile_generation(g.VERSION_FILE) == 1


def test_a_version_file_without_the_constant_is_refused(tmp_path):
    path = tmp_path / "version.js"
    path.write_text("export const EARTH_VERSION = '1.0.0';\n")
    with pytest.raises(SystemExit, match="TILE_GENERATION"):
        g.tile_generation(path)


@pytest.mark.parametrize("dry_run", [True, False])
def test_a_second_tile_generation_is_refused_before_any_aws_call(tmp_path, monkeypatch, dry_run):
    path = tmp_path / "version.js"
    path.write_text("export const TILE_GENERATION = 2;\n")

    def boom(*a, **k):
        raise AssertionError("aws or tofu was called")

    monkeypatch.setattr(g, "VERSION_FILE", path)
    monkeypatch.setattr(g, "tofu_output", boom)
    monkeypatch.setattr(g.subprocess, "run", boom)
    monkeypatch.setattr(g, "_run", boom)
    monkeypatch.setattr(g.gp, "known_tiles", boom)
    stage = tmp_path / "stage"
    monkeypatch.setattr(sys, "argv", ["ground30_release.py", "--stage", str(stage), *(["--dry-run"] if dry_run else [])])
    with pytest.raises(SystemExit, match="terragrok-33y"):
        g.main()
    assert not stage.exists()
