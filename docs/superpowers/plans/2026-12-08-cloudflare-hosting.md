# Cloudflare Hosting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let friends explore Earth at `https://terragrok.moviesgonebad.com`. The viewer is
served by Cloudflare Pages, and the tiles come from R2 at
`https://terragrok-tiles.moviesgonebad.com`. Everything that can be automated is created by an
OpenTofu module, and the uploads are done by two `just` recipes.

**Architecture:**
- **The viewer:** every `/worlds/` address goes through one helper, set by `VITE_WORLDS_BASE`,
  and the build stops copying `public/worlds`.
- **`infra/cloudflare/`:** builds the zone, bucket, custom domains, CORS, cache rule, Pages
  project and deploy token with the official Cloudflare provider. State is kept locally.
- **`scripts/deploy_tiles.py`:** uploads the Earth tiles and seven close-ups with the AWS CLI,
  over R2's S3 endpoint.
- **`scripts/deploy_site.sh`:** builds the viewer in earth mode and publishes it with Wrangler.

**Tech Stack:** OpenTofu 1.13.9, `cloudflare/cloudflare` ~> 5.30, Vite 6 (vanilla JS, `node --test`),
Python 3.12 (uv, pytest), AWS CLI v2, Wrangler 4.

**Spec:** `docs/superpowers/specs/2026-12-08-cloudflare-hosting-design.md`

## Global Constraints

**Addresses and names:**
- Domain `moviesgonebad.com`.
- Site host `terragrok.moviesgonebad.com`, tile host `terragrok-tiles.moviesgonebad.com`.
- R2 bucket `terragrok-worlds`, Pages project `terragrok`, production branch `main`.

**Secrets and state:**
- `cloudflare_api_token` and `cloudflare_account_id` go only in
  `infra/cloudflare/terraform.tfvars.secret`, which git ignores.
- `terraform.tfvars.secret.example` is committed.
- The repo is public: no account ID, token or key in any committed file.
- State stays local and is ignored: `.terraform/`, `*.tfstate`, `*.tfstate.*`.
- `.terraform.lock.hcl` is committed.

**Files the plan must not touch:**
- `viewer/public/app-config.json` stays committed as `{"mode":"full"}`. Only the deployed copy
  says `earth`.
- Never commit `viewer/public/worlds/earth_closeups.json` or any untracked
  `viewer/public/worlds/earth_closeup_*` file. They are the user's own work.

**Close-ups:**
- Seven ship: `earth_closeup_everest`, `earth_closeup_fuji`, `earth_closeup_grand_canyon`,
  `earth_closeup_kilimanjaro`, `earth_closeup_lake_como`, `earth_closeup_matterhorn` and
  `earth_closeup_mt_ranier`.
- The `mt_ranier` spelling matches the files.

**Uploads:**
- Tile source: `viewer/public/worlds` of the checkout the recipe runs from (the main checkout
  in practice).
- Generated planets are never uploaded: `planet_*`, `tile_*`, `catalog.json` and
  `synthesized_catalog.json`.
- `Cache-Control`:
  - `public, max-age=3600` on tile and close-up files;
  - `no-cache` on `earth_manifest.json` and `earth_closeups.json`.

**Behaviour:**
- With `VITE_WORLDS_BASE` unset, the explorer behaves exactly as today (`/worlds`).
- No real `tofu apply`, upload or deploy runs during this plan. They need the user's card,
  token and GoDaddy change, and they run from the main checkout after the merge.

## Review Focus

1. **A trailing slash in `VITE_WORLDS_BASE`** (`https://host/`) must not produce `//` in tile
   addresses. Pinned by a `worldsUrl` test.
2. **Tile ids with characters that need escaping:** `tileStream.js` encodes the id today, and
   that must survive the move. Pinned by a test that uses an id with a space.
3. **A close-up named in `infra/public_closeups.txt` but missing** from the list or the files
   must stop the upload before anything is sent, instead of publishing a broken link. Pinned
   by a pytest.
