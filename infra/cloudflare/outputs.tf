output "zone_id" {
  value = cloudflare_zone.site.id
}

output "name_servers" {
  description = "Set these at the registrar (GoDaddy)."
  value       = cloudflare_zone.site.name_servers
}

output "site_url" {
  value = "https://${var.site_host}"
}

output "tiles_url" {
  value = "https://${var.tiles_host}"
}

output "r2_endpoint" {
  value     = "https://${var.cloudflare_account_id}.r2.cloudflarestorage.com"
  sensitive = true # contains the account id
}

output "bucket_name" {
  value = cloudflare_r2_bucket.worlds.name
}

output "pages_project" {
  value = cloudflare_pages_project.site.name
}

output "suggestions_db" {
  value = cloudflare_d1_database.suggestions.name
}

output "account_id" {
  value     = var.cloudflare_account_id
  sensitive = true
}

output "deploy_token" {
  description = "For Wrangler and the cache purge API."
  value       = cloudflare_account_token.deploy.value
  sensitive   = true
}

output "r2_access_key_id" {
  value = cloudflare_account_token.deploy.id
}

output "r2_secret_access_key" {
  value     = sha256(cloudflare_account_token.deploy.value)
  sensitive = true
}
