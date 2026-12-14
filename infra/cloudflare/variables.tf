variable "cloudflare_api_token" {
  description = "Setup API token, created by hand (see README.md)."
  type        = string
  sensitive   = true
}

variable "cloudflare_account_id" {
  description = "Cloudflare account id. Kept out of the committed files: the repository is public."
  type        = string
  sensitive   = true
}

variable "domain" {
  description = "The zone's apex domain."
  type        = string
}

variable "site_host" {
  description = "Hostname of the Pages site."
  type        = string
}

variable "tiles_host" {
  description = "Hostname of the R2 bucket's public custom domain."
  type        = string
}

variable "bucket_name" {
  description = "R2 bucket holding the tiles."
  type        = string
}

variable "pages_project" {
  description = "Pages project name."
  type        = string
}

variable "suggestions_db" {
  description = "D1 database holding the suggestion box's notes."
  type        = string
}

variable "production_branch" {
  description = "Pages production branch."
  type        = string
}

variable "cors_dev_origins" {
  description = "Local dev origins allowed to read the hosted tiles."
  type        = list(string)
  default     = ["http://localhost:5173", "http://127.0.0.1:5173"]
}
