"""Upload the Earth tiles to the R2 bucket and purge the zone cache.

Run `just deploy-tiles` after `tofu apply` in infra/cloudflare. `--dry-run` prints what
would be uploaded and touches neither the network nor tofu.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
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


def select_files(names: list[str], ids: list[str]) -> list[str]:
    missing = [i for i in ids if f"earth_closeup_{i}.json" not in names]
    if missing:
        raise SystemExit(f"no earth_closeup_<id>.json for: {', '.join(missing)}")
    prefixes = tuple(f"earth_closeup_{i}." for i in ids)
    return [
        n
        for n in names
        if n != "earth_closeups.json"
        and (n.startswith(("earth_x", "earth_overview.")) or n == "earth_manifest.json" or n.startswith(prefixes))
    ]


def upload_commands(bucket: str, endpoint: str, worlds: Path, ids: list[str], staged: Path) -> list[list[str]]:
    """The aws calls, one include per pattern. Later filters win, so the order matters."""
    dest = f"s3://{bucket}/"
    common = ["--endpoint-url", endpoint, "--only-show-errors"]

    def sync(includes: list[str], *tail: str) -> list[str]:
        flags = ["--exclude", "*"]
        for pattern in includes:
            flags += ["--include", pattern]
        return ["aws", "s3", "sync", str(worlds), dest, *common, *flags, *tail, "--cache-control", CACHE]

    closeups = [f"earth_closeup_{i}.*" for i in ids]
    json_includes = ["earth_x*.json", "earth_manifest.json"] + [
        p for i in ids for p in (f"earth_closeup_{i}.json", f"earth_closeup_{i}.*.json")
    ]
    return [
        sync(json_includes, "--content-type", "application/json"),
        sync(["earth_x*", *closeups], "--exclude", "*.json", "--content-type", "application/octet-stream"),
        sync(["earth_overview.jpg"], "--content-type", "image/jpeg"),
        ["aws", "s3", "cp", str(worlds / "earth_manifest.json"), dest + "earth_manifest.json", *common,
         "--cache-control", "no-cache", "--content-type", "application/json"],
        ["aws", "s3", "cp", str(staged / "earth_closeups.json"), dest + "earth_closeups.json", *common,
         "--cache-control", "no-cache", "--content-type", "application/json"],
    ]  # fmt: skip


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
    args = parser.parse_args()
    worlds: Path = args.worlds

    if not (worlds / "earth_manifest.json").is_file():
        raise SystemExit(f"{worlds / 'earth_manifest.json'} is missing: bake the Earth tiles first")

    ids = read_closeup_ids(CLOSEUP_LIST)
    names = sorted(p.name for p in worlds.iterdir() if p.is_file())
    selected = select_files(names, ids)
    entries = public_closeups(json.loads((worlds / "earth_closeups.json").read_text()), ids)

    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp)
        (staged / "earth_closeups.json").write_text(json.dumps(entries))

        if args.dry_run:
            tiles = [n for n in selected if n.startswith("earth_x")]
            closeup_files = [n for n in selected if n.startswith("earth_closeup_")]
            print(f"earth_x files: {len(tiles)}")
            print("manifest: 1, overview: 1")
            print(f"close-up files: {len(closeup_files)} ({len(ids)} close-ups)")
            print(f"earth_closeups.json: {len(entries)} entries: {', '.join(e['id'] for e in entries)}")
            for command in upload_commands("<bucket>", "<r2_endpoint>", worlds, ids, staged):
                print(shlex.join(command))
            print("then: purge the zone cache (purge_everything)")
            return

        bucket = tofu_output("bucket_name")
        endpoint = tofu_output("r2_endpoint")
        env = child_env(os.environ, tofu_output("r2_access_key_id"), tofu_output("r2_secret_access_key"))
        for command in upload_commands(bucket, endpoint, worlds, ids, staged):
            subprocess.run(command, env=env, check=True)

    purge_cache(tofu_output("zone_id"), tofu_output("deploy_token"))
    print(f"uploaded {len(selected) + 1} files to {bucket} and purged the cache")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"upload failed: {error.cmd[:4]} exited {error.returncode}")
