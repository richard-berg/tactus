# Shared assertions for the plan matrix. Read the planned resources, never
# the input maps used to build their env blocks. Keep values out of outputs.
locals {
  api       = one(google_cloud_run_v2_service.api.template)
  worker    = one(google_cloud_run_v2_worker_pool.worker.template)
  migrate   = one(one(google_cloud_run_v2_job.migrate.template).template)
  bootstrap = one(one(google_cloud_run_v2_job.db_bootstrap.template).template)
  programs = {
    api       = one(local.api.containers)
    worker    = one(local.worker.containers)
    migrate   = one(local.migrate.containers)
    bootstrap = one(local.bootstrap.containers)
  }
  planned_env = {
    for name, program in local.programs : name => sort([
      for item in program.env : length(item.value_source) == 0 ?
      "${item.name}=${item.value}" :
      "${item.name}@${one(one(item.value_source).secret_key_ref).secret}:${one(one(item.value_source).secret_key_ref).version}"
    ])
  }

  expected_project = var.env == "staging" ? "tactus-staging-518404" : "tactus-518404"
  expected_domain  = var.env == "staging" ? "staging.jointactus.com" : "jointactus.com"
  base_env         = ["NODE_ENV=production", "TACTUS_ENV=${var.env}"]
  app_env = concat(local.base_env, [
    "DATABASE_URL@db-app-url:latest",
    "GOOGLE_CLOUD_PROJECT=${local.expected_project}",
    "SENTRY_TRACES_SAMPLE_RATE=0",
    "TACTUS_APP_ORIGIN=https://${local.expected_domain}",
    "TACTUS_MONDAY_IMPORT_ORGS=${var.monday_import_orgs}",
    ], var.mail_enabled ? [
    "TACTUS_MAIL_PROVIDER=ses",
    "TACTUS_MAIL_FROM_DOMAINS=mail.${local.expected_domain}",
    "TACTUS_SES_REGION=${var.ses_region}",
    "TACTUS_SES_NAME_PREFIX=tactus-${var.env}",
    "TACTUS_SES_ACCESS_KEY_ID@ses-access-key-id:latest",
    "TACTUS_SES_SECRET_ACCESS_KEY@ses-secret-access-key:latest",
    ] : [], var.sentry_enabled ? ["SENTRY_DSN@sentry-dsn:latest"] : [], var.r2_enabled && var.r2_account_id != null ? [
    "TACTUS_S3_ENDPOINT=https://${var.r2_account_id}.r2.cloudflarestorage.com",
    "TACTUS_S3_REGION=auto",
    "TACTUS_S3_BUCKET_MEDIA=tactus-${var.env}-media",
    "TACTUS_SECRET_STORE=gcp",
    "TACTUS_SECRET_REGION=us-east1",
  ] : [])

  exact_env = local.planned_env == {
    api = sort(concat(local.app_env, [
      "TACTUS_AUTH_MAIL_FROM=Tactus <login@mail.${local.expected_domain}>",
      "TACTUS_AUTH_SECRET@auth-secret:latest",
      ], var.r2_enabled ? [
      "TACTUS_S3_ACCESS_KEY_ID@r2-api-access-key-id:latest",
      "TACTUS_S3_SECRET_ACCESS_KEY@r2-api-secret-access-key:latest",
    ] : []))
    worker = sort(concat(local.app_env, [
      "DATABASE_URL_WORKER@db-worker-url:latest",
      "TACTUS_BOOTSTRAP_EMAILS=",
      ], var.r2_enabled ? [
      "TACTUS_S3_BUCKET_IMPORTS=tactus-${var.env}-imports",
      "TACTUS_S3_ACCESS_KEY_ID@r2-worker-access-key-id:latest",
      "TACTUS_S3_SECRET_ACCESS_KEY@r2-worker-secret-access-key:latest",
    ] : []))
    migrate = sort(concat(local.base_env, ["DATABASE_URL@db-migrator-url:latest"]))
    bootstrap = sort(concat(local.base_env, [
      "DATABASE_URL@db-admin-url:latest",
      "TACTUS_APP_DATABASE_URL@db-app-url:latest",
      "TACTUS_MIGRATOR_DATABASE_URL@db-migrator-url:latest",
      "TACTUS_WORKER_DATABASE_URL@db-worker-url:latest",
    ]))
  }

  grants = concat([
    google_cloud_run_v2_service_iam_member.invoke_api,
    google_cloud_run_v2_service_iam_member.deploy,
    google_cloud_run_v2_worker_pool_iam_member.deploy,
  ], values(google_cloud_run_v2_job_iam_member.deploy))
}
