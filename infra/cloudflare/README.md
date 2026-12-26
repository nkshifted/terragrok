# Cloudflare hosting for the Earth explorer

OpenTofu module for the zone, the R2 tile bucket and its public domain, the Pages project, the
D1 database behind the suggestion box, a
ruleset that sets `Access-Control-Allow-Origin: *` on cached tiles, and the deploy token. The site lives at `https://terragrok.moviesgonebad.com` and the tiles at
`https://terragrok-tiles.moviesgonebad.com`.

Run everything from the main checkout, which holds the tile files and the state.

Requirements: OpenTofu (pinned by mise), the AWS CLI (the tile upload uses `aws s3`) and
Wrangler (the site deploy).

## Steps

1. **Turn on R2** in the Cloudflare dashboard. It needs a payment card; the cost is about
   $0.05 a month for 13 GB.
2. **Create the setup token** (Manage Account > Account API Tokens > Create token). It needs two
   policies, because a policy's scope decides which permissions it lists:
   - scope **Entire Account**: Account Settings Read, Workers R2 Storage Edit, Cloudflare Pages
     Edit, D1 Edit, and the API Tokens permission (Edit);
   - scope **All Domains** (the zone doesn't exist yet, so not a specific domain): Zone Edit,
     DNS Edit, Cache Settings Edit (it covers Cache Rules), Transform Rules Edit, SSL and Certificates
     Edit, and Cache with Purge.

   The dashboard may say Write where this list says Edit.

   A token can only grant permissions it holds. The deploy token gets R2 write, Pages write, D1
   write and Cache Purge, so the R2, Pages and D1 Edit permissions above, and Cache Purge, must be
   on this token or the apply fails at the deploy token.
3. **Copy the secrets example and fill it in:**
   ```sh
   cp infra/cloudflare/terraform.tfvars.secret.example infra/cloudflare/terraform.tfvars.secret
   ```
   It holds the setup token and the account id. It is git-ignored: the repository is public.
4. **Run `mise install`** so tofu 1.13.9 is on PATH, then **`just infra-init` and
   `just infra-apply`.** The first apply is expected to stop at `cloudflare_r2_custom_domain.tiles`
   ("zone … not found" or "zone id is not valid"): R2 attaches a domain only to an active zone.
   Everything else is created.
5. **At GoDaddy,** set moviesgonebad.com's nameservers to the output of
   `just infra-output name_servers`. It reads the saved state, so it works after the failed
   apply; the zone's Overview page in the dashboard shows the same two names.
6. **Wait for the zone to become active.** That takes from minutes to a few hours; the zone's
   Overview page shows its status, and its "Check nameservers now" button can speed it up.
7. **Run `just infra-apply` again.** It creates the tile domain.
8. **Run `just deploy-tiles`, then `just deploy-site`.** The globe's and the flat map's pictures are not
   among the tiles: make them and send them with `scripts/deploy_tiles.py --sea-ice out/sea_ice`
   (the main README, "Sea ice, and the overviews").
9. **Check the result.** Open `https://terragrok.moviesgonebad.com` in a private window. In
   DevTools, confirm the tiles load from `terragrok-tiles.moviesgonebad.com` and carry a
   `cf-cache-status` header. Then check CORS on a cached tile, first with no Origin and then
   with one; both must print `access-control-allow-origin: *`:
   ```sh
   url=https://terragrok-tiles.moviesgonebad.com/<a tile file>
   curl -sI "$url" | grep -i access-control-allow-origin
   curl -sI -H 'Origin: https://terragrok.moviesgonebad.com' "$url" | grep -i access-control-allow-origin
   ```
   If something stale is cached, `just deploy-tiles` uploads again and purges the cache.

## The suggestion box

The envelope button in the explorer posts to `/api/suggestions`, a Pages Function
(`viewer/functions/api/suggestions.js`) that `just deploy-site` uploads with the site. It keeps the
notes in the D1 database `terragrok-suggestions`, bound to the Pages project as `SUGGESTIONS`. The
limits are in `viewer/src/suggestionRules.js`; the design is
`docs/superpowers/specs/2026-12-13-suggestion-box-design.md`.

To turn it on, on a site that was set up before it existed:

1. **Add D1 Edit to the setup token** (dashboard: the token from step 2, policy "Entire Account").
2. **`just infra-plan`, then `just infra-apply`.** Expect one database to add, the Pages project
   to change in place (the binding), and the deploy token to change (D1 write).
3. **`just deploy-site`.** A binding only reaches deployments made after it was set.
4. **Check it:** send a note from the site, then `just suggestions`.

Read the notes with `just suggestions`: it writes `out/suggestions.txt` (and `.json`). The
Function creates its two tables on the first note. The box stops taking notes at 5,000; to empty
it after reading:

```sh
wrangler d1 execute terragrok-suggestions --remote --command "DELETE FROM suggestions; DELETE FROM counters"
```

with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set from `just infra-output deploy_token`
and `just infra-output account_id`.

Until step 3 the button is harmless: the form says the box is not available.

## Troubleshooting

- **The zone already exists** (apply fails with "already exists"): import it, then apply again.
  ```sh
  tofu -chdir=infra/cloudflare import -var-file=terraform.tfvars.secret cloudflare_zone.site <zone_id>
  ```
- **A custom domain stays pending** (the tile host or the Pages domain): it can't validate until
  the zone is active, which needs step 5. Wait for the zone, then run `just infra-apply` again.
- **A permission group is not found** in `cloudflare_account_token.deploy`: the names are
  `Workers R2 Storage Write`, `Pages Write`, `D1 Write` and `Cache Purge`. List the real ones with
  `tofu console` and the expression
  `data.cloudflare_account_api_token_permission_groups_list.all.result[*].name`.
