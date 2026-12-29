mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "111111111111" }
  }
}

variables {
  env                  = "staging"
  notification_channel = "projects/tactus-staging-518404/notificationChannels/501"
}

# Exercise the patterns on synthetic fields. The contract suite checks their
# grouping in the actual filters. Cloud Logging evaluation needs live evidence.
run "keys_and_pool_changes_cannot_take_the_account_exception" {
  command = plan

  assert {
    condition = alltrue([
      for method in [
        "google.iam.admin.v1.CreateServiceAccountKey",
        "google.iam.admin.v1.UploadServiceAccountKey",
        "google.iam.v1.WorkloadIdentityPools.UpdateWorkloadIdentityPool",
        "google.iam.v1.WorkloadIdentityPools.DeleteWorkloadIdentityPoolProvider",
        ] : (
        (can(regex(local.key_method, method)) || can(regex(local.pool_method, method))) &&
        !can(regex(local.account_method, method))
      )
    ])
    error_message = "Key and workload identity pool activity must match independently of the caller."
  }

  assert {
    condition = (
      can(regex(local.pool_target, "projects/111111111111/locations/global/workloadIdentityPools/github-actions")) &&
      !can(regex(local.pool_target, "projects/111111111111/locations/global/workloadIdentityPoolsOther/github-actions")) &&
      can(regex(local.account_method, "google.iam.admin.v1.EnableServiceAccount")) &&
      can(regex(local.iam_method, "SetIamPolicy")) &&
      can(regex(local.iam_method, "google.iam.v1.IAMPolicy.SetIamPolicy")) &&
      can(regex(local.iam_method, "google.iam.admin.v1.DeleteRole")) &&
      !can(regex(local.iam_method, "google.iam.v1.IAMPolicy.GetIamPolicy"))
    )
    error_message = "Recognize pool targets, account lifecycle, bare and qualified policy changes, and role changes."
  }
}

run "only_reviewed_secret_and_identity_pairs_match" {
  command = plan

  assert {
    condition = alltrue([
      for event in [
        { actor = local.project.apiServiceAccount, target = "projects/tactus-staging-518404/secrets/auth-secret/versions/latest" },
        { actor = local.project.dbAdminServiceAccount, target = "projects/111111111111/secrets/db-admin-url/versions/1" },
        { actor = local.project.migratorServiceAccount, target = "projects/111111111111/secrets/db-migrator-url/versions/17" },
        { actor = local.project.workerServiceAccount, target = "projects/tactus-staging-518404/secrets/db-app-url/versions/2" },
      ] : can(regex(local.secret_paths[event.actor], event.target))
    ])
    error_message = "Recognize approved paths in the selected project by ID or number."
  }

  assert {
    condition = alltrue([
      for event in [
        { actor = local.project.workerServiceAccount, target = "projects/111111111111/secrets/auth-secret/versions/1" },
        { actor = local.project.apiServiceAccount, target = "projects/111111111111/secrets/db-app-url-copy/versions/1" },
        { actor = local.project.apiServiceAccount, target = "projects/111111111111/secrets/db-app-url/versions/1/other" },
        { actor = local.project.apiServiceAccount, target = "projects/222222222222/secrets/db-app-url/versions/1" },
        { actor = local.project.apiServiceAccount, target = "projects/tactus-518404/secrets/db-app-url/versions/1" },
        { actor = "tactus-api@tactus-518404.iam.gserviceaccount.com", target = "projects/111111111111/secrets/db-app-url/versions/1" },
        { actor = "tactus-drill@tactus-staging-518404.iam.gserviceaccount.com", target = "projects/111111111111/secrets/db-admin-url/versions/1" },
        { actor = local.project.deployerServiceAccount, target = "projects/111111111111/secrets/edge-secret/versions/1" },
        { actor = local.project.apiServiceAccount },
        { target = "projects/111111111111/secrets/db-app-url/versions/1" },
      ] : !can(regex(local.secret_paths[event.actor], event.target))
    ])
    error_message = "Reject missing attribution, cross-project access, wrong secrets, lookalikes and unreviewed identities."
  }
}
