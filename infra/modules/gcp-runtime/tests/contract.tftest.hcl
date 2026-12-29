mock_provider "google" {}

variables {
  env              = "staging"
  image_digest     = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  bootstrap_emails = ""
}

run "staging_defaults" {
  command = plan

  variables {
    env = "staging"
  }

  assert {
    condition     = !var.mail_enabled && !var.sentry_enabled && !var.r2_enabled && var.monday_import_orgs == "" && local.exact_env
    error_message = "Only the required settings and latest secret references may be present."
  }

  assert {
    condition = (
      google_cloud_run_v2_service.api.ingress == "INGRESS_TRAFFIC_ALL" &&
      one(google_cloud_run_v2_service.api.scaling).min_instance_count == 0 &&
      one(google_cloud_run_v2_service.api.scaling).max_instance_count == 2 &&
      one(google_cloud_run_v2_worker_pool.worker.scaling).scaling_mode == "MANUAL" &&
      one(google_cloud_run_v2_worker_pool.worker.scaling).manual_instance_count == 0 &&
      local.api.service_account == "tactus-api@tactus-staging-518404.iam.gserviceaccount.com" &&
      local.worker.service_account == "tactus-worker@tactus-staging-518404.iam.gserviceaccount.com" &&
      local.migrate.service_account == "tactus-migrator@tactus-staging-518404.iam.gserviceaccount.com" &&
      local.bootstrap.service_account == "tactus-db-admin@tactus-staging-518404.iam.gserviceaccount.com" &&
      alltrue([for resource in [
        google_cloud_run_v2_service.api,
        google_cloud_run_v2_worker_pool.worker,
        google_cloud_run_v2_job.migrate,
        google_cloud_run_v2_job.db_bootstrap,
      ] : resource.project == "tactus-staging-518404" && resource.location == "us-east1" && resource.deletion_protection == false]) &&
      alltrue([for program in local.programs : program.image == "us-east1-docker.pkg.dev/tactus-staging-518404/tactus/app@${var.image_digest}"])
    )
    error_message = "Use only the matching accounts, pinned image, regional resources, deletion controls and zero-idle configuration."
  }

  assert {
    condition = (
      alltrue([for grant in local.grants : grant.project == "tactus-staging-518404" && grant.location == "us-east1" && length(grant.condition) == 0]) &&
      sort([for grant in local.grants : "${grant.member} ${grant.role} ${grant.name}"]) == sort([
        "allUsers roles/run.invoker tactus-api",
        "serviceAccount:tactus-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/run.developer tactus-api",
        "serviceAccount:tactus-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/run.developer tactus-worker",
        "serviceAccount:tactus-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/run.developer tactus-migrate",
        "serviceAccount:tactus-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/run.developer tactus-db-bootstrap",
      ])
    )
    error_message = "Include exactly the proposed API invocation and four resource-specific developer grants."
  }
}

