mock_provider "cloudflare" {}
mock_provider "aws" {
  mock_resource "aws_sesv2_email_identity" {
    defaults = {
      arn                     = "arn:aws:ses:us-east-1:123456789012:identity/synthetic.test"
      dkim_signing_attributes = { tokens = ["alpha", "beta", "gamma"] }
    }
  }
  mock_resource "aws_sesv2_configuration_set" {
    defaults = { arn = "arn:aws:ses:us-east-1:123456789012:configuration-set/synthetic" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:tactus-staging-ses-events" }
  }
}

variables {
  env         = "staging"
  name_prefix = "tactus-staging"
  mail_domain = "mail.staging.jointactus.com"
  region      = "us-east-1"
  zone_id     = "01010101010101010101010101010101"
  orgs = [
    { id = "01920000-0000-7000-8000-000000007f01", slug = "synthetic-one" },
    { id = "01920000-0000-7000-8000-000000007f02", slug = "synthetic-two" },
  ]
  testbed_domains = ["synthetic.test"]
}

run "identities" {
  command = plan

  override_resource {
    target = aws_sesv2_email_identity.sender["synthetic-one.mail.staging.jointactus.com"]
    values = {
      arn                     = "arn:aws:ses:us-east-1:123456789012:identity/synthetic-one.mail.staging.jointactus.com"
      dkim_signing_attributes = { tokens = ["alpha", "beta", "gamma"] }
    }
  }
  override_resource {
    target = aws_sesv2_configuration_set.tx["01920000-0000-7000-8000-000000007f01"]
    values = { arn = "arn:aws:ses:us-east-1:123456789012:configuration-set/tactus-staging-org-01920000-0000-7000-8000-000000007f01-tx" }
  }

  override_resource {
    target = aws_sesv2_email_identity.sender["synthetic-two.mail.staging.jointactus.com"]
    values = {
      arn                     = "arn:aws:ses:us-east-1:123456789012:identity/synthetic-two.mail.staging.jointactus.com"
      dkim_signing_attributes = { tokens = ["alpha", "beta", "gamma"] }
    }
  }
  override_resource {
    target = aws_sesv2_configuration_set.tx["01920000-0000-7000-8000-000000007f02"]
    values = { arn = "arn:aws:ses:us-east-1:123456789012:configuration-set/tactus-staging-org-01920000-0000-7000-8000-000000007f02-tx" }
  }

  assert {
    condition = (
      toset(keys(aws_sesv2_email_identity.sender)) == toset(["mail.staging.jointactus.com", "synthetic-one.mail.staging.jointactus.com", "synthetic-two.mail.staging.jointactus.com", "synthetic.test"]) &&
      length(aws_sesv2_email_identity_mail_from_attributes.sender) == 4 &&
      alltrue([for d, identity in aws_sesv2_email_identity.sender : (
        identity.email_identity == d &&
        identity.configuration_set_name == null &&
        identity.dkim_signing_attributes[0].next_signing_key_length == "RSA_2048_BIT" &&
        aws_sesv2_email_identity_mail_from_attributes.sender[d].email_identity == d &&
        aws_sesv2_email_identity_mail_from_attributes.sender[d].mail_from_domain == "bounce.${d}" &&
        aws_sesv2_email_identity_mail_from_attributes.sender[d].behavior_on_mx_failure == "REJECT_MESSAGE"
      )])
    )
    error_message = "Expect Easy DKIM and fail-closed MAIL FROM on each domain."
  }

  assert {
    condition = {
      namePrefix = var.name_prefix
      platform   = { configurationSetName = aws_sesv2_configuration_set.tx["platform"].configuration_set_name }
      orgs = { for id, tenant in aws_sesv2_tenant.org : id => {
        tenantName           = tenant.tenant_name
        configurationSetName = aws_sesv2_configuration_set.tx[id].configuration_set_name
      } }
    } == jsondecode(file("${path.module}/tests/names.golden.json"))
    error_message = "Use the adapter's SES names."
  }

  assert {
    condition = (
      length(aws_sesv2_tenant_resource_association.identity) == 2 &&
      length(aws_sesv2_tenant_resource_association.tx) == 2 &&
      alltrue([for org in var.orgs : (
        aws_sesv2_tenant_resource_association.identity[org.id].tenant_name == aws_sesv2_tenant.org[org.id].tenant_name &&
        aws_sesv2_tenant_resource_association.identity[org.id].resource_arn == "arn:aws:ses:us-east-1:123456789012:identity/${org.slug}.${var.mail_domain}" &&
        aws_sesv2_tenant_resource_association.tx[org.id].tenant_name == aws_sesv2_tenant.org[org.id].tenant_name &&
        aws_sesv2_tenant_resource_association.tx[org.id].resource_arn == "arn:aws:ses:us-east-1:123456789012:configuration-set/${aws_sesv2_configuration_set.tx[org.id].configuration_set_name}"
      )])
    )
    error_message = "Bind each tenant only to its own domain and configuration set."
  }

  assert {
    condition = (
      length(cloudflare_dns_record.sender) == 21 &&
      alltrue([for r in cloudflare_dns_record.sender : r.zone_id == var.zone_id && !r.proxied && r.ttl == 3600]) &&
      toset(keys(output.testbed_records)) == toset(["synthetic.test"]) &&
      length(output.testbed_records["synthetic.test"]) == 7 &&
      alltrue([for d in keys(aws_sesv2_email_identity.sender) :
        toset(concat(
          [for key, r in cloudflare_dns_record.sender : "${r.type} ${r.name} ${r.content} ${coalesce(r.priority, -1)}" if startswith(key, "${d}/") && d != "synthetic.test"],
          [for r in output.testbed_records["synthetic.test"] : "${r.type} ${r.name} ${r.content} ${coalesce(r.priority, -1)}" if d == "synthetic.test"]
          )) == toset([
          "MX ${d} . 0",
          "TXT ${d} \"v=spf1 -all\" -1",
          "MX bounce.${d} feedback-smtp.us-east-1.amazonses.com 10",
          "TXT bounce.${d} \"v=spf1 include:amazonses.com -all\" -1",
          "CNAME alpha._domainkey.${d} alpha.dkim.amazonses.com -1",
          "CNAME beta._domainkey.${d} beta.dkim.amazonses.com -1",
          "CNAME gamma._domainkey.${d} gamma.dkim.amazonses.com -1"
        ])
      ])
    )
    error_message = "Manage seven unproxied records for each hosted domain and export the testbed records separately."
  }

  assert {
    condition = (
      length(aws_sesv2_configuration_set.tx) == 3 &&
      alltrue([for tx in aws_sesv2_configuration_set.tx : (
        one(tx.delivery_options).tls_policy == "REQUIRE" &&
        one(tx.reputation_options).reputation_metrics_enabled &&
        !one(tx.sending_options).sending_enabled &&
        toset(one(tx.suppression_options).suppressed_reasons) == toset(["BOUNCE", "COMPLAINT"])
      )])
    )
    error_message = "Require TLS, reputation metrics and suppression. Keep all sending disabled."
  }

  assert {
    condition = (
      aws_sns_topic.events.name == "tactus-staging-ses-events" &&
      length(aws_sesv2_configuration_set_event_destination.sns) == 3 &&
      length(aws_sesv2_configuration_set_event_destination.cloudwatch) == 3 &&
      alltrue([for id, dest in aws_sesv2_configuration_set_event_destination.sns : (
        dest.configuration_set_name == aws_sesv2_configuration_set.tx[id].configuration_set_name &&
        dest.event_destination_name == "sns" &&
        dest.event_destination[0].enabled &&
        dest.event_destination[0].matching_event_types == toset(["BOUNCE", "COMPLAINT", "REJECT", "DELIVERY_DELAY", "RENDERING_FAILURE"]) &&
        one(dest.event_destination[0].sns_destination).topic_arn == aws_sns_topic.events.arn
      )]) &&
      alltrue([for id, dest in aws_sesv2_configuration_set_event_destination.cloudwatch : (
        dest.configuration_set_name == aws_sesv2_configuration_set.tx[id].configuration_set_name &&
        dest.event_destination_name == "cloudwatch" &&
        dest.event_destination[0].enabled &&
        dest.event_destination[0].matching_event_types == toset(["BOUNCE", "COMPLAINT", "REJECT", "DELIVERY_DELAY", "RENDERING_FAILURE", "SEND", "DELIVERY"]) &&
        one(one(dest.event_destination[0].cloud_watch_destination).dimension_configuration) == {
          dimension_name          = "ses:configuration-set"
          dimension_value_source  = "MESSAGE_TAG"
          default_dimension_value = dest.configuration_set_name
        }
      )])
    )
    error_message = "Route failures to the environment topic and metrics by configuration set."
  }
}

run "remaining_org_keeps_its_resource_addresses" {
  command = plan
  variables {
    orgs = [{ id = "01920000-0000-7000-8000-000000007f02", slug = "synthetic-two" }]
  }

  assert {
    condition = (
      toset(keys(aws_sesv2_tenant.org)) == toset([var.orgs[0].id]) &&
      keys(aws_sesv2_tenant_resource_association.identity) == keys(aws_sesv2_tenant.org) &&
      keys(aws_sesv2_tenant_resource_association.tx) == keys(aws_sesv2_tenant.org) &&
      toset(keys(aws_sesv2_configuration_set.tx)) == toset([var.orgs[0].id, "platform"]) &&
      keys(aws_sesv2_configuration_set_event_destination.sns) == keys(aws_sesv2_configuration_set.tx) &&
      keys(aws_sesv2_configuration_set_event_destination.cloudwatch) == keys(aws_sesv2_configuration_set.tx) &&
      toset(keys(aws_sesv2_email_identity.sender)) == toset([var.mail_domain, "synthetic-two.${var.mail_domain}", "synthetic.test"]) &&
      keys(aws_sesv2_email_identity_mail_from_attributes.sender) == keys(aws_sesv2_email_identity.sender) &&
      length(cloudflare_dns_record.sender) == 14 &&
      alltrue([for key in keys(cloudflare_dns_record.sender) : !strcontains(key, "synthetic-one")])
    )
    error_message = "Removing the first org must leave the other org, platform and testbed resources."
  }
}

run "empty_production_inventory" {
  command = plan
  variables {
    env             = "production"
    name_prefix     = "tactus-production"
    mail_domain     = "mail.jointactus.com"
    orgs            = []
    testbed_domains = []
  }
  assert {
    condition = (
      length(aws_sesv2_tenant.org) == 0 &&
      toset(keys(aws_sesv2_configuration_set.tx)) == toset(["platform"]) &&
      aws_sesv2_configuration_set.tx["platform"].configuration_set_name == "tactus-production-platform-tx" &&
      aws_sns_topic.events.name == "tactus-production-ses-events" &&
      toset(keys(aws_sesv2_email_identity.sender)) == toset(["mail.jointactus.com"]) &&
      length(cloudflare_dns_record.sender) == 7 && length(output.testbed_records) == 0
    )
    error_message = "Only the production platform should remain."
  }
}

run "reject_the_apex_as_a_mail_domain" {
  command = plan
  variables {
    mail_domain = "jointactus.com"
  }
  expect_failures = [var.mail_domain]
}

run "reject_managed_testbed_domains" {
  command = plan
  variables {
    testbed_domains = ["other.jointactus.com"]
  }
  expect_failures = [var.testbed_domains]
}
