mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "111111111111" }
  }
}

variables {
  env        = "staging"
  project_id = "tactus-staging-518404"
  region     = "us-east1"
  reviewed_iam = [
    "serviceAccount:tactus-api@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-app-url",
    "serviceAccount:tactus-api@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/auth-secret",
    "serviceAccount:tactus-api@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/sentry-dsn",
    "serviceAccount:tactus-api@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/ses-access-key-id",
    "serviceAccount:tactus-api@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/ses-secret-access-key",
    "serviceAccount:tactus-worker@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-app-url",
    "serviceAccount:tactus-worker@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-worker-url",
    "serviceAccount:tactus-worker@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/sentry-dsn",
    "serviceAccount:tactus-worker@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/ses-access-key-id",
    "serviceAccount:tactus-worker@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/ses-secret-access-key",
    "serviceAccount:tactus-migrator@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-migrator-url",
    "serviceAccount:tactus-db-admin@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-admin-url",
    "serviceAccount:tactus-db-admin@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-migrator-url",
    "serviceAccount:tactus-db-admin@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-app-url",
    "serviceAccount:tactus-db-admin@{project}.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/{project}/secrets/db-worker-url",
    "serviceAccount:tactus-deployer@{project}.iam.gserviceaccount.com roles/artifactregistry.writer projects/{project}/locations/us-east1/repositories/tactus",
    "serviceAccount:tactus-deployer@{project}.iam.gserviceaccount.com roles/iam.serviceAccountUser projects/{project}/serviceAccounts/tactus-api@{project}.iam.gserviceaccount.com",
    "serviceAccount:tactus-deployer@{project}.iam.gserviceaccount.com roles/iam.serviceAccountUser projects/{project}/serviceAccounts/tactus-worker@{project}.iam.gserviceaccount.com",
    "serviceAccount:tactus-deployer@{project}.iam.gserviceaccount.com roles/iam.serviceAccountUser projects/{project}/serviceAccounts/tactus-migrator@{project}.iam.gserviceaccount.com",
    "serviceAccount:tactus-deployer@{project}.iam.gserviceaccount.com roles/iam.serviceAccountUser projects/{project}/serviceAccounts/tactus-db-admin@{project}.iam.gserviceaccount.com",
    "principalSet://iam.googleapis.com/projects/{number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/{env} roles/iam.workloadIdentityUser projects/{project}/serviceAccounts/tactus-deployer@{project}.iam.gserviceaccount.com",
  ]
}

run "staging_has_only_the_reviewed_grants" {
  command = plan

  assert {
    condition = (
      data.google_project.env.project_id == var.project_id &&
      data.google_project.env.number == "111111111111" &&
      length(output.iam) == 21 &&
      length(google_service_account_iam_member.deploy) == 4 &&
      length(google_secret_manager_secret_iam_member.reader) == 15
    )
    error_message = "Staging must have exactly the reviewed grants."
  }

  assert {
    condition = alltrue([
      for project in [jsondecode(file("${path.module}/../../environments.json"))[var.env]] : (
        project.projectId == var.project_id && project.region == var.region &&
        project.artifactRepository == output.artifact_repository &&
        output.service_accounts == {
          api      = project.apiServiceAccount
          worker   = project.workerServiceAccount
          migrator = project.migratorServiceAccount
          db-admin = project.dbAdminServiceAccount
          media    = project.mediaServiceAccount
          deployer = project.deployerServiceAccount
        }
      )
    ])
    error_message = "Staging outputs must match its own inventory."
  }
}

run "production_has_only_the_reviewed_grants" {
  command = plan

  override_data {
    target = data.google_project.env
    values = { number = "222222222222" }
  }

  variables {
    env        = "production"
    project_id = "tactus-518404"
  }

  assert {
    condition = (
      data.google_project.env.project_id == var.project_id &&
      data.google_project.env.number == "222222222222" &&
      length(output.iam) == 21 &&
      length(google_service_account_iam_member.deploy) == 4 &&
      length(google_secret_manager_secret_iam_member.reader) == 15
    )
    error_message = "Production must have exactly the reviewed grants."
  }

  assert {
    condition = alltrue([
      for project in [jsondecode(file("${path.module}/../../environments.json"))[var.env]] : (
        project.projectId == var.project_id && project.region == var.region &&
        project.artifactRepository == output.artifact_repository &&
        output.service_accounts == {
          api      = project.apiServiceAccount
          worker   = project.workerServiceAccount
          migrator = project.migratorServiceAccount
          db-admin = project.dbAdminServiceAccount
          media    = project.mediaServiceAccount
          deployer = project.deployerServiceAccount
        }
      )
    ])
    error_message = "Production outputs must match its own inventory."
  }
}

run "adding_project_wide_secret_access_for_the_api_fails_the_same_comparison" {
  command = plan

  variables {
    external_iam = ["serviceAccount:tactus-api@tactus-staging-518404.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/tactus-staging-518404"]
  }

  expect_failures = [output.iam]
}
