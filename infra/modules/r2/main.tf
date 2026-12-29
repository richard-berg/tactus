terraform {
  required_version = "= 1.13.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
  }
}

# Offline proposal only. No root calls this module.
locals {
  names   = toset(["tactus-${var.env}-imports", "tactus-${var.env}-media"])
  buckets = merge(cloudflare_r2_bucket.staging, cloudflare_r2_bucket.production)
}

# Keep the production lifecycle guard literal and independent of staging.
# Cloudflare's location hint for eastern North America is lowercase in v5.
resource "cloudflare_r2_bucket" "production" {
  for_each   = var.env == "production" ? local.names : toset([])
  account_id = var.account_id
  name       = each.key
  location   = "enam"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_r2_bucket" "staging" {
  for_each   = var.env == "staging" ? local.names : toset([])
  account_id = var.account_id
  name       = each.key
  location   = "enam"
}

resource "cloudflare_r2_managed_domain" "private" {
  for_each    = local.buckets
  account_id  = each.value.account_id
  bucket_name = each.value.name
  enabled     = false
}

resource "cloudflare_r2_bucket_lifecycle" "multipart" {
  for_each    = local.buckets
  account_id  = each.value.account_id
  bucket_name = each.value.name

  rules = [{
    id         = "abort-incomplete-multipart-uploads"
    enabled    = true
    conditions = { prefix = "" }
    abort_multipart_uploads_transition = {
      condition = { type = "Age", max_age = 7 * 24 * 60 * 60 }
    }
  }]
}
