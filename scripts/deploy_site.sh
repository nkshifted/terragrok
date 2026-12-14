#!/usr/bin/env bash
# Build the Earth explorer against the tiles origin and publish it to Cloudflare Pages.
#
# Usage: scripts/deploy_site.sh [--build-only] [--tiles-url URL]
#   --build-only   stop after the build and the tiles-URL check (no deploy, no credentials)
#   --tiles-url    use this tiles origin instead of the `tiles_url` tofu output
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$root/infra/cloudflare"

build_only=0
tiles_url=""
while [ $# -gt 0 ]; do
  case "$1" in
    --build-only) build_only=1 ;;
    --tiles-url)
      [ $# -ge 2 ] || { echo "--tiles-url needs a value" >&2; exit 2; }
      tiles_url="$2"
      shift
      ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -z "$tiles_url" ]; then
  tiles_url="$(tofu -chdir="$infra" output -raw tiles_url)"
fi
: "${tiles_url:?tiles_url is empty}"

cd "$root/viewer"
npm ci
VITE_WORLDS_BASE="$tiles_url" npm run build

printf '%s\n' '{"mode":"earth"}' > dist/app-config.json

if ! grep -l -F -- "$tiles_url" dist/assets/*.js > /dev/null; then
  echo "build does not reference the tiles URL $tiles_url" >&2
  exit 1
fi
echo "build references $tiles_url"

if [ "$build_only" -eq 1 ]; then
  exit 0
fi

pages_project="$(tofu -chdir="$infra" output -raw pages_project)"
account_id="$(tofu -chdir="$infra" output -raw account_id)"
deploy_token="$(tofu -chdir="$infra" output -raw deploy_token)"

# Run from viewer/: wrangler uploads ./functions (the suggestion box's endpoint) with the site.
CLOUDFLARE_API_TOKEN="$deploy_token" CLOUDFLARE_ACCOUNT_ID="$account_id" \
  wrangler pages deploy dist --project-name "$pages_project" --branch main --commit-dirty=true
