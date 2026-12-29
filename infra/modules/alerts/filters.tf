locals {
  # Match the project's Admin Activity log. Keep the Apply exception local
  # to IAM and ordinary account lifecycle changes. NOT also covers a missing
  # principal, where an inequality comparison could discard the event.
  activity_log = "logName=\"projects/${local.project.projectId}/logs/cloudaudit.googleapis.com%2Factivity\""
  apply_actor  = "protoPayload.authenticationInfo.principalEmail=~\"^tactus-tofu@${local.project.projectId}[.]iam[.]gserviceaccount[.]com$\""

  iam_method     = "(^|[.])Set(Iam|IAM)Policy$|^google[.]iam[.]admin[.]v1[.](CreateRole|UpdateRole|DeleteRole)$"
  key_method     = "^google[.]iam[.]admin[.]v1[.](CreateServiceAccountKey|UploadServiceAccountKey)$"
  account_method = "^google[.]iam[.]admin[.]v1[.](CreateServiceAccount|DeleteServiceAccount|EnableServiceAccount)$"
  pool_method    = "(^|[.])WorkloadIdentityPools[.]"
  pool_target    = "^projects/[^/]+/locations/[^/]+/workloadIdentityPools(/|$)"

  # Reviewed against #44's golden IAM. New grants must never automatically
  # suppress alerts. Only the current project's exact names can match.
  readers = {
    (local.project.apiServiceAccount)      = ["auth-secret", "db-app-url", "sentry-dsn", "ses-access-key-id", "ses-secret-access-key"]
    (local.project.dbAdminServiceAccount)  = ["db-admin-url", "db-app-url", "db-migrator-url", "db-worker-url"]
    (local.project.migratorServiceAccount) = ["db-migrator-url"]
    (local.project.workerServiceAccount)   = ["db-app-url", "db-worker-url", "sentry-dsn", "ses-access-key-id", "ses-secret-access-key"]
  }
  secret_paths = {
    for email, ids in local.readers :
    email => "^projects/(${local.project.projectId}|${data.google_project.env.number})/secrets/(${join("|", ids)})/versions/(latest|[1-9][0-9]*)$"
  }
  expected_reads = [
    for email, path in local.secret_paths :
    "(protoPayload.authenticationInfo.principalEmail=~\"^${replace(email, ".", "[.]")}$\" AND protoPayload.resourceName=~\"${path}\")"
  ]

  filters = {
    iam-policy-changed = join("\n", [
      local.activity_log,
      "AND protoPayload.methodName=~\"${local.iam_method}\"",
      "AND NOT ${local.apply_actor}",
    ])
    identity-or-key-changed = join("\n", [
      local.activity_log,
      "AND (",
      "  protoPayload.methodName=~\"${local.key_method}\"",
      "  OR protoPayload.methodName=~\"${local.pool_method}\"",
      "  OR protoPayload.resourceName=~\"${local.pool_target}\"",
      "  OR (protoPayload.methodName=~\"${local.account_method}\" AND NOT ${local.apply_actor})",
      ")",
    ])
    secret-accessed-unexpectedly = join("\n", [
      "logName=\"projects/${local.project.projectId}/logs/cloudaudit.googleapis.com%2Fdata_access\"",
      "AND protoPayload.serviceName=\"secretmanager.googleapis.com\"",
      "AND protoPayload.methodName=~\"(^|[.])AccessSecretVersion$\"",
      "AND NOT (",
      "  ${join("\n  OR ", local.expected_reads)}",
      ")",
    ])
  }
}
