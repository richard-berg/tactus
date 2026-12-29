locals {
  # Use fixed slots for the three Easy DKIM selectors. SES only assigns
  # token values at creation, so they cannot be used as for_each keys.
  records = {
    for domain, identity in aws_sesv2_email_identity.sender : domain => merge({
      for i in range(3) : "dkim-${i}" => {
        name     = "${identity.dkim_signing_attributes[0].tokens[i]}._domainkey.${domain}"
        type     = "CNAME"
        content  = "${identity.dkim_signing_attributes[0].tokens[i]}.dkim.amazonses.com"
        priority = null
      }
      }, {
      mx     = { name = domain, type = "MX", priority = 0, content = "." }
      spf    = { name = domain, type = "TXT", priority = null, content = "\"v=spf1 -all\"" }
      bounce = { name = "bounce.${domain}", type = "MX", priority = 10, content = "feedback-smtp.${var.region}.amazonses.com" }
      sender = { name = "bounce.${domain}", type = "TXT", priority = null, content = "\"v=spf1 include:amazonses.com -all\"" }
    })
  }
}

resource "cloudflare_dns_record" "sender" {
  for_each = merge([
    for domain, records in local.records : {
      for key, record in records : "${domain}/${key}" => record
    } if !contains(var.testbed_domains, domain)
  ]...)

  zone_id  = var.zone_id
  name     = each.value.name
  type     = each.value.type
  content  = each.value.content
  priority = each.value.priority
  ttl      = 3600
  proxied  = false

  lifecycle {
    precondition {
      condition     = each.value.name == var.mail_domain || endswith(each.value.name, ".${var.mail_domain}")
      error_message = "SES records must stay within the environment's mail subdomain."
    }
  }
}

output "testbed_records" {
  description = "DNS records for review and publication by the external zone operator."
  value       = { for domain in var.testbed_domains : domain => local.records[domain] }
}