4. **The globe's texture comes from another origin** once it moves to the tile host. It needs
   CORS on the bucket, and the image must be loaded with `crossOrigin = 'anonymous'`, or WebGL
   refuses it. Checked in Task 6's cross-origin preview.
5. **`npm run build` must still include `app-config.json`, `characters/`, `vehicles/` and
   `planet/`** after `worlds/` is left out. Pinned by a test of the copy filter, and by checking
   the build.

---

### Task 1: One tile address in the viewer

**Files:**
- Create: `viewer/src/worldsUrl.js`, `viewer/tests/worldsUrl.test.mjs`
- Modify: `viewer/src/main.js` (lines 527, 1523, 1530–1535, 2620, 2623, 2645, 2658, 2756),
  `viewer/src/earthPicker.js` (lines 237–267 and 345, 405), `viewer/src/planet.js:1241`,
  `viewer/src/tileStream.js` (lines 191, 366), `viewer/planet.html:572`

**Interfaces:**
- Produces: `worldsUrl(name: string, base?: string): string`, and `WORLDS_BASE: string`
  (default `'/worlds'`, read from `import.meta.env?.VITE_WORLDS_BASE`).
  - `name` is the path under the worlds folder. It is used as given: callers encode ids
    themselves, as `tileStream.js` already does.
  - Trailing slashes on `base` are dropped.

- [ ] **Step 1: Write the failing tests**

```js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLDS_BASE, worldsUrl } from '../src/worldsUrl.js';

test('default base is /worlds', () => {
  assert.equal(WORLDS_BASE, '/worlds');
  assert.equal(worldsUrl('earth_manifest.json'), '/worlds/earth_manifest.json');
});
test('a remote base is used as given', () => {
  assert.equal(worldsUrl('earth_x40_y30.json', 'https://terragrok-tiles.moviesgonebad.com'),
    'https://terragrok-tiles.moviesgonebad.com/earth_x40_y30.json');
});
test('trailing slashes on the base never double up', () => {
  assert.equal(worldsUrl('a.json', 'https://h.example/'), 'https://h.example/a.json');
  assert.equal(worldsUrl('a.json', '/worlds//'), '/worlds/a.json');
});
test('an encoded id passes through unchanged', () => {
  assert.equal(worldsUrl(`${encodeURIComponent('odd id')}.json`), '/worlds/odd%20id.json');
});
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd viewer && node --test tests/worldsUrl.test.mjs`
Expected: FAIL, with the module not found.

- [ ] **Step 3: Implement `viewer/src/worldsUrl.js`**

