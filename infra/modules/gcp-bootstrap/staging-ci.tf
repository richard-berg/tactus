# The operator owns these resources and the foundation state. GitHub receives
# permissions on staging CI objects only.
locals {
  staging_buckets = var.environment == "staging" ? {
    state = "${var.project_id}-tfstate-ci"
    plans = "${var.project_id}-tfplans"
  } : {}
}

resource "google_storage_bucket" "staging_ci" {
  depends_on = [google_project_service.bootstrap]
  for_each   = local.staging_buckets

  project                     = var.project_id
  name                        = each.value
  location                    = "us-east1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  versioning {
    enabled = each.key == "state"
  }

  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      with_state                 = each.key == "state" ? "ARCHIVED" : "ANY"
      days_since_noncurrent_time = each.key == "state" ? 90 : null
      age                        = each.key == "plans" ? 1 : null
    }
  }

  dynamic "soft_delete_policy" {
    for_each = each.key == "plans" ? [0] : []
    content {
      retention_duration_seconds = soft_delete_policy.value
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  state_object = "resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tfstate'"
  lock_object  = "resource.name == 'projects/_/buckets/${var.project_id}-tfstate-ci/objects/ci/default.tflock'"
  saved_object = "resource.name.startsWith('projects/_/buckets/${var.project_id}-tfplans/objects/staging-')"
  review_files = "(resource.name.endsWith('.txt') || resource.name.endsWith('.receipt'))"

  staging_grants = var.environment == "staging" ? {
    plan_list = {
      bucket    = "state", role = "tactusStateList", condition = null
      principal = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
    }
    plan_state = {
      bucket    = "state", role = "tactusStateRead", condition = local.state_object
      principal = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
    }
    plan_lock = {
      bucket    = "state", role = "tactusStateLock", condition = local.lock_object
      principal = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
    }
    apply_list = {
      bucket    = "state", role = "tactusStateList", condition = null
      principal = "serviceAccount:${local.emails["tactus-tofu"]}"
    }
    apply_state = {
      bucket    = "state", role = "tactusStateLock", condition = "${local.state_object} || ${local.lock_object}"
      principal = "serviceAccount:${local.emails["tactus-tofu"]}"
    }
    plan_save = {
      bucket    = "plans", role = "tactusSavedPlanCreate", condition = "${local.saved_object} && (${local.review_files} || resource.name.endsWith('.tfplan'))"
      principal = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
    }
    plan_read = {
      bucket    = "plans", role = "tactusStateRead", condition = "${local.saved_object} && (${local.review_files} || resource.name.endsWith('.tfplan'))"
      principal = "serviceAccount:${local.emails["tactus-tofu-plan"]}"
    }
    apply_read = {
      bucket    = "plans", role = "tactusStateRead", condition = "${local.saved_object} && (${local.review_files} || resource.name.endsWith('.tfplan'))"
      principal = "serviceAccount:${local.emails["tactus-tofu"]}"
    }
    review_read = {
      bucket    = "plans", role = "tactusStateRead", condition = "${local.saved_object} && ${local.review_files}"
      principal = var.staging_plan_reviewer
    }
  } : {}
}

resource "google_storage_bucket_iam_member" "staging_ci" {
  for_each = local.staging_grants

  bucket = google_storage_bucket.staging_ci[each.value.bucket].name
  role   = "projects/${var.project_id}/roles/${google_project_iam_custom_role.plan[each.value.role].role_id}"
  member = each.value.principal

  dynamic "condition" {
    for_each = each.value.condition[*]
    content {
      title      = each.key
      expression = condition.value
    }
  }
}