run "staging_mail" {
  command = plan

  variables {
    env                = "staging"
    mail_enabled       = true
    sentry_enabled     = false
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "staging_sentry" {
  command = plan

  variables {
    env            = "staging"
    mail_enabled   = false
    sentry_enabled = true
    # Recording the account in inventory must not enable storage.
    r2_enabled         = false
    r2_account_id      = "01010101010101010101010101010101"
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "staging_mail_sentry" {
  command = plan

  variables {
    env                = "staging"
    mail_enabled       = true
    sentry_enabled     = true
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "production_defaults" {
  command = plan

  variables {
    env = "production"
  }

  assert {
    condition     = !var.mail_enabled && !var.sentry_enabled && !var.r2_enabled && var.monday_import_orgs == "" && local.exact_env
    error_message = "Only the required settings and latest secret references may be present."
  }

  assert {
    condition = (
      google_cloud_run_v2_service.api.ingress == "INGRESS_TRAFFIC_ALL" &&
      one(google_cloud_run_v2_service.api.scaling).min_instance_count == 0 &&
      one(google_cloud_run_v2_service.api.scaling).max_instance_count == 4 &&
      one(google_cloud_run_v2_worker_pool.worker.scaling).scaling_mode == "MANUAL" &&
      one(google_cloud_run_v2_worker_pool.worker.scaling).manual_instance_count == 0 &&
      local.api.service_account == "tactus-api@tactus-518404.iam.gserviceaccount.com" &&
      local.worker.service_account == "tactus-worker@tactus-518404.iam.gserviceaccount.com" &&
      local.migrate.service_account == "tactus-migrator@tactus-518404.iam.gserviceaccount.com" &&
      local.bootstrap.service_account == "tactus-db-admin@tactus-518404.iam.gserviceaccount.com" &&
      alltrue([for resource in [
        google_cloud_run_v2_service.api,
        google_cloud_run_v2_worker_pool.worker,
        google_cloud_run_v2_job.migrate,
        google_cloud_run_v2_job.db_bootstrap,
      ] : resource.project == "tactus-518404" && resource.location == "us-east1" && resource.deletion_protection == true]) &&
      alltrue([for program in local.programs : program.image == "us-east1-docker.pkg.dev/tactus-518404/tactus/app@${var.image_digest}"])
    )
    error_message = "Use only the matching accounts, pinned image, regional resources, deletion controls and zero-idle configuration."
  }

  assert {
    condition = (
      alltrue([for grant in local.grants : grant.project == "tactus-518404" && grant.location == "us-east1" && length(grant.condition) == 0]) &&
      sort([for grant in local.grants : "${grant.member} ${grant.role} ${grant.name}"]) == sort([
        "allUsers roles/run.invoker tactus-api",
        "serviceAccount:tactus-deployer@tactus-518404.iam.gserviceaccount.com roles/run.developer tactus-api",
        "serviceAccount:tactus-deployer@tactus-518404.iam.gserviceaccount.com roles/run.developer tactus-worker",
        "serviceAccount:tactus-deployer@tactus-518404.iam.gserviceaccount.com roles/run.developer tactus-migrate",
        "serviceAccount:tactus-deployer@tactus-518404.iam.gserviceaccount.com roles/run.developer tactus-db-bootstrap",
      ])
    )
    error_message = "Include exactly the proposed API invocation and four resource-specific developer grants."
  }
}

run "production_mail" {
  command = plan

  variables {
    env                = "production"
    mail_enabled       = true
    sentry_enabled     = false
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "production_sentry" {
  command = plan

  variables {
    env            = "production"
    mail_enabled   = false
    sentry_enabled = true
    # Recording the account in inventory must not enable storage.
    r2_enabled         = false
    r2_account_id      = "01010101010101010101010101010101"
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "production_mail_sentry" {
  command = plan

  variables {
    env                = "production"
    mail_enabled       = true
    sentry_enabled     = true
    ses_region         = "eu-central-1"
    monday_import_orgs = "01920000-0000-7000-8000-000000007f02"
  }

  assert {
    condition     = local.exact_env
    error_message = "Check every program's literal values, secret IDs and versions for these gates."
  }
}

run "staging_r2" {
  command = plan

  variables {
    env           = "staging"
    r2_enabled    = true
    r2_account_id = "01010101010101010101010101010101"
  }

  assert {
    condition     = local.exact_env
    error_message = "Each service gets its own key pair. Only the worker gets the imports bucket. Neither job gets storage settings."
  }
}

run "production_r2" {
  command = plan

  variables {
    env           = "production"
    r2_enabled    = true
    r2_account_id = "01010101010101010101010101010101"
  }

  assert {
    condition     = local.exact_env
    error_message = "Each service gets its own key pair. Only the worker gets the imports bucket. Neither job gets storage settings."
  }
}

run "production_r2_mail_sentry" {
  command = plan

  variables {
    env            = "production"
    r2_enabled     = true
    r2_account_id  = "01010101010101010101010101010101"
    mail_enabled   = true
    ses_region     = "us-east-1"
    sentry_enabled = true
  }

  assert {
    condition     = local.exact_env
    error_message = "Storage, mail and Sentry must compose without replacing each other's settings."
  }
}

run "no_r2_without_an_account" {
  command = plan
  variables {
    r2_enabled = true
  }
  expect_failures = [var.r2_account_id]
}

run "reject_endpoint_in_place_of_account" {
  command = plan
  variables {
    r2_enabled    = true
    r2_account_id = "example.invalid/"
  }
  expect_failures = [var.r2_account_id]
}

run "programs_and_probes" {
  command = plan

  assert {
    condition = (
      local.programs.api.args == tolist(["--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"]) &&
      local.programs.worker.args == tolist(["apps/api/dist/worker.js"]) &&
      local.programs.migrate.args == tolist(["apps/api/dist/bin/migrate.js"]) &&
      local.programs.bootstrap.args == tolist(["apps/api/dist/bin/db-bootstrap.js"]) &&
      one(google_cloud_run_v2_job.migrate.template).task_count == 1 &&
      one(google_cloud_run_v2_job.db_bootstrap.template).task_count == 1 &&
      local.migrate.max_retries == 0 && local.migrate.timeout == "600s" &&
      local.bootstrap.max_retries == 0 && local.bootstrap.timeout == "300s"
    )
    error_message = "Use the image's Node entrypoints and bounded, single-task jobs."
  }

  assert {
    condition = (
      local.api.timeout == "60s" && local.api.max_instance_request_concurrency == 80 &&
      local.api.execution_environment == "EXECUTION_ENVIRONMENT_GEN2" &&
      one(local.programs.api.ports).container_port == 8080 &&
      one(local.programs.api.resources).cpu_idle &&
      one(local.programs.api.resources).startup_cpu_boost &&
      one(local.programs.api.resources).limits == tomap({ cpu = "1", memory = "512Mi" }) &&
      one(local.programs.worker.resources).limits == tomap({ cpu = "1", memory = "512Mi" }) &&
      alltrue([for probe in [one(local.programs.api.startup_probe), one(local.programs.api.liveness_probe)] :
        one(probe.http_get).path == "/api/v1/health" && one(probe.http_get).port == 8080
      ])
    )
    error_message = "Check the API request limits, runtime, health probes and both compute envelopes."
  }
}

run "override_api_entrypoint" {
  command = plan

  variables {
    api_args = ["apps/api/dist/main.js"]
  }
  assert {
    condition     = local.programs.api.args == tolist(["apps/api/dist/main.js"])
    error_message = "Use the selected API entrypoint."
  }
}

run "no_standing_worker_capacity" {
  command = plan
  variables {
    worker_instances = 1
  }
  expect_failures = [var.worker_instances]
}

run "never_accept_personal_data_in_state" {
  command = plan
  variables {
    bootstrap_emails = "canary@example.invalid"
  }
  expect_failures = [var.bootstrap_emails]
}

run "reject_unpinned_image" {
  command = plan
  variables {
    image_digest = "latest"
  }
  expect_failures = [var.image_digest]
}

run "no_ses_without_configured_region" {
  command = plan
  variables {
    mail_enabled = true
  }
  expect_failures = [var.ses_region]
}
