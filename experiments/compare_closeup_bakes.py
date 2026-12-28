"""Compare the Python close-up bake with the JS one (viewer/src/closeupBake) on real places.

    uv run --extra diffusion python experiments/compare_closeup_bakes.py [--reuse] [name ...]

Bakes each place with Python (timed) into out/compare_closeups/python/ (cutting the 30 m ground it
needs on demand), runs compare_closeup_bakes.mjs for the JS bake (timed, after one warm-up bake, served
from the local pieces folder) into out/compare_closeups/js/, then prints the metrics and writes
out/compare_closeups/metrics.json.

What "the two bakes agree to the byte" means here is the data a close-up holds, not the text of its
files. Three things were never meant to be the same on the two sides: the gzip container around the
packed files (Python's zlib against the browser's CompressionStream compress the same bytes
differently), the formatting of the JSON text (separators, escapes, 4800.0 against 4800), and who the
close-up says it is (a browser bake is earth_closeup_local_<slug> with the name as typed; this
command-line bake is earth_closeup_<name> with the name title-cased).

So a place PASSES when:
  - each packed file (height.u16z, masks.u8z, climate.u8z, ice.u8z) unzips to the same bytes (ice.u8z: or neither
    side wrote one, the place having no mapped glacier);
  - rivers.json and lakes.json are equal as parsed JSON, every number compared exactly;
  - the metadata .json is equal as parsed JSON in every key but those in META_NOT_COMPARED (id, title,
    closeup.name); any other key that differs, or is on one side only, fails;
  - and, as a check on the readers, the decoded heights, masks, climate, rivers and lakes are equal.
Whether each raw file is also byte-equal is in the output (`files`, `bytes_equal`) for information
only: it does not decide pass or fail.

A place either bake refuses or fails on is listed by name with the reason. The last line printed
counts the places that passed, differed and were refused (allowed or not); the exit code is 0 when
every baked place passes and every refusal is allowed, else 1. A refusal is allowed only when the place
names it in compare_closeup_places.json: "browserRefuses" (why) with "error" (text the browser's
message must contain) for a refusal by the browser alone (canadian_shield: over the 25 MB limit), and
"bothRefuse" with "error" for a place both bakes must refuse with that message (qingshui_cliffs: the
sea too deep for an 8 km close-up). Any other error, or a Python failure on a place without
"bothRefuse", is not allowed; a "bothRefuse" place either side bakes fails.
The places are in compare_closeup_places.json. Python bakes are always redone, so a changed
earth_closeup.py cannot be compared against a stale bake; --reuse keeps an existing one (and the
time it was baked in). Nothing under out/ is committed.
"""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(HERE))
OUT = REPO / "out" / "compare_closeups"
PLACES = {p["name"]: p for p in json.loads((HERE / "compare_closeup_places.json").read_text())}


def load(dirpath: Path, stem: str):
    import tile_pack

    meta = json.loads((dirpath / f"{stem}json").read_text())
    n, p = meta["size"], meta["packed"]
    h = tile_pack.unpack_heights((dirpath / f"{stem}height.u16z").read_bytes(), n)  # at the default offset
    steps = np.rint((h - np.float32(tile_pack.HEIGHT_OFFSET)) / np.float32(tile_pack.HEIGHT_STEP)).astype(np.int64)
    h = steps * p["heightStep"] + p["heightOffset"]  # this bake's own
    masks = tile_pack.unpack_planes((dirpath / f"{stem}masks.u8z").read_bytes(), n)
    clim = tile_pack.unpack_planes((dirpath / f"{stem}climate.u8z").read_bytes(), meta["climateSize"])
    rivers = json.loads((dirpath / f"{stem}rivers.json").read_text())
    lakes = json.loads((dirpath / f"{stem}lakes.json").read_text())
    return meta, h, masks, clim, rivers, lakes


# The files both bakes write: (Python's suffix after earth_closeup_<name>., the JS bake's file name)
FILES = [("height.u16z", "height.u16z"), ("masks.u8z", "masks.u8z"), ("climate.u8z", "climate.u8z"), ("ice.u8z", "ice.u8z"),
         ("rivers.json", "rivers.json"), ("lakes.json", "lakes.json"), ("json", "json")]


def _flat(value, prefix: str = "") -> dict:
    """A JSON value as {dotted key: leaf}, lists of scalars kept whole."""
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            out.update(_flat(v, f"{prefix}.{k}" if prefix else k))
        return out
    if isinstance(value, list) and value and isinstance(value[0], (dict, list)):
        out = {}
        for i, v in enumerate(value):
            out.update(_flat(v, f"{prefix}[{i}]"))
        return out
    return {prefix: value}


# Metadata keys a browser bake and this one set differently by design (see the docstring)
META_NOT_COMPARED = ("id", "title", "closeup.name")
_ABSENT = object()


