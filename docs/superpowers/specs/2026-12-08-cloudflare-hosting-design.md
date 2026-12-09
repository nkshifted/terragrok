# Hosting the Earth explorer on Cloudflare (terragrok-62a)

## Intent

Give friends a link they can open in a browser to explore Earth. That means the explorer in
`earth` mode, with Earth's baked tiles and the existing close-ups, and nothing that needs the
Python server. It should be cheap (pennies a month), fast wherever the friend is, and need no
server to look after. Whatever can be automated is in an OpenTofu module that keeps its state
locally; the remaining manual steps are written down.

## Decisions made with the user

- **Host:** Cloudflare. The built viewer goes on Cloudflare Pages and the tiles in Cloudflare R2.
  (S3 and CloudFront, the IONOS VPS and the hostignition server were considered: see Approaches.)
- **Domain:** `moviesgonebad.com`, registered at GoDaddy (expires 2027-06-26). Nothing is hosted
  on it: its nameservers, at webhostbox, don't answer. Its DNS moves wholly to Cloudflare, which
  R2 needs in order to serve tiles on a custom domain. `krendel.com` stays as it is, because its
  website and email run at hostignition.
- **Infrastructure as code:** an OpenTofu module using the official `cloudflare/cloudflare`
  provider (v5; checked at 5.30.0, and every resource below exists there). State is kept locally.
  Secret values live in `terraform.tfvars.secret`, which git ignores, with a committed
  `terraform.tfvars.secret.example` beside it.
- **Work happens on a branch in a worktree.**
- **The Cloudflare account is empty** (the user's words), so the zone is created, not imported.
  The README says to `tofu import` it if it already exists.

## Calls I made (from the builder check)

- **Where state lives.** The module is built and checked (`tofu validate`, `tofu plan` with
  dummy values where possible) in the worktree, but the first real `apply` runs from the main
  checkout after the merge. The state then lives at `infra/cloudflare/terraform.tfstate` in
  the main checkout, which git ignores. A disposable worktree never holds the state of real
  infrastructure.
- **Where the tiles come from.** The tiles exist only in the main checkout, so
  `deploy-tiles` reads `viewer/public/worlds` of the checkout it runs from: the main one.
  It refuses to run if `earth_manifest.json` is missing there.
- **The overview map.** `planet.html` writes `/worlds/earth_overview.jpg` straight into an
  `<img>`. Its `src` is set from `worldsUrl()` in JavaScript, so it comes from the tile host
  like everything else.
- **The mode at deploy time.** `deploy-site` writes `dist/app-config.json` as `earth`, while
  the committed file stays `full`. That's the one-file switch the app-modes work set up. Pages
  redirects `/planet.html` to `/planet` and keeps the query string, which the viewer accepts.
- **Tools.** Wrangler 4.33 and the AWS CLI are already on this Mac. The recipes call them
  through `mise exec` like the rest of the justfile. OpenTofu is pinned in `mise.toml`.
- **Re-bakes and the cache.** After uploading, `deploy-tiles` purges the zone's cache (purge
  everything), so the manifest and tiles never mismatch at the edge. The deploy token also
  gets the zone's Cache Purge permission. Browsers may still hold tiles for up to an hour
  (`max-age=3600`). That's acceptable for friends, and a reload after an hour shows the new bake.

## Approaches

1. **Cloudflare Pages and R2 (chosen).** Costs about $0.05 a month: 13 GB against R2's free
   10 GB. Downloads are free, it's cached at the edge near every friend, and there's no server.
   The cost is a payment card on the Cloudflare account to turn R2 on, and moving one domain's DNS.
2. **The IONOS VPS with nginx.** No new cost, but it's one machine in one place, it needs
   patching, and it needs about 15 GB of free disk.
3. **S3 and CloudFront.** Free at this size, but more setup than option 1 and no advantage
   over it.

Within option 1, the user's own domain rules out a Pages Function at the same address
reading R2. That would be capped at 100,000 requests a day on the free plan, and a tile is
6 requests. Instead, R2 serves the tiles from its own hostname, through an R2 custom domain:
no request cap, edge-cached, plus one CORS rule.

