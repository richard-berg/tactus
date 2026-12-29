mock_provider "cloudflare" {}

# Synthetic account ID for mock plans only.
variables {
  account_id = "01010101010101010101010101010101"
}

# Plans omit lifecycle and root import declarations.
run "the_existing_zone_is_protected_and_imported_by_external_id" {
  command = plan

  # Preserve quoted strings while removing block comments and both line comment styles.
  # The inactive examples would match the same patterns if searched as raw text.
  assert {
    condition = (
      cloudflare_zone.this.name == "jointactus.com" &&
      cloudflare_zone.this.type == "full" &&
      cloudflare_zone.this.account.id == var.account_id &&
      alltrue([
        for sample in [
          { active = true, source = file("${path.module}/main.tf") },
          {
            active = false
            source = <<-HCL
              resource "cloudflare_zone" "this" {
                /*
                lifecycle {
                  prevent_destroy = true
                }
                */
              }
            HCL
          },
          ] : can(regex(
            "(?m)^\\s*lifecycle\\s*\\{\\s*prevent_destroy\\s*=\\s*true\\s*\\}",
            regex(
              "(?ms)^resource\\s+\"cloudflare_zone\"\\s+\"this\"\\s*\\{.*?^\\}",
              replace(sample.source, "/(?s)(\"(?:\\\\.|[^\"\\\\])*\")|/\\*.*?\\*/|//[^\\n]*|#[^\\n]*/", "$1")
            )
        )) == sample.active
      ])
    )
    error_message = "Manage the existing full jointactus.com zone with prevent_destroy enabled."
  }

  assert {
    condition = (
      cloudflare_zone.this.name == "jointactus.com" &&
      alltrue([
        for sample in [
          { active = true, source = file("${path.module}/../../roots/cloudflare/main.tf") },
          {
            active = false
            source = <<-HCL
              /*
              import {
                to = module.zone.cloudflare_zone.this
                id = local.inventory.cloudflare.zoneId
              }
              */
            HCL
          },
          ] : can(regex(
            "(?m)^import\\s*\\{\\s*to\\s*=\\s*module\\.zone\\.cloudflare_zone\\.this\\s+id\\s*=\\s*local\\.inventory\\.cloudflare\\.zoneId\\s*\\}",
            replace(sample.source, "/(?s)(\"(?:\\\\.|[^\"\\\\])*\")|/\\*.*?\\*/|//[^\\n]*|#[^\\n]*/", "$1")
        )) == sample.active
      ])
    )
    error_message = "The root must import this resource using the external zone ID."
  }
}

run "all_five_https_settings_match_the_baseline" {
  command = plan

  assert {
    condition = tomap({
      for setting in cloudflare_zone_setting.baseline : setting.setting_id => setting.value
      }) == tomap({
      ssl                      = "strict"
      always_use_https         = "on"
      min_tls_version          = "1.2"
      tls_1_3                  = "on"
      automatic_https_rewrites = "on"
    })
    error_message = "Keep strict origin TLS, HTTPS redirects and rewrites, TLS 1.2 minimum and TLS 1.3."
  }
}

run "dnssec_is_active" {
  command = plan

  assert {
    condition     = cloudflare_zone_dnssec.this.status == "active"
    error_message = "Enable DNSSEC for the zone."
  }
}

run "only_the_three_approved_cas_can_issue" {
  command = plan

  assert {
    condition = sort([
      for record in cloudflare_dns_record.caa :
      "${record.name} ${record.type} ${record.data.flags} ${record.data.tag} ${record.data.value}"
      ]) == sort([
      "jointactus.com CAA 0 issue pki.goog",
      "jointactus.com CAA 0 issue letsencrypt.org",
      "jointactus.com CAA 0 issue ssl.com",
    ])
    error_message = "The apex must have exactly the three approved CAA issue records."
  }
}

run "null_mx_rejects_inbound_apex_mail" {
  command = plan

  assert {
    condition = (
      cloudflare_dns_record.null_mx.name == "jointactus.com" &&
      cloudflare_dns_record.null_mx.type == "MX" &&
      cloudflare_dns_record.null_mx.priority == 0 &&
      cloudflare_dns_record.null_mx.content == "."
    )
    error_message = "Publish MX 0 . at the apex."
  }
}

run "spf_denies_all_apex_senders" {
  command = plan

  assert {
    condition = (
      cloudflare_dns_record.spf.name == "jointactus.com" &&
      cloudflare_dns_record.spf.type == "TXT" &&
      cloudflare_dns_record.spf.content == "\"v=spf1 -all\""
    )
    error_message = "The apex SPF record must authorize no senders."
  }
}

run "dmarc_rejects_mail_without_strict_alignment" {
  command = plan

  assert {
    condition = (
      cloudflare_dns_record.dmarc.name == "_dmarc.jointactus.com" &&
      cloudflare_dns_record.dmarc.type == "TXT" &&
      cloudflare_dns_record.dmarc.content == "\"v=DMARC1; p=reject; adkim=s; aspf=s\""
    )
    error_message = "Require reject policy and strict DKIM and SPF alignment at _dmarc."
  }
}

run "no_additional_dns_declarations_can_conflict_with_apex_policy" {
  command = plan

  assert {
    condition = alltrue([
      for extra in [
        "",
        "resource \"cloudflare_dns_record\" \"extra\" { type = \"MX\" }",
        "resource \"cloudflare_dns_record\" \"extra\" { type = \"CAA\" }",
        ] : (sort(flatten([
          for name in fileset("${path.module}/../..", "{roots,modules}/*/*.{tf,tofu,tf.json,tofu.json}") : [
            for match in regexall(
              "\\bresource\\s+\"?cloudflare_dns_record\"?\\s+\"?([a-zA-Z0-9_-]+)\"?",
              join("\n", [file("${path.module}/../../${name}"), name == "roots/cloudflare/main.tf" ? extra : ""])
            ) : "${name} ${match[0]}"
          ]
          ])) == sort([
          "modules/cloudflare-zone/main.tf caa",
          "modules/cloudflare-zone/main.tf null_mx",
          "modules/cloudflare-zone/main.tf spf",
          "modules/cloudflare-zone/main.tf dmarc",
          # The SES resource enforces its mail subdomain with a precondition.
          "modules/ses/dns.tf sender",
      ])) == (extra == "")
    ])
    error_message = "Review every new DNS declaration against the apex lockdown."
  }
}