def compare_files(py_dir: Path, py_stem: str, js_dir: Path) -> dict:
    """Per written file: `bytes_equal` and sizes (information), and `content_equal`, which decides: the
    unzipped bytes of a packed file, the parsed JSON of rivers and lakes, and the parsed metadata in
    every key but META_NOT_COMPARED (`differing_keys` lists every key that differs, excepted or not)."""
    import gzip

    out = {}
    for suffix, js_name in FILES:
        paths = (py_dir / f"{py_stem}{suffix}", js_dir / js_name)
        if suffix == "ice.u8z" and not all(p.exists() for p in paths):  # only a place with glaciers has one
            same = not any(p.exists() for p in paths)
            out[suffix] = {"bytes_equal": same, "sizes": [p.stat().st_size if p.exists() else 0 for p in paths], "content_equal": same}
            continue
        a, b = (p.read_bytes() for p in paths)
        got = {"bytes_equal": a == b, "sizes": [len(a), len(b)]}
        if suffix.endswith("z"):
            got["content_equal"] = gzip.decompress(a) == gzip.decompress(b)
        elif suffix != "json":
            got["content_equal"] = json.loads(a) == json.loads(b)
        else:
            fa, fb = _flat(json.loads(a)), _flat(json.loads(b))
            diff = {k: [fa.get(k, _ABSENT), fb.get(k, _ABSENT)] for k in sorted(set(fa) | set(fb)) if fa.get(k, _ABSENT) != fb.get(k, _ABSENT)}
            got["content_equal"] = all(k in META_NOT_COMPARED for k in diff)
            got["differing_keys"] = {k: ["(absent)" if x is _ABSENT else x for x in v] for k, v in diff.items()}
        out[suffix] = got
    return out


def iou(a: np.ndarray, b: np.ndarray) -> float:
    union = np.count_nonzero(a | b)
    return 1.0 if union == 0 else np.count_nonzero(a & b) / union


def same_items(a: list, b: list) -> dict:
    """Deep equality of two lists of records, and how many differ (by position) when not."""
    if a == b:
        return {"equal": True, "differ": 0}
    pairs = list(zip(a, b))
    out = {"equal": False, "lengths": [len(a), len(b)], "differ": sum(x != y for x, y in pairs) + abs(len(a) - len(b))}
    # a river's discharge `q` is a sum over thousands of cells: say how far it is off, and what else differs
    out["differ_besides_q"] = sum({k: v for k, v in x.items() if k != "q"} != {k: v for k, v in y.items() if k != "q"} for x, y in pairs)
    out["max_rel_q"] = max((abs(x["q"] - y["q"]) / max(abs(x["q"]), 1e-9) for x, y in pairs if "q" in x and "q" in y), default=0.0)
    return out


def allowed_refusal(place: dict, py_error: str | None, js_error: str | None) -> str | None:
    """Why a refused place's refusal is allowed (from the places file), or None when it is not: the
    browser alone refusing with the named "error" for a "browserRefuses" place, both sides refusing
    with it for a "bothRefuse" one."""
    want = place.get("error")
    if not want or js_error is None or want not in js_error:
        return None
    if "bothRefuse" in place:
        return place["bothRefuse"] if py_error is not None and want in py_error else None
    if "browserRefuses" in place:
        return place["browserRefuses"] if py_error is None else None
    return None


