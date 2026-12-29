mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "111111111111" }
  }
}

variables {
  env        = "staging"
  project_id = "tactus-staging-518404"
  region     = "us-east1"
}

run "only_the_seven_environment_apis_are_enabled_and_preserved" {
  command = plan

  assert {
    condition = sort([for api in google_project_service.env : api.service]) == sort([
      "run.googleapis.com", "secretmanager.googleapis.com", "artifactregistry.googleapis.com",
      "logging.googleapis.com", "monitoring.googleapis.com", "cloudscheduler.googleapis.com", "workflows.googleapis.com",
    ]) && alltrue([for api in google_project_service.env : api.project == var.project_id && !api.disable_on_destroy])
    error_message = "Enable only the approved APIs without disabling them on teardown."
  }
}

run "docker_registry_retains_twenty_versions_and_only_expires_untagged_versions_after_thirty_days" {
  command = plan

  assert {
    condition = (
      google_artifact_registry_repository.app.project == var.project_id &&
      google_artifact_registry_repository.app.location == var.region &&
      google_artifact_registry_repository.app.repository_id == "tactus" &&
      google_artifact_registry_repository.app.format == "DOCKER" &&
      one(google_artifact_registry_repository.app.docker_config).immutable_tags &&
      !google_artifact_registry_repository.app.cleanup_policy_dry_run &&
      length(google_artifact_registry_repository.app.cleanup_policies) == 2 &&
      one([for p in google_artifact_registry_repository.app.cleanup_policies : (
        one(p.condition).tag_state == "UNTAGGED" && one(p.condition).older_than == "2592000s"
      ) if p.action == "DELETE"]) &&
      one([for p in google_artifact_registry_repository.app.cleanup_policies : one(p.most_recent_versions).keep_count == 20 if p.action == "KEEP"])
    )
    error_message = "Preserve immutable tags and both retention policies on the regional Docker repository."
  }
}

run "all_eight_containers_have_one_regional_replica_and_both_labels" {
  command = plan

  assert {
    condition = sort(keys(google_secret_manager_secret.app)) == sort([
      "db-app-url", "db-worker-url", "db-migrator-url", "db-admin-url", "auth-secret", "sentry-dsn", "ses-access-key-id", "ses-secret-access-key",
      ]) && alltrue([for id, secret in google_secret_manager_secret.app : (
        secret.project == var.project_id && secret.secret_id == id &&
        secret.labels == tomap({ tactus-env = var.env, tactus-purpose = id }) &&
        one(one(one(secret.replication).user_managed).replicas).location == var.region &&
        length(one(secret.replication).auto) == 0
    )])
    error_message = "Secret containers must be labeled and replicated only in the selected region."
  }
}

run "no_media_access_or_runtime_impersonation" {
  command = plan

  assert {
    condition = (
      sort(keys(output.service_accounts)) == sort(["api", "worker", "migrator", "db-admin", "media", "deployer"]) &&
      alltrue([for name, email in output.service_accounts : email == "tactus-${name}@${var.project_id}.iam.gserviceaccount.com"]) &&
      alltrue([for grant in output.iam : !strcontains(grant, "tactus-media@")]) &&
      alltrue([for grant in google_service_account_iam_member.deploy : grant.member == "serviceAccount:${output.service_accounts.deployer}" && length(grant.condition) == 0]) &&
      alltrue([for grant in google_secret_manager_secret_iam_member.reader : length(grant.condition) == 0]) &&
      length(google_service_account_iam_member.github.condition) == 0 &&
      length(google_artifact_registry_repository_iam_member.writer.condition) == 0
    )
    error_message = "Media has no access. Only the deployer may act as the four job and service identities."
  }
}

run "production_preserves_the_same_api_registry_secret_and_account_contracts" {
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
    condition = sort([for api in google_project_service.env : api.service]) == sort([
      "run.googleapis.com", "secretmanager.googleapis.com", "artifactregistry.googleapis.com",
      "logging.googleapis.com", "monitoring.googleapis.com", "cloudscheduler.googleapis.com", "workflows.googleapis.com",
    ]) && alltrue([for api in google_project_service.env : api.project == var.project_id && !api.disable_on_destroy])
    error_message = "Enable only the approved APIs without disabling them on teardown."
  }

  assert {
    condition = (
      google_artifact_registry_repository.app.project == var.project_id &&
      google_artifact_registry_repository.app.location == var.region &&
      google_artifact_registry_repository.app.repository_id == "tactus" &&
      google_artifact_registry_repository.app.format == "DOCKER" &&
      one(google_artifact_registry_repository.app.docker_config).immutable_tags &&
      !google_artifact_registry_repository.app.cleanup_policy_dry_run &&
      length(google_artifact_registry_repository.app.cleanup_policies) == 2 &&
      one([for p in google_artifact_registry_repository.app.cleanup_policies : (
        one(p.condition).tag_state == "UNTAGGED" && one(p.condition).older_than == "2592000s"
      ) if p.action == "DELETE"]) &&
      one([for p in google_artifact_registry_repository.app.cleanup_policies : one(p.most_recent_versions).keep_count == 20 if p.action == "KEEP"])
    )
    error_message = "Preserve immutable tags and both retention policies on the regional Docker repository."
  }

  assert {
    condition = sort(keys(google_secret_manager_secret.app)) == sort([
      "db-app-url", "db-worker-url", "db-migrator-url", "db-admin-url", "auth-secret", "sentry-dsn", "ses-access-key-id", "ses-secret-access-key",
      ]) && alltrue([for id, secret in google_secret_manager_secret.app : (
        secret.project == var.project_id && secret.secret_id == id &&
        secret.labels == tomap({ tactus-env = var.env, tactus-purpose = id }) &&
        one(one(one(secret.replication).user_managed).replicas).location == var.region &&
        length(one(secret.replication).auto) == 0
    )])
    error_message = "Secret containers must be labeled and replicated only in the selected region."
  }

  assert {
    condition = (
      sort(keys(output.service_accounts)) == sort(["api", "worker", "migrator", "db-admin", "media", "deployer"]) &&
      alltrue([for name, email in output.service_accounts : email == "tactus-${name}@${var.project_id}.iam.gserviceaccount.com"]) &&
      alltrue([for grant in output.iam : !strcontains(grant, "tactus-media@")]) &&
      alltrue([for grant in google_service_account_iam_member.deploy : grant.member == "serviceAccount:${output.service_accounts.deployer}" && length(grant.condition) == 0]) &&
      alltrue([for grant in google_secret_manager_secret_iam_member.reader : length(grant.condition) == 0]) &&
      length(google_service_account_iam_member.github.condition) == 0 &&
      length(google_artifact_registry_repository_iam_member.writer.condition) == 0
    )
    error_message = "Media has no access. Only the deployer may act as the four job and service identities."
  }
}
