#!/usr/bin/env bash
# Download every note in the suggestion box to out/suggestions.json (as stored) and
# out/suggestions.txt (to read). Reads only; run from the checkout that holds the tofu state.
#
# Usage: scripts/fetch_suggestions.sh [--from FILE]
#   --from FILE   format a `wrangler d1 execute --json` result already on disk (no Cloudflare call)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$root/infra/cloudflare"
out="$root/out"
mkdir -p "$out"

from=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from)
      [ $# -ge 2 ] || { echo "--from needs a file" >&2; exit 2; }
      from="$2"
      shift
      ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -z "$from" ]; then
  db="$(tofu -chdir="$infra" output -raw suggestions_db)"
  account_id="$(tofu -chdir="$infra" output -raw account_id)"
  deploy_token="$(tofu -chdir="$infra" output -raw deploy_token)"
  from="$out/suggestions.json"
  # No table yet means nobody has written: wrangler fails with "no such table", reported below
  CLOUDFLARE_API_TOKEN="$deploy_token" CLOUDFLARE_ACCOUNT_ID="$account_id" \
    wrangler d1 execute "$db" --remote --json \
    --command "SELECT id, created_at, place, text, ua, ip_hash FROM suggestions ORDER BY id" > "$from" || {
    if grep -q "no such table" "$from" 2>/dev/null; then
      echo "The suggestion box is empty: nobody has written yet."
      exit 0
    fi
    cat "$from" >&2
    exit 1
  }
fi

python3 - "$from" "$out/suggestions.txt" <<'PY'
import json
import sys

src, dst = sys.argv[1], sys.argv[2]
data = json.load(open(src, encoding="utf-8"))
rows = data[0]["results"] if isinstance(data, list) else data["results"]
with open(dst, "w", encoding="utf-8") as f:
    for r in rows:
        f.write(f"#{r['id']}  {r['created_at']}  {r.get('place') or ''}\n")
        f.write(r["text"].rstrip() + "\n")
        f.write(f"    (sender {r.get('ip_hash', '')}; {r.get('ua') or 'no browser named'})\n\n")
print(f"{len(rows)} suggestion(s): {dst}")
PY
