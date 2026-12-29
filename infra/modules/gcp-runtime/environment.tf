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
    } : {}, var.r2_enabled && var.r2_account_id != null ? {
    TACTUS_S3_ENDPOINT     = "https://${var.r2_account_id}.r2.cloudflarestorage.com"
    TACTUS_S3_REGION       = "auto"
    TACTUS_S3_BUCKET_MEDIA = "tactus-${var.env}-media"
    TACTUS_SECRET_STORE    = "gcp"
    TACTUS_SECRET_REGION   = local.project.region
  } : {})

  worker_env = merge(local.application, var.r2_enabled ? {
    TACTUS_S3_BUCKET_IMPORTS = "tactus-${var.env}-imports"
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

  r2_secrets = {
    for name in ["api", "worker"] : name => var.r2_enabled ? {
      TACTUS_S3_ACCESS_KEY_ID     = "r2-${name}-access-key-id"
      TACTUS_S3_SECRET_ACCESS_KEY = "r2-${name}-secret-access-key"
    } : {}
  }
}
