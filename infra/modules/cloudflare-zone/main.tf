terraform {
  required_version = "= 1.13.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
  }
}

# The cloudflare root imports the existing zone at this address.
resource "cloudflare_zone" "this" {
  account = { id = var.account_id }
  name    = "jointactus.com"
  type    = "full"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_zone_setting" "baseline" {
  for_each = {
    ssl                      = "strict"
    always_use_https         = "on"
    min_tls_version          = "1.2"
    tls_1_3                  = "on"
    automatic_https_rewrites = "on"
  }

  zone_id    = cloudflare_zone.this.id
  setting_id = each.key
  value      = each.value
}

resource "cloudflare_zone_dnssec" "this" {
  zone_id = cloudflare_zone.this.id
  status  = "active"
}

resource "cloudflare_dns_record" "caa" {
  for_each = toset(["pki.goog", "letsencrypt.org", "ssl.com"])

  zone_id = cloudflare_zone.this.id
  name    = cloudflare_zone.this.name
  type    = "CAA"
  ttl     = 1
  proxied = false
  data = {
    flags = 0
    tag   = "issue"
    value = each.key
  }
}

resource "cloudflare_dns_record" "null_mx" {
  zone_id  = cloudflare_zone.this.id
  name     = cloudflare_zone.this.name
  type     = "MX"
  priority = 0
  content  = "."
  ttl      = 1
  proxied  = false
}

# Cloudflare expects TXT data in quoted DNS presentation format.
resource "cloudflare_dns_record" "spf" {
  zone_id = cloudflare_zone.this.id
  name    = cloudflare_zone.this.name
  type    = "TXT"
  content = "\"v=spf1 -all\""
  ttl     = 1
  proxied = false
}

resource "cloudflare_dns_record" "dmarc" {
  zone_id = cloudflare_zone.this.id
  name    = "_dmarc.${cloudflare_zone.this.name}"
  type    = "TXT"
  content = "\"v=DMARC1; p=reject; adkim=s; aspf=s\""
  ttl     = 1
  proxied = false
}
