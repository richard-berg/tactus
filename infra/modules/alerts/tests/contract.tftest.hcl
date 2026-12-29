mock_provider "google" {}

run "staging_matches_the_reviewed_filters_and_channel" {
  command = plan

  variables {
    env                  = "staging"
    notification_channel = "projects/tactus-staging-518404/notificationChannels/501"
  }

  override_data {
    target = data.google_project.env
    values = { number = "111111111111" }
  }

  assert {
    condition = (
      google_project_iam_audit_config.secret_manager.project == "tactus-staging-518404" &&
      google_project_iam_audit_config.secret_manager.service == "secretmanager.googleapis.com" &&
      sort([for log in google_project_iam_audit_config.secret_manager.audit_log_config : log.log_type]) == tolist(["ADMIN_READ", "DATA_READ"]) &&
      alltrue([for log in google_project_iam_audit_config.secret_manager.audit_log_config : log.exempted_members == null || length(log.exempted_members) == 0])
    )
    error_message = "Audit exactly Secret Manager data and admin reads in staging, with no exempt principals."
  }

  assert {
    condition = {
      for name, policy in google_monitoring_alert_policy.security :
      name => one(one(policy.conditions).condition_matched_log).filter
      } == {
      iam-policy-changed = chomp(<<-LOG
        logName="projects/tactus-staging-518404/logs/cloudaudit.googleapis.com%2Factivity"
        AND protoPayload.methodName=~"(^|[.])Set(Iam|IAM)Policy$|^google[.]iam[.]admin[.]v1[.](CreateRole|UpdateRole|DeleteRole)$"
        AND NOT protoPayload.authenticationInfo.principalEmail=~"^tactus-tofu@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$"
      LOG
      )
      identity-or-key-changed = chomp(<<-LOG
        logName="projects/tactus-staging-518404/logs/cloudaudit.googleapis.com%2Factivity"
        AND (
          protoPayload.methodName=~"^google[.]iam[.]admin[.]v1[.](CreateServiceAccountKey|UploadServiceAccountKey)$"
          OR protoPayload.methodName=~"(^|[.])WorkloadIdentityPools[.]"
          OR protoPayload.resourceName=~"^projects/[^/]+/locations/[^/]+/workloadIdentityPools(/|$)"
          OR (protoPayload.methodName=~"^google[.]iam[.]admin[.]v1[.](CreateServiceAccount|DeleteServiceAccount|EnableServiceAccount)$" AND NOT protoPayload.authenticationInfo.principalEmail=~"^tactus-tofu@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$")
        )
      LOG
      )
      secret-accessed-unexpectedly = chomp(<<-LOG
        logName="projects/tactus-staging-518404/logs/cloudaudit.googleapis.com%2Fdata_access"
        AND protoPayload.serviceName="secretmanager.googleapis.com"
        AND protoPayload.methodName=~"(^|[.])AccessSecretVersion$"
        AND NOT (
          (protoPayload.authenticationInfo.principalEmail=~"^tactus-api@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-staging-518404|111111111111)/secrets/(auth-secret|db-app-url|sentry-dsn|ses-access-key-id|ses-secret-access-key)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-db-admin@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-staging-518404|111111111111)/secrets/(db-admin-url|db-app-url|db-migrator-url|db-worker-url)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-migrator@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-staging-518404|111111111111)/secrets/(db-migrator-url)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-worker@tactus-staging-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-staging-518404|111111111111)/secrets/(db-app-url|db-worker-url|sentry-dsn|ses-access-key-id|ses-secret-access-key)/versions/(latest|[1-9][0-9]*)$")
        )
      LOG
      )
    }
    error_message = "Check all staging filters, including the grouping of Apply and secret read exceptions."
  }

  assert {
    condition = alltrue([
      for name, policy in google_monitoring_alert_policy.security : (
        policy.project == "tactus-staging-518404" &&
        policy.display_name == name && !policy.enabled && policy.combiner == "OR" &&
        one(policy.notification_channels) == var.notification_channel &&
        one(policy.conditions).display_name == name &&
        one(one(policy.conditions).condition_matched_log).label_extractors == null &&
        one(one(policy.alert_strategy).notification_rate_limit).period == "300s" &&
        one(policy.alert_strategy).auto_close == "1800s"
      )
    ])
    error_message = "Keep proposals disabled, pin one staging channel and condition per policy, extract no payload values and bound notification frequency."
  }
}

