mock_provider "google" {}

variables {
  project_id = "example-staging"
}

run "private_dumps_default_to_unlocked_retention" {
  command = plan

  assert {
    condition = (
      google_storage_bucket.dumps.project == var.project_id &&
      google_storage_bucket.dumps.name == "${var.project_id}-db-dumps" &&
      lower(google_storage_bucket.dumps.location) == "us-east1" &&
      google_storage_bucket.dumps.uniform_bucket_level_access &&
      google_storage_bucket.dumps.public_access_prevention == "enforced" &&
      !google_storage_bucket.dumps.force_destroy
    )
    error_message = "Use a private us-east1 dumps bucket in the source project."
  }

  assert {
    condition = (
      !var.lock_dump_retention &&
      !one(google_storage_bucket.dumps.retention_policy).is_locked &&
      one(google_storage_bucket.dumps.retention_policy).retention_period == "3024000" &&
      !one(google_storage_bucket.dumps.versioning).enabled &&
      !google_storage_bucket.dumps.default_event_based_hold &&
      one(google_storage_bucket.dumps.soft_delete_policy).retention_duration_seconds == 0 &&
      one(one(google_storage_bucket.dumps.lifecycle_rule).action).type == "Delete" &&
      { for key, value in one(one(google_storage_bucket.dumps.lifecycle_rule).condition) : key => value if value != null } == { age = 36, with_state = "ANY" }
    )
    error_message = "Retain dumps for 35 days without locking by default. Schedule deletion at day 36 without holds, versions or soft delete."
  }
}

# A production project ID alone must never opt into the irreversible lock.
run "production_also_starts_unlocked" {
  command = plan

  variables {
    project_id = "example-production"
  }

  assert {
    condition     = !one(google_storage_bucket.dumps.retention_policy).is_locked
    error_message = "Locking requires an explicit opt-in in every project."
  }
}

run "explicit_lock_keeps_the_same_expiry_window" {
  command = plan

  variables {
    project_id          = "example-production"
    lock_dump_retention = true
  }

  assert {
    condition = (
      google_storage_bucket.dumps.project == var.project_id &&
      google_storage_bucket.dumps.name == "${var.project_id}-db-dumps" &&
      one(google_storage_bucket.dumps.retention_policy).is_locked &&
      one(google_storage_bucket.dumps.retention_policy).retention_period == "3024000" &&
      !one(google_storage_bucket.dumps.versioning).enabled &&
      !google_storage_bucket.dumps.default_event_based_hold &&
      one(google_storage_bucket.dumps.soft_delete_policy).retention_duration_seconds == 0 &&
      one(one(google_storage_bucket.dumps.lifecycle_rule).action).type == "Delete" &&
      { for key, value in one(one(google_storage_bucket.dumps.lifecycle_rule).condition) : key => value if value != null } == { age = 36, with_state = "ANY" }
    )
    error_message = "Explicit locking must preserve the source project, 35-day retention and day-36 deletion schedule."
  }
}

run "reject_invalid_project" {
  command = plan
  variables {
    project_id = "example.invalid/"
  }
  expect_failures = [var.project_id]
}