`WORLDS_BASE` = `import.meta.env?.VITE_WORLDS_BASE || '/worlds'`. The optional chaining keeps
it importable under `node --test`, where `import.meta.env` is undefined.

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd viewer && node --test tests/worldsUrl.test.mjs`
Expected: PASS (4 tests).

- [ ] **Step 5: Route every `/worlds/` address through it**

Replace each `'/worlds/…'` and `` `/worlds/${…}` `` literal at the lines above with
`worldsUrl(…)`, keeping the fetch options as they are.

- `/api/worlds…` addresses are the Python server and do not change.
- `main.js:1530` passes a base to `loadTileRasters`. Pass `worldsUrl(worldId)`.
- `tileStream.js:191` becomes `worldsUrl(encodeURIComponent(st.tileId))`.
- `planet.html:572`:
  - Drop the `src` attribute. Keep the `alt` and `draggable`.
  - In `setupEarthView` (`earthPicker.js`), right after `flat` is found, set:
    - `img.crossOrigin = 'anonymous'`;
    - then `img.src = worldsUrl('earth_overview.jpg')`.
  - That happens before `createGlobe` reads `img.src` (line 267).
  - Check how `createGlobe` loads that URL. If it uses its own loader (a `TextureLoader` or an
    `Image`), make sure that loader also asks for `crossOrigin = 'anonymous'`.

- [ ] **Step 6: Check that no literal is left, and that the tests pass**

Run: `grep -rn "'/worlds\|\`/worlds\|\"/worlds" viewer/src viewer/*.html`
Expected: no output. The `/api/worlds` matches don't hit, because the pattern starts at `/worlds`.

Run: `cd viewer && npm ci && node --test "tests/*.test.mjs"`
Expected: all pass.

- [ ] **Step 7: Check the dev server is unchanged**

Start the dev server from this worktree, with the tiles linked in from the main checkout:
`ln -s /Users/noam/Workspace/terragrok/viewer/public/worlds/* viewer/public/worlds/`, done for
the untracked files only. Remove the links afterwards. Or use `preview_start` with a
temporary `.claude/launch.json` entry on another port.

Open `/planet.html`. The Earth map shows, a click on Iceland streams tiles, and Everest opens.
The console shows no errors and the network shows no 404s for `/worlds/`.

- [ ] **Step 8: Commit**

Commit `worldsUrl.js`, its test and the five edited files. The message ends with the
attribution line, and names terragrok-62a.

### Task 2: The build leaves the tiles out

**Files:**
- Create: `viewer/build/copyPublic.js`, `viewer/tests/copyPublic.test.mjs`
- Modify: `viewer/vite.config.js`

**Interfaces:**
- Produces:
  - `shouldCopy(relPath: string): boolean`: false for `worlds` and anything under `worlds/`,
    true for everything else.
  - `copyPublicPlugin(): import('vite').Plugin`: a plugin for builds only (`apply: 'build'`).
    In `writeBundle` it copies `viewer/public` into the output folder with
    `fs.cpSync(…, { recursive: true, filter })`, skipping what `shouldCopy` rejects.

- [ ] **Step 1: Write the failing tests**

```js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldCopy } from '../build/copyPublic.js';

test('worlds and everything in it stay out', () => {
  assert.equal(shouldCopy('worlds'), false);
  assert.equal(shouldCopy('worlds/earth_x40_y30.height.u16z'), false);
});
test('the rest of public is copied', () => {
  for (const p of ['app-config.json', 'characters/x.glb', 'vehicles/y.glb', 'planet/z.png', 'worldsmith.txt'])
    assert.equal(shouldCopy(p), true, p);
});
```

- [ ] **Step 2: Run and see them fail**

Run: `cd viewer && node --test tests/copyPublic.test.mjs`
Expected: FAIL, with the module not found.

- [ ] **Step 3: Implement**

In `viewer/build/copyPublic.js`, compare against path segments (`worlds` exactly, or starting
with `worlds/`), so `worldsmith.txt` is kept. In `vite.config.js`, set
`build.copyPublicDir: false` and add `plugins: [copyPublicPlugin()]`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd viewer && node --test "tests/*.test.mjs"`
Expected: all pass.

- [ ] **Step 5: Check a real build**

Run: `cd viewer && npm run build && ls dist && du -sh dist && test ! -e dist/worlds && cat dist/app-config.json`
Expected:
- `dist` holds `index.html`, `planet.html`, `assets/`, `app-config.json`, `characters/`,
  `vehicles/` and `planet/`;
- no `worlds/`, and well under 100 MB;
- `app-config.json` prints `{"mode":"full"}`.

Run it in the worktree with the Task 1 links in place, so the skip is actually exercised.

- [ ] **Step 6: Commit**

### Task 3: The OpenTofu module

**Files:**
- Create in `infra/cloudflare/`: `versions.tf`, `variables.tf`, `main.tf`, `outputs.tf`,
  `terraform.tfvars`, `terraform.tfvars.secret.example`, `README.md`, `.gitignore`, and
  `.terraform.lock.hcl` (generated by `tofu init`).
- Modify: `mise.toml` (add `opentofu = "1.13.9"`), `justfile`.

**Interfaces:**
- Produces outputs, read by Tasks 4 and 5 with `tofu -chdir=infra/cloudflare output -raw <name>`:
  - `zone_id`, `name_servers`, `site_url`, `tiles_url`;
  - `r2_endpoint`, which is `https://<account_id>.r2.cloudflarestorage.com`;
  - `bucket_name`, `pages_project`, `account_id` (sensitive);
  - `deploy_token` (sensitive, the token value, for Wrangler and the purge API);
  - `r2_access_key_id`, which is the token's `id`;
  - `r2_secret_access_key` (sensitive), which is `sha256(token value)`.
- Produces `just` recipes:
  - `infra-init`;
  - `infra-plan` and `infra-apply`, both passing `-var-file=terraform.tfvars.secret`;
  - `infra-output name`.

- [ ] **Step 1: Pin OpenTofu and set the ignores**

- Add `opentofu = "1.13.9"` to `mise.toml` `[tools]`.
- `infra/cloudflare/.gitignore` lists `.terraform/`, `*.tfstate`, `*.tfstate.*`,
  `terraform.tfvars.secret` and `crash.log`.
- Check: `mise exec -- tofu version` prints `OpenTofu v1.13.9`.

- [ ] **Step 2: Write the variables and the two tfvars files**

**`variables.tf`:**
- `cloudflare_api_token` (sensitive) and `cloudflare_account_id` (sensitive), with no defaults;
- `domain`, `site_host`, `tiles_host`, `bucket_name`, `pages_project`, `production_branch`;
- `cors_dev_origins` (list), with defaults `["http://localhost:5173", "http://127.0.0.1:5173"]`.

**`terraform.tfvars`** (committed) sets the six names from Global Constraints.

**`terraform.tfvars.secret.example`** (committed) holds the two secret variables, with
placeholder values and a comment on where to find each.

- [ ] **Step 3: Write `versions.tf` and `main.tf`**

The provider is `cloudflare/cloudflare` `~> 5.30`, with `required_version = ">= 1.13.0"` and
`api_token = var.cloudflare_api_token`. The resources, by their v5 argument names (checked
against the provider's schema):

- **`cloudflare_zone.site`:**
  - `account = { id = var.cloudflare_account_id }`, `name = var.domain`, `type = "full"`.
- **`cloudflare_r2_bucket.worlds`:** `account_id`, `name = var.bucket_name`.
- **`cloudflare_r2_custom_domain.tiles`:**
  - `account_id`, `bucket_name`, `domain = var.tiles_host`, `zone_id`, `enabled = true`,
    `min_tls = "1.2"`.
- **`cloudflare_r2_bucket_cors.worlds`:**
  - `account_id`, `bucket_name`;
  - one rule: `allowed = { methods = ["GET", "HEAD"], origins = concat(["https://${var.site_host}"], var.cors_dev_origins), headers = ["*"] }`,
    `max_age_seconds = 86400`.
- **`cloudflare_ruleset.tiles_cache`:**
  - `zone_id`, `kind = "zone"`, `phase = "http_request_cache_settings"`;
  - one rule, `expression = "(http.host eq \"${var.tiles_host}\")"`, `action = "set_cache_settings"`;
  - `action_parameters = { cache = true, edge_ttl = { mode = "respect_origin" }, browser_ttl = { mode = "respect_origin" } }`.
- **`cloudflare_pages_project.site`:**
  - `account_id`, `name = var.pages_project`, `production_branch`;
  - no `source`, so it's a direct-upload project.
- **`cloudflare_pages_domain.site`:** `account_id`, `project_name`, `name = var.site_host`.
- **`cloudflare_dns_record.site`:**
  - `zone_id`, `name = var.site_host`, `type = "CNAME"`,
    `content = "${var.pages_project}.pages.dev"`, `proxied = true`, `ttl = 1`.
- **Permission groups:**
  - Read with `data "cloudflare_account_api_token_permission_groups_list"`, then pick by name:
    `Workers R2 Storage Write`, `Pages Write` and `Cache Purge`.
  - If those names differ in this provider version, print the list
    (`tofu console`) and use the exact names. Never hard-code IDs.
- **`cloudflare_account_token.deploy`:**
  - `account_id`, `name = "terragrok-deploy"`;
  - one policy for R2 and Pages on the account resource (`"com.cloudflare.api.account.${account_id}" = "*"`);
  - one policy for Cache Purge on the zone (`"com.cloudflare.api.account.zone.${zone_id}" = "*"`).
  - Use the resource-key format shown in the provider docs for `cloudflare_account_token`.

- [ ] **Step 4: Write `outputs.tf`**

The outputs are the ones in Interfaces. `r2_secret_access_key = sha256(cloudflare_account_token.deploy.value)`,
and `name_servers = cloudflare_zone.site.name_servers`.

- [ ] **Step 5: Validate**

Run: `cd infra/cloudflare && mise exec -- tofu init && mise exec -- tofu fmt -check && mise exec -- tofu validate`
Expected: `Success! The configuration is valid.`, with `.terraform.lock.hcl` created.

`tofu plan` is not run: it needs a real token.

- [ ] **Step 6: Write `README.md` and the `just` recipes**

**The README's steps, in order:**
1. Turn on R2 in the Cloudflare dashboard. It needs a payment card; the cost is about
   $0.05 a month for 13 GB.
2. Create the setup token, with these permissions:
   - account level: Account Settings Read, Zone Edit, Workers R2 Storage Edit, Cloudflare Pages
     Edit, Account API Tokens Edit;
   - zone level, all zones: Zone Edit, DNS Edit, Cache Rules Edit (Zone Rulesets Edit),
     SSL and Certificates Edit.
3. Copy the secrets example and fill it in.
4. Run `just infra-init` and `just infra-apply`, from the main checkout.
5. At GoDaddy, set moviesgonebad.com's nameservers to `just infra-output name_servers`.
6. Wait for the zone to become active.
7. Run `just infra-apply` again if anything was created before the zone was active.
8. Run `just deploy-tiles`, then `just deploy-site`.
9. Open `https://terragrok.moviesgonebad.com`.

**A "Troubleshooting" section covers:**
- importing a zone that already exists (`tofu import cloudflare_zone.site <zone_id>`);
- custom domains staying pending until the zone is active.

**The `justfile` recipes** use `tofu -chdir=infra/cloudflare …`.

- [ ] **Step 7: Commit**

Commit everything except `.terraform/`. `git status` must show no `.tfstate` file and no
secret file.

### Task 4: Uploading the tiles

**Files:**
- Create: `infra/public_closeups.txt`, `scripts/deploy_tiles.py`, `tests/test_deploy_tiles.py`
- Modify: `justfile` (add a `deploy-tiles` recipe)

**Interfaces:**
- Consumes: Task 3's outputs `r2_endpoint`, `bucket_name`, `r2_access_key_id`,
  `r2_secret_access_key`, `zone_id` and `deploy_token`.
- Produces, in `scripts/deploy_tiles.py`:
  - `read_closeup_ids(path: Path) -> list[str]`: one id per line; blanks and `#` lines are skipped.
  - `public_closeups(entries: list[dict], ids: list[str]) -> list[dict]`:
    - the entries whose `id` is in `ids`, in `entries`' order;
    - raises `SystemExit` naming any id that isn't in `entries`.
  - `select_files(names: list[str], ids: list[str]) -> list[str]`:
    - the names to upload: every `earth_x*` file, `earth_manifest.json`, `earth_overview.*`, and
      `earth_closeup_<id>.*` for each id;
    - never `earth_closeups.json`, which is written separately;
    - raises `SystemExit` for an id with no `earth_closeup_<id>.json`.
  - `main()`: fails with a clear message if `viewer/public/worlds/earth_manifest.json` is missing.
    Otherwise it:
    1. builds the list;
    2. stages a filtered `earth_closeups.json` in a temp folder;
    3. uploads;
    4. purges the zone cache.

- [ ] **Step 1: Write the close-up list**

`infra/public_closeups.txt` holds the seven ids from Global Constraints, one per line, as
`everest`, `fuji`, `grand_canyon`, `kilimanjaro`, `lake_como`, `matterhorn` and `mt_ranier`.
The script adds the `earth_closeup_` prefix.

- [ ] **Step 2: Write the failing tests**

```python
import pytest
from deploy_tiles import public_closeups, read_closeup_ids, select_files

def test_ids_skip_blanks_and_comments(tmp_path):
    p = tmp_path / "ids.txt"; p.write_text("# shipped\neverest\n\nfuji\n")
    assert read_closeup_ids(p) == ["everest", "fuji"]

def test_public_closeups_keeps_list_order():
    entries = [{"id": "earth_closeup_fuji"}, {"id": "earth_closeup_baikal_olkhon"}, {"id": "earth_closeup_everest"}]
    assert [e["id"] for e in public_closeups(entries, ["everest", "fuji"])] == ["earth_closeup_fuji", "earth_closeup_everest"]

def test_public_closeups_refuses_unknown_id():
    with pytest.raises(SystemExit, match="matterhorn"):
        public_closeups([{"id": "earth_closeup_fuji"}], ["matterhorn"])

def test_select_files():
    names = ["earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_manifest.json", "earth_overview.jpg",
             "earth_closeups.json", "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z",
             "earth_closeup_baikal_olkhon.json", "planet_s1_x.json", "tile_s1_x.json", "catalog.json"]
    assert sorted(select_files(names, ["fuji"])) == sorted([
        "earth_x40_y30.json", "earth_x40_y30.height.u16z", "earth_manifest.json", "earth_overview.jpg",
        "earth_closeup_fuji.json", "earth_closeup_fuji.height.u16z"])

def test_select_files_refuses_missing_closeup():
    with pytest.raises(SystemExit, match="everest"):
        select_files(["earth_manifest.json"], ["everest"])
```

Make the tests able to import the script: add `scripts` to `sys.path` in `tests/conftest.py`,
or check how the existing tests import from `experiments/` and do the same.

- [ ] **Step 3: Run and see them fail**

Run: `uv run --with pytest pytest tests/test_deploy_tiles.py -q`
Expected: FAIL, with an import error.

- [ ] **Step 4: Implement `scripts/deploy_tiles.py`**

**Credentials:** `main()` reads the Task 3 outputs through `subprocess.run(["tofu", "-chdir=infra/cloudflare", "output", "-raw", name])`.
It passes them to the AWS CLI as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, with
`AWS_DEFAULT_REGION=auto`, in the child environment only. They are never printed.

**Upload commands:** these run against `s3://<bucket>/`, with
`--endpoint-url <r2_endpoint> --only-show-errors`:
1. `aws s3 sync viewer/public/worlds s3://… --exclude "*"`, then one `--include` per selected
   name. Run it once for `*.json` names, with `--content-type application/json`, and once for
   the rest, with `--content-type application/octet-stream`, except `earth_overview.jpg`,
   which gets `image/jpeg`. Every run gets `--cache-control "public, max-age=3600"`.
2. `earth_manifest.json` is uploaded again with `aws s3 cp` and `--cache-control no-cache`.
3. The filtered `earth_closeups.json` is uploaded from the temp folder with `aws s3 cp`,
   `--cache-control no-cache --content-type application/json`.

If the include list gets too long for one command line (7 close-ups is fine, and `earth_x*` is
one pattern), group the includes by pattern, not by file.

**Purge:** `POST https://api.cloudflare.com/client/v4/zones/<zone_id>/purge_cache` with
`{"purge_everything": true}` and the deploy token as a Bearer token. Use `urllib.request`.
Fail on a non-success response.

**Upload errors:** if the AWS CLI fails with a checksum error against R2, set
`AWS_REQUEST_CHECKSUM_CALCULATION=when_required` and `AWS_RESPONSE_CHECKSUM_VALIDATION=when_required`
in the child environment.

**Recipe:** `just deploy-tiles` runs `uv run python scripts/deploy_tiles.py`.

- [ ] **Step 5: Run the tests and see them pass**

Run: `uv run --with pytest pytest tests/test_deploy_tiles.py -q`
Expected: 5 passed.

- [ ] **Step 6: Dry-run the real selection against the main checkout's tiles**

Add a `--dry-run` flag. It prints the counts that would be uploaded and the close-up ids, and
touches neither the network nor `tofu`.

Run: `uv run python scripts/deploy_tiles.py --dry-run --worlds /Users/noam/Workspace/terragrok/viewer/public/worlds`
Expected:
- 21,222 `earth_x` files, the manifest, the overview;
- 42 close-up files (7 × 6);
- the filtered list holds 7 entries, in the main list's order.

- [ ] **Step 7: Commit**

### Task 5: Publishing the site

**Files:**
- Create: `scripts/deploy_site.sh`
- Modify: `justfile` (add a `deploy-site` recipe)

**Interfaces:**
- Consumes: Task 1's `VITE_WORLDS_BASE`, Task 2's build, and Task 3's `tiles_url`,
  `pages_project`, `account_id` and `deploy_token`.

- [ ] **Step 1: Write `scripts/deploy_site.sh`**

The script runs with `set -euo pipefail`. It reads the outputs with `tofu -chdir=infra/cloudflare output -raw`, then:
1. `cd viewer && npm ci`;
2. `VITE_WORLDS_BASE="<tiles_url>" npm run build`;
3. writes `{"mode":"earth"}` to `dist/app-config.json`;
4. greps `dist/assets/*.js` for the tiles URL, and fails if it's absent;
5. runs `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… wrangler pages deploy dist --project-name <pages_project> --branch main --commit-dirty=true`.

A `--build-only` flag stops after step 4. It takes the tiles URL from `--tiles-url` instead of
`tofu`, so the script can be checked without an account.

`just deploy-site` runs the script.

- [ ] **Step 2: Check the build-only path**

Run: `scripts/deploy_site.sh --build-only --tiles-url https://terragrok-tiles.moviesgonebad.com && cat viewer/dist/app-config.json && git diff --exit-code viewer/public/app-config.json`
Expected:
- `{"mode":"earth"}`;
- no diff in the committed `{"mode":"full"}`;
- the script exits 0.

- [ ] **Step 3: Commit**

### Task 6: A cross-origin check before going live

**Files:** none committed. Use scratch files only.

This proves the hosted arrangement works, with the site and the tiles on different origins,
before any real account is touched.

- [ ] **Step 1: Serve the main checkout's tiles from a second origin, with CORS**

Run a static server on `127.0.0.1:8788` over `/Users/noam/Workspace/terragrok/viewer/public/worlds`
that sends `Access-Control-Allow-Origin: *` (for example `npx http-server -p 8788 --cors -c-1`).
Use a terminal tab, not a blocking command.

- [ ] **Step 2: Build and preview the site in earth mode against it**

Run `scripts/deploy_site.sh --build-only --tiles-url http://127.0.0.1:8788`, then
`cd viewer && npx vite preview --host 127.0.0.1 --port 4173` (in a terminal tab).

- [ ] **Step 3: Check it in the browser at `http://127.0.0.1:4173/`**

**Expected:**
- **Earth mode:** the page opens on Earth, with no generator and no Create close-up.
- **The overview:** the map and the globe texture show.
- **Tiles:** a click on Iceland streams tiles from `127.0.0.1:8788`, per the network panel.
- **Close-ups:** Everest opens.
- **Errors:** no CORS or WebGL texture errors in the console.

Take screenshots. Save them in the main checkout's `out/hosting/` folder, which git ignores.

- [ ] **Step 4: Stop both servers and clean up**

Rebuild `dist` normally, or delete it.

---

## After this plan (the user's part, in the README's order)

1. Turn on R2 (card).
2. Create the setup token.
3. Fill in `terraform.tfvars.secret`.
4. Merge to main, then run `just infra-init` and `just infra-apply` from the main checkout.
5. Set the nameservers at GoDaddy.
6. Wait for the zone to become active.
7. Run `just deploy-tiles` and `just deploy-site`.
8. Open the site.