## Layout

| Address | Serves | Cloudflare piece |
|---|---|---|
| `https://terragrok.moviesgonebad.com` | The built viewer (`viewer/dist`, without `worlds/`) | Pages project `terragrok`, custom domain, proxied CNAME to `terragrok.pages.dev` |
| `https://terragrok-tiles.moviesgonebad.com` | Everything the explorer fetches from `/worlds/` | R2 bucket `terragrok-worlds`, R2 custom domain |

*My call:* the tile hostname is `terragrok-tiles`, one level below the domain, so Cloudflare's
free certificate (which covers `*.moviesgonebad.com`) covers it. `tiles.terragrok.…` would not
be covered. Both hostnames are variables.

## The OpenTofu module: `infra/cloudflare/`

**Files:**
- `versions.tf`: the provider and OpenTofu pins.
- `variables.tf`, `main.tf` and `outputs.tf`.
- `terraform.tfvars`: committed; domain, hostnames, bucket and project names.
- `terraform.tfvars.secret.example`: committed.
- `terraform.tfvars.secret`: ignored.
- `README.md`: the manual steps, in order.

Git ignores `.terraform/`, `*.tfstate*` and `terraform.tfvars.secret`. The lock file
`.terraform.lock.hcl` is committed.

**Secret variables** (in `terraform.tfvars.secret`):
- `cloudflare_api_token`: the bootstrap token the user creates by hand.
- `cloudflare_account_id`: kept out of the committed file because this repository is public.

**Resources:**
- `cloudflare_zone` for `moviesgonebad.com`, type `full`. Its output `name_servers` goes into
  GoDaddy by hand.
- `cloudflare_r2_bucket` `terragrok-worlds`.
- `cloudflare_r2_custom_domain` for `terragrok-tiles.moviesgonebad.com` on the zone, enabled.
- `cloudflare_r2_bucket_cors`: `GET` and `HEAD` from the site's origin and from
  `http://localhost:5173` and `http://127.0.0.1:5173`, so a local dev build can read the
  hosted tiles.
- `cloudflare_ruleset` (phase `http_request_cache_settings`) on the zone:
  - for the tile hostname, cache everything (eligible for cache) and respect the origin's
    `Cache-Control`;
  - without it, Cloudflare doesn't cache `.json`, `.u16z` or `.u8z` files.