def main() -> None:
    import earth_closeup as ec
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--reuse", action="store_true", help="keep existing Python bakes instead of baking again")
    ap.add_argument("--pieces", type=Path, help="the close-up pieces folder the JS bake reads (default out/closeup_pieces)")
    args = ap.parse_args()
    names = args.names or list(PLACES)
    py_dir = OUT / "python"
    py_seconds = {}
    py_errors = {}
    for name in names:
        pl, d = PLACES[name], py_dir / name
        stamp = d / "python_seconds.json"
        if args.reuse and stamp.exists():
            py_seconds[name] = json.loads(stamp.read_text())
            continue
        t0 = time.perf_counter()
        try:
            ec.bake_closeup(name, pl["lat"], pl["lon"], pl["km"], pl["redRock"], worlds_dir=d)
        except Exception as exc:  # noqa: BLE001 - reported with the place, the others still compared
            py_errors[name] = f"{type(exc).__name__}: {exc}"
            print(f"{name}: the Python bake stopped: {py_errors[name]}", flush=True)
            continue
        py_seconds[name] = time.perf_counter() - t0
        stamp.write_text(json.dumps(py_seconds[name]))
    # The JS bake reads the ground the Python one cut (a "bothRefuse" place is refused after its ground is cut)
    js_names = [n for n in names if n not in py_errors or "bothRefuse" in PLACES[n]]
    if js_names:
        subprocess.run(["node", str(HERE / "compare_closeup_bakes.mjs"), *(["--pieces", str(args.pieces)] if args.pieces else []), *js_names], check=True, cwd=REPO)
    timings = json.loads((OUT / "js" / "timings.json").read_text())
    rows = []
    for name in names:
        if name in py_errors or name in timings.get("errors", {}):
            js_error = timings.get("errors", {}).get(name)
            because = allowed_refusal(PLACES[name], py_errors.get(name), js_error)
            rows.append({"place": name, "verdict": "refused" if because is None else "refused (allowed)",
                         "python_error": py_errors.get(name), "js_error": js_error,
                         "allowed_because": because,
                         "py_seconds": py_seconds.get(name)})
            continue
        pm, ph, pk, pc, pr, pl_ = load(py_dir / name, f"earth_closeup_{name}.")
        jm, jh, jk, jc, jr, jl = load(OUT / "js" / name, "")  # the JS bake's files are not prefixed with the id
        d = np.abs(ph - jh)
        step = pm["packed"]["heightStep"]  # the close-up's own step, 1/32
        files = compare_files(py_dir / name, f"earth_closeup_{name}.", OUT / "js" / name)
        decoded = {"heights": bool(np.array_equal(ph, jh)), "masks": bool(np.array_equal(pk, jk)),
                   "climate": bool(np.array_equal(pc, jc)), "rivers": pr == jr, "lakes": pl_ == jl}
        differs = [f"{k} (content)" for k, v in files.items() if not v["content_equal"]] + [f"{k} (decoded)" for k, v in decoded.items() if not v]
        rows.append({
            "place": name,
            "verdict": "passes" if not differs else "differs", "differs": differs,
            "files": files,
            "h_mean": float(d.mean()), "h_p99": float(np.percentile(d, 99)), "h_max": float(d.max()),
            "h_px_differ": int(np.count_nonzero(d > 0)), "h_px_over_one_step": int(np.count_nonzero(d > step * 1.01)),
            "river_iou": iou(pk[..., 0] > 0, jk[..., 0] > 0), "lake_iou": iou(pk[..., 1] > 0, jk[..., 1] > 0),
            "river_px_differ": int(np.count_nonzero((pk[..., 0] > 0) != (jk[..., 0] > 0))),
            "lake_px_differ": int(np.count_nonzero((pk[..., 1] > 0) != (jk[..., 1] > 0))),
            "curvature_px_differ": int(np.count_nonzero(pk[..., 2] != jk[..., 2])),
            "moisture_px_differ": int(np.count_nonzero(pk[..., 3] != jk[..., 3])),
            "moisture_mean_diff": float(np.abs(pk[..., 3].astype(np.int16) - jk[..., 3]).mean()),
            "rivers": (pm["riverCount"], jm["riverCount"]), "lakes": (pm["lakeCount"], jm["lakeCount"]),
            "rivers_json": same_items(pr, jr), "lakes_json": same_items(pl_, jl),
            "clim": [float(np.abs(pc[..., c].astype(np.int16) - jc[..., c].astype(np.int16)).mean()) for c in range(4)],
            "biome": pm["biome"] == jm["biome"],
            "decoded_equal": decoded,
            # Below 0 is the sea bed (and any land below sea level, as at the Dead Sea): its share and lowest point
            "below_0_share": float(np.count_nonzero(ph < 0) / ph.size), "lowest": float(ph.min()),
            "lake_px": int(np.count_nonzero(pk[..., 1] > 0)),
            "py_seconds": py_seconds[name], "js_seconds": timings[name],
            "js_download_mb": {k: v / 1e6 for k, v in timings.get("downloads", {}).get(name, {}).items()},
        })
    same = [r["place"] for r in rows if r["verdict"] == "passes"]
    differ = [r for r in rows if r["verdict"] == "differs"]
    refused = [r for r in rows if r["verdict"].startswith("refused")]
    failing = differ + [r for r in refused if r["verdict"] == "refused"]
    for name in names:
        if "browserRefuses" in PLACES[name] and not any(r["place"] == name for r in refused):
            print(f"note: {name} is allowed to be refused by the browser but was baked")
        if "bothRefuse" in PLACES[name] and not any(r["place"] == name for r in refused):
            print(f"EXPECTED REFUSAL {name}: both bakes should refuse it ({PLACES[name]['bothRefuse']}) but both baked it")
            failing.append({"place": name})
    summary = (f"{len(same)} passed, {len(differ)} differed, {len(refused)} refused or failed "
               f"({sum(r['verdict'] == 'refused (allowed)' for r in refused)} allowed, {sum(r['verdict'] == 'refused' for r in refused)} not allowed) of {len(rows)} places")
    result = {"machine": timings["machine"], "summary": summary, "places": rows}
    (OUT / "metrics.json").write_text(json.dumps(result, indent=1))
    print(json.dumps(result, indent=1))
    for r in differ:
        print(f"DIFFERS {r['place']}: {', '.join(r['differs'])}")
    for r in refused:
        why = r["js_error"] if r["python_error"] is None else f"Python: {r['python_error']}; browser: {r['js_error']}"
        tail = f" (allowed: {r['allowed_because']})" if r["allowed_because"] else ""
        print(f"REFUSED {r['place']}: {why}{tail}")
    print(summary)
    if failing:
        sys.exit(1)


if __name__ == "__main__":
    main()
