mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "111111111111" }
  }
}

variables {
  placeholder_digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

run "staging_preview_iam_matches_the_five_reviewed_grants" {
  command = plan

  assert {
    condition = (
      data.google_project.staging.project_id == "tactus-staging-518404" &&
      data.google_project.staging.number == "111111111111" &&
      { for purpose, account in google_service_account.preview : purpose => "${account.account_id}@${account.project}" } == {
        runtime  = "tactus-preview-runtime@tactus-staging-518404"
        deployer = "tactus-preview-deployer@tactus-staging-518404"
      }
    )
    error_message = "Resolve both accounts and the GitHub pool in staging only."
  }

  assert {
    condition = (
      length(google_cloud_run_v2_service_iam_member.invoke_preview.condition) == 0 &&
      length(google_service_account_iam_member.github.condition) == 0 &&
      length(google_service_account_iam_member.deploy.condition) == 0 &&
      length(google_artifact_registry_repository_iam_member.writer.condition) == 0 &&
      one(google_project_iam_member.deploy.condition).title == "preview-service-and-jobs" &&
      one(google_project_iam_member.deploy.condition).expression == "resource.name == \"projects/tactus-staging-518404/locations/us-east1/services/tactus-preview\" || resource.name.startsWith(\"projects/tactus-staging-518404/locations/us-east1/jobs/tactus-preview-\")"
    )
    error_message = "Condition the developer role on the exact preview service and the hyphenated job prefix."
  }

  # The bootstrap source inventory also catches unlisted declarations. Inject
  # a runtime grant and a duplicate into this comparison as negative controls.
  assert {
    condition = alltrue([
      for extra in [
        [],
        ["serviceAccount:tactus-preview-runtime@tactus-staging-518404.iam.gserviceaccount.com roles/run.viewer projects/tactus-staging-518404"],
        ["allUsers roles/run.invoker projects/tactus-staging-518404/locations/us-east1/services/tactus-preview"],
        ] : (sort(concat(
          [for grant in [google_cloud_run_v2_service_iam_member.invoke_preview] : "${grant.member} ${grant.role} projects/${grant.project}/locations/${grant.location}/services/${grant.name}"],
          [for grant in [google_service_account_iam_member.github, google_service_account_iam_member.deploy] : "${grant.member} ${grant.role} ${grant.service_account_id}"],
          [for grant in [google_artifact_registry_repository_iam_member.writer] : "${grant.member} ${grant.role} projects/${grant.project}/locations/${grant.location}/repositories/${grant.repository}"],
          [for grant in [google_project_iam_member.deploy] : "${grant.member} ${grant.role} projects/${grant.project}"],
          extra,
          )) == sort([
          "allUsers roles/run.invoker projects/tactus-staging-518404/locations/us-east1/services/tactus-preview",
          "principalSet://iam.googleapis.com/projects/111111111111/locations/global/workloadIdentityPools/github-actions/attribute.environment/preview roles/iam.workloadIdentityUser projects/tactus-staging-518404/serviceAccounts/tactus-preview-deployer@tactus-staging-518404.iam.gserviceaccount.com",
          "serviceAccount:tactus-preview-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/artifactregistry.writer projects/tactus-staging-518404/locations/us-east1/repositories/tactus-preview",
          "serviceAccount:tactus-preview-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/iam.serviceAccountUser projects/tactus-staging-518404/serviceAccounts/tactus-preview-runtime@tactus-staging-518404.iam.gserviceaccount.com",
          "serviceAccount:tactus-preview-deployer@tactus-staging-518404.iam.gserviceaccount.com roles/run.developer projects/tactus-staging-518404",
      ])) == (length(extra) == 0)
    ])
    error_message = "Only the preview environment may impersonate the deployer. Give the runtime no roles."
  }
}

run "public_service_has_a_credential_free_placeholder_and_a_service_wide_limit" {
  command = plan

  assert {
    condition = (
      google_cloud_run_v2_service.preview.name == "tactus-preview" &&
      google_cloud_run_v2_service.preview.project == "tactus-staging-518404" &&
      google_cloud_run_v2_service.preview.location == "us-east1" &&
      google_cloud_run_v2_service.preview.ingress == "INGRESS_TRAFFIC_ALL" &&
      one(google_cloud_run_v2_service.preview.scaling).min_instance_count == 0 &&
      one(google_cloud_run_v2_service.preview.scaling).max_instance_count == 3 &&
      one(google_cloud_run_v2_service.preview.traffic).type == "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION" &&
      one(google_cloud_run_v2_service.preview.traffic).revision == "tactus-preview-placeholder" &&
      one(google_cloud_run_v2_service.preview.traffic).percent == 100 &&
      one(google_cloud_run_v2_service.preview.traffic).tag == null
    )
    error_message = "Keep untagged traffic on the named placeholder and cap the entire staging service at three instances."
  }

  assert {
    condition = alltrue([
      for template in [one(google_cloud_run_v2_service.preview.template)] : (
        template.revision == "tactus-preview-placeholder" &&
        template.service_account == "tactus-preview-runtime@tactus-staging-518404.iam.gserviceaccount.com" &&
        length(template.volumes) == 0 &&
        length(template.vpc_access) == 0 &&
        length(one(template.containers).volume_mounts) == 0 &&
        length(one(template.containers).env) == 0 &&
        one(template.containers).image == "us-east1-docker.pkg.dev/tactus-staging-518404/tactus-preview/placeholder@${var.placeholder_digest}" &&
        one(one(template.containers).resources).limits == tomap({ cpu = "1", memory = "512Mi" }) &&
        one(one(template.containers).resources).cpu_idle
      )
    ])
    error_message = "Use only the pinned preview image and runtime account, with no mounts, environment variables or VPC access."
  }
}

run "separate_immutable_docker_repository_requests_expiry_after_fourteen_days" {
  command = plan

  assert {
    condition = (
      google_artifact_registry_repository.preview.project == "tactus-staging-518404" &&
      google_artifact_registry_repository.preview.location == "us-east1" &&
      google_artifact_registry_repository.preview.repository_id == "tactus-preview" &&
      google_artifact_registry_repository.preview.format == "DOCKER" &&
      one(google_artifact_registry_repository.preview.docker_config).immutable_tags &&
      !google_artifact_registry_repository.preview.cleanup_policy_dry_run &&
      one(google_artifact_registry_repository.preview.cleanup_policies).action == "DELETE" &&
      one(one(google_artifact_registry_repository.preview.cleanup_policies).condition).tag_state == "ANY" &&
      one(one(google_artifact_registry_repository.preview.cleanup_policies).condition).older_than == "1209600s"
    )
    error_message = "Keep preview images separate from the app, with immutable tags and a 14-day cleanup policy."
  }
}

run "reject_a_non_numeric_pool_project" {
  command = plan

  override_data {
    target = data.google_project.staging
    values = { number = "*" }
  }

  expect_failures = [data.google_project.staging]
}

run "reject_a_mutable_placeholder" {
  command = plan

  variables {
    placeholder_digest = "latest"
  }

  expect_failures = [var.placeholder_digest]
}
