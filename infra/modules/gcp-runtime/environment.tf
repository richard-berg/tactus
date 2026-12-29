locals {
  project = jsondecode(file("${path.module}/../../environments.json"))[var.env]
  image   = var.image_digest == null ? null : "${local.project.artifactRepository}/app@${var.image_digest}"

  common = {
    NODE_ENV   = "production"
    TACTUS_ENV = var.env
  }

  application = merge(local.common, {
    GOOGLE_CLOUD_PROJECT      = local.project.projectId
    TACTUS_APP_ORIGIN         = var.env == "production" ? "https://jointactus.com" : "https://staging.jointactus.com"
    TACTUS_MONDAY_IMPORT_ORGS = var.monday_import_orgs
    SENTRY_TRACES_SAMPLE_RATE = "0"
    }, var.mail_enabled ? {
    TACTUS_MAIL_PROVIDER     = "ses"
    TACTUS_MAIL_FROM_DOMAINS = local.project.mailDomain
    TACTUS_SES_REGION        = var.ses_region
    TACTUS_SES_NAME_PREFIX   = "tactus-${var.env}"
  } : {})

  # Only Secret Manager IDs enter this map. Cloud Run resolves the versions.
  application_secrets = merge({
    DATABASE_URL = "db-app-url"
    }, var.mail_enabled ? {
    TACTUS_SES_ACCESS_KEY_ID     = "ses-access-key-id"
    TACTUS_SES_SECRET_ACCESS_KEY = "ses-secret-access-key"
    } : {}, var.sentry_enabled ? {
    SENTRY_DSN = "sentry-dsn"
  } : {})
}