- `cloudflare_ruleset` (phase `http_response_headers_transform`) on the zone: for the tile
  hostname, set `Access-Control-Allow-Origin: *`, so a cached copy is valid for every origin
  (R2 sets the header per request Origin and the cache doesn't vary on it).
- `cloudflare_pages_project` `terragrok`: direct upload (no Git connection), production branch
  `main`.
- `cloudflare_pages_domain` `terragrok.moviesgonebad.com`, plus a `cloudflare_dns_record` CNAME
  to the project's `subdomain` (normally `terragrok.pages.dev`), proxied.
- `cloudflare_account_token` `terragrok-deploy`:
  - R2 write on the bucket, Pages edit on the account, and Cache Purge on the zone;
  - its outputs (sensitive) are the R2 S3 access key (the token's ID), its secret (the SHA-256
    of the token's value) and the S3 endpoint `https://<account_id>.r2.cloudflarestorage.com`.
  - The deploy scripts read these with `tofu output -raw`, so no hand-made keys are needed.

**Outputs:**
- `name_servers`, `site_url`, `tiles_url` and `r2_endpoint`;
- the sensitive deploy credentials.

**Manual steps** (the README lists them in order):
1. In the Cloudflare dashboard, turn on R2 (this needs a payment card).
2. Create the bootstrap API token. The README lists its permissions:
   - account level: Account Settings Read, Zone Edit, Workers R2 Storage Edit, Cloudflare Pages
     Edit, Account API Tokens Edit;
   - zone level for all zones: Zone Edit, DNS Edit, Cache Rules Edit, SSL and Certificates
     Edit, Cache Purge (a token can only grant the deploy token permissions it holds itself).
3. Copy `terraform.tfvars.secret.example` to `terraform.tfvars.secret` and fill it in.
4. Run `just infra-init` and `just infra-apply`.
5. At GoDaddy, set moviesgonebad.com's nameservers to the `name_servers` output.
6. Wait for the zone to become active, from minutes to a few hours. Then run
   `just infra-apply` again if the custom domains were created before the zone was active.

## The viewer: one tile address

- `viewer/src/worldsUrl.js` exports `worldsUrl(name)`, which returns
  `${import.meta.env.VITE_WORLDS_BASE ?? '/worlds'}/${name}`.
- Every `/worlds/` fetch goes through it, in `main.js`, `earthPicker.js`, `planet.js` and
  `tileStream.js` (about 20 places).
- With the variable unset, the explorer behaves exactly as it does today.
- `npm run build` stops copying `public/worlds` into `dist`. Today it would copy 13 GB.
- The hosted build is made with `VITE_WORLDS_BASE=https://terragrok-tiles.moviesgonebad.com`.

## Deploying: two `just` recipes

**`just deploy-tiles`** uploads tiles to R2 with `aws s3 sync`, using R2's S3 endpoint and the
credentials from `tofu output`. The AWS CLI is already installed.
- **What it uploads:**
  - every `earth_x*` tile file;
  - `earth_manifest.json` and `earth_overview.*`;
  - the seven public close-ups (see below);
  - not the generated planets (`planet_*`, `tile_*`, the catalogs), which only `full` mode uses.
- **Re-bakes:** they keep the same file names, and `sync` re-uploads only changed files
  (compared by size and time).
- **Headers:**
  - Tile files (`*.u16z`, `*.u8z`, `*.json` per tile) get `Cache-Control: public, max-age=3600`.
    A re-bake then reaches friends within an hour.
  - The lists the explorer reads at start-up (`earth_manifest.json`, `earth_closeups.json`) get
    `Cache-Control: no-cache`.
  - Content types are set explicitly: `application/json` and `application/octet-stream`.

**`just deploy-site`** builds the viewer with `VITE_WORLDS_BASE` set, writes
`dist/app-config.json` as `{"mode":"earth"}` (the committed file stays `full`), and runs
`wrangler pages deploy viewer/dist --project-name terragrok` with the deploy token.

## Not in this design

- Credits (terragrok-ajl): a separate bead, needed before 62a closes.
- The test on a weaker device: done by hand once the site is up.
- Creating close-ups (terragrok-hep) and planets (terragrok-1lt) online.

## Close-ups on the public site (decided)

Seven close-ups ship: Everest, Fuji, Grand Canyon, Kilimanjaro, Como, Matterhorn and Mt Rainier
(`earth_closeup_everest`, `_fuji`, `_grand_canyon`, `_kilimanjaro`, `_lake_como`, `_matterhorn`,
`_mt_ranier`). The Mt Rainier id is spelled `mt_ranier`, as its files are named. Its files are
uncommitted and live only in the main checkout, which is where `deploy-tiles` reads from.
- A committed list, `infra/public_closeups.txt`, names their ids.
- `deploy-tiles` uploads only those close-ups' files.
- It also uploads an `earth_closeups.json` filtered from the main checkout's list, keeping its
  entries and order for those ids. It fails if any listed id is missing from that list or from
  the files.
- The local `earth_closeups.json` is never changed.

## Left to the builder

- Exact HCL attribute shapes for provider v5. Check each one with `tofu validate` and against the
  provider docs.
- The permission group IDs for the deploy token. They're looked up with the
  `cloudflare_account_api_token_permission_groups_list` data source, or its v5 equivalent, not
  hard-coded.
- How the build leaves `worlds/` out: a small Vite plugin, or `copyPublicDir: false` plus a copy
  step.
- Pinning OpenTofu at 1.13.9 in `mise.toml`. It's installed, but no version is set.