run "production_matches_the_reviewed_filters_and_channel" {
  command = plan

  variables {
    env                  = "production"
    notification_channel = "projects/tactus-518404/notificationChannels/502"
  }

  override_data {
    target = data.google_project.env
    values = { number = "222222222222" }
  }

  assert {
    condition = (
      google_project_iam_audit_config.secret_manager.project == "tactus-518404" &&
      google_project_iam_audit_config.secret_manager.service == "secretmanager.googleapis.com" &&
      sort([for log in google_project_iam_audit_config.secret_manager.audit_log_config : log.log_type]) == tolist(["ADMIN_READ", "DATA_READ"]) &&
      alltrue([for log in google_project_iam_audit_config.secret_manager.audit_log_config : log.exempted_members == null || length(log.exempted_members) == 0])
    )
    error_message = "Audit exactly Secret Manager data and admin reads in production, with no exempt principals."
  }

  assert {
    condition = {
      for name, policy in google_monitoring_alert_policy.security :
      name => one(one(policy.conditions).condition_matched_log).filter
      } == {
      iam-policy-changed = chomp(<<-LOG
        logName="projects/tactus-518404/logs/cloudaudit.googleapis.com%2Factivity"
        AND protoPayload.methodName=~"(^|[.])Set(Iam|IAM)Policy$|^google[.]iam[.]admin[.]v1[.](CreateRole|UpdateRole|DeleteRole)$"
        AND NOT protoPayload.authenticationInfo.principalEmail=~"^tactus-tofu@tactus-518404[.]iam[.]gserviceaccount[.]com$"
      LOG
      )
      identity-or-key-changed = chomp(<<-LOG
        logName="projects/tactus-518404/logs/cloudaudit.googleapis.com%2Factivity"
        AND (
          protoPayload.methodName=~"^google[.]iam[.]admin[.]v1[.](CreateServiceAccountKey|UploadServiceAccountKey)$"
          OR protoPayload.methodName=~"(^|[.])WorkloadIdentityPools[.]"
          OR protoPayload.resourceName=~"^projects/[^/]+/locations/[^/]+/workloadIdentityPools(/|$)"
          OR (protoPayload.methodName=~"^google[.]iam[.]admin[.]v1[.](CreateServiceAccount|DeleteServiceAccount|EnableServiceAccount)$" AND NOT protoPayload.authenticationInfo.principalEmail=~"^tactus-tofu@tactus-518404[.]iam[.]gserviceaccount[.]com$")
        )
      LOG
      )
      secret-accessed-unexpectedly = chomp(<<-LOG
        logName="projects/tactus-518404/logs/cloudaudit.googleapis.com%2Fdata_access"
        AND protoPayload.serviceName="secretmanager.googleapis.com"
        AND protoPayload.methodName=~"(^|[.])AccessSecretVersion$"
        AND NOT (
          (protoPayload.authenticationInfo.principalEmail=~"^tactus-api@tactus-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-518404|222222222222)/secrets/(auth-secret|db-app-url|sentry-dsn|ses-access-key-id|ses-secret-access-key)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-db-admin@tactus-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-518404|222222222222)/secrets/(db-admin-url|db-app-url|db-migrator-url|db-worker-url)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-migrator@tactus-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-518404|222222222222)/secrets/(db-migrator-url)/versions/(latest|[1-9][0-9]*)$")
          OR (protoPayload.authenticationInfo.principalEmail=~"^tactus-worker@tactus-518404[.]iam[.]gserviceaccount[.]com$" AND protoPayload.resourceName=~"^projects/(tactus-518404|222222222222)/secrets/(db-app-url|db-worker-url|sentry-dsn|ses-access-key-id|ses-secret-access-key)/versions/(latest|[1-9][0-9]*)$")
        )
      LOG
      )
    }
    error_message = "Check all production filters, including the grouping of Apply and secret read exceptions."
  }

  assert {
    condition = alltrue([
      for name, policy in google_monitoring_alert_policy.security : (
        policy.project == "tactus-518404" &&
        policy.display_name == name && !policy.enabled && policy.combiner == "OR" &&
        one(policy.notification_channels) == var.notification_channel &&
        one(policy.conditions).display_name == name &&
        one(one(policy.conditions).condition_matched_log).label_extractors == null &&
        one(one(policy.alert_strategy).notification_rate_limit).period == "300s" &&
        one(policy.alert_strategy).auto_close == "1800s"
      )
    ])
    error_message = "Keep proposals disabled, pin one production channel and condition per policy, extract no payload values and bound notification frequency."
  }
}

run "reject_a_channel_from_another_project" {
  command = plan

  variables {
    env                  = "production"
    notification_channel = "projects/tactus-staging-518404/notificationChannels/501"
  }

  override_data {
    target = data.google_project.env
    values = { number = "222222222222" }
  }

  expect_failures = [google_monitoring_alert_policy.security]
}

run "reject_an_email_as_a_channel" {
  command = plan

  variables {
    env                  = "staging"
    notification_channel = "subscriber@example.invalid"
  }

  override_data {
    target = data.google_project.env
    values = { number = "111111111111" }
  }

  expect_failures = [var.notification_channel]
}

run "reject_an_invalid_project_number" {
  command = plan

  variables {
    env                  = "staging"
    notification_channel = "projects/tactus-staging-518404/notificationChannels/501"
  }

  override_data {
    target = data.google_project.env
    values = { number = ".*" }
  }

  expect_failures = [data.google_project.env]
}
