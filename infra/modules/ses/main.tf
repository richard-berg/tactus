# No root calls this module. A separate review is required before activation.
locals {
  org_domains = { for org in var.orgs : lower(org.id) => "${org.slug}.${var.mail_domain}" }
  domains     = setunion(toset([var.mail_domain]), toset(values(local.org_domains)), var.testbed_domains)
}

resource "aws_sesv2_email_identity" "sender" {
  for_each       = local.domains
  region         = var.region
  email_identity = each.key
  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_sesv2_email_identity_mail_from_attributes" "sender" {
  for_each               = aws_sesv2_email_identity.sender
  region                 = var.region
  email_identity         = each.value.email_identity
  mail_from_domain       = "bounce.${each.key}"
  behavior_on_mx_failure = "REJECT_MESSAGE"
}

resource "aws_sesv2_tenant" "org" {
  for_each    = local.org_domains
  region      = var.region
  tenant_name = "${var.name_prefix}-org-${each.key}"
}

resource "aws_sesv2_configuration_set" "tx" {
  for_each = merge(
    { platform = "${var.name_prefix}-platform" },
    { for id, tenant in aws_sesv2_tenant.org : id => tenant.tenant_name }
  )
  region                 = var.region
  configuration_set_name = "${each.value}-tx"

  delivery_options {
    tls_policy = "REQUIRE"
  }
  reputation_options {
    reputation_metrics_enabled = true
  }
  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }
  sending_options {
    sending_enabled = false
  }
}

resource "aws_sesv2_tenant_resource_association" "identity" {
  for_each     = aws_sesv2_tenant.org
  region       = var.region
  tenant_name  = each.value.tenant_name
  resource_arn = aws_sesv2_email_identity.sender[local.org_domains[each.key]].arn
}

resource "aws_sesv2_tenant_resource_association" "tx" {
  for_each     = aws_sesv2_tenant.org
  region       = var.region
  tenant_name  = each.value.tenant_name
  resource_arn = aws_sesv2_configuration_set.tx[each.key].arn
}
