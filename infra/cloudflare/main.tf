resource "cloudflare_zone" "site" {
  account = { id = var.cloudflare_account_id }
  name    = var.domain
  type    = "full"
}

resource "cloudflare_r2_bucket" "worlds" {
  account_id = var.cloudflare_account_id
  name       = var.bucket_name
}

resource "cloudflare_r2_custom_domain" "tiles" {
  account_id  = var.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.worlds.name
  domain      = var.tiles_host
  zone_id     = cloudflare_zone.site.id
  enabled     = true
  min_tls     = "1.2"
}

resource "cloudflare_r2_bucket_cors" "worlds" {
  account_id  = var.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.worlds.name
  rules = [{
    allowed = {
      methods = ["GET", "HEAD"]
      origins = concat(["https://${var.site_host}"], var.cors_dev_origins)
      headers = ["*"]
    }
    max_age_seconds = 86400
  }]
}

# Cloudflare does not cache .json, .u16z or .u8z by default.
resource "cloudflare_ruleset" "tiles_cache" {
  zone_id = cloudflare_zone.site.id
  name    = "terragrok tiles cache"
  kind    = "zone"
  phase   = "http_request_cache_settings"
  rules = [{
    description = "Cache everything on the tile host, respecting origin Cache-Control"
    expression  = "(http.host eq \"${var.tiles_host}\")"
    action      = "set_cache_settings"
    action_parameters = {
      cache       = true
      edge_ttl    = { mode = "respect_origin" }
      browser_ttl = { mode = "respect_origin" }
    }
  }]
}

# R2 answers with Access-Control-Allow-Origin for the request's Origin, and the cache rule above
# doesn't vary on Origin, so a cached copy could carry no header or the wrong one. The tiles are
# public: a fixed `*` makes every cached copy valid for every origin.
resource "cloudflare_ruleset" "tiles_cors_header" {
  zone_id = cloudflare_zone.site.id
  name    = "terragrok tiles CORS header"
  kind    = "zone"
  phase   = "http_response_headers_transform"
  rules = [{
    description = "Fixed Access-Control-Allow-Origin on the tile host"
    expression  = "(http.host eq \"${var.tiles_host}\")"
    action      = "rewrite"
    action_parameters = {
      headers = {
        "Access-Control-Allow-Origin" = { operation = "set", value = "*" }
      }
    }
  }]
}

# Direct upload: no `source`, so no Git connection.
resource "cloudflare_pages_project" "site" {
  account_id        = var.cloudflare_account_id
  name              = var.pages_project
  production_branch = var.production_branch
}

resource "cloudflare_pages_domain" "site" {
  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.site.name
  name         = var.site_host
}

resource "cloudflare_dns_record" "site" {
  zone_id = cloudflare_zone.site.id
  name    = var.site_host
  type    = "CNAME"
  content = cloudflare_pages_project.site.subdomain
  proxied = true
  ttl     = 1
}

data "cloudflare_account_api_token_permission_groups_list" "all" {
  account_id = var.cloudflare_account_id
  max_items  = 1000
}

locals {
  account_scope = "com.cloudflare.api.account"
  zone_scope    = "com.cloudflare.api.account.zone"

  # Names have been reused across scopes, so match on name and scope. Each list must
  # hold exactly one id; the token's precondition fails otherwise.
  permission_group_ids = {
    for pair in [
      { name = "Workers R2 Storage Write", scope = local.account_scope },
      { name = "Pages Write", scope = local.account_scope },
      { name = "Cache Purge", scope = local.zone_scope },
      ] : pair.name => [
      for g in data.cloudflare_account_api_token_permission_groups_list.all.result : g.id
      if g.name == pair.name && contains(g.scopes, pair.scope)
    ]
  }
}

resource "cloudflare_account_token" "deploy" {
  account_id = var.cloudflare_account_id
  name       = "terragrok-deploy"

  lifecycle {
    precondition {
      condition     = alltrue([for ids in values(local.permission_group_ids) : length(ids) == 1])
      error_message = "Workers R2 Storage Write and Pages Write (account scope) and Cache Purge (zone scope) must each match exactly one permission group; got ${jsonencode(local.permission_group_ids)}. List them with tofu console."
    }
  }

  policies = [
    {
      effect = "allow"
      permission_groups = [
        { id = local.permission_group_ids["Workers R2 Storage Write"][0] },
        { id = local.permission_group_ids["Pages Write"][0] },
      ]
      resources = jsonencode({
        "com.cloudflare.api.account.${var.cloudflare_account_id}" = "*"
      })
    },
    {
      effect = "allow"
      permission_groups = [
        { id = local.permission_group_ids["Cache Purge"][0] },
      ]
      resources = jsonencode({
        "com.cloudflare.api.account.zone.${cloudflare_zone.site.id}" = "*"
      })
    },
  ]
}
