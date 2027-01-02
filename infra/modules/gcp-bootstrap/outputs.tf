output "state_bucket" {
  description = "GCS bucket for backend migration."
  value       = google_storage_bucket.state.name
}

output "wif_provider" {
  description = "Full GitHub workload identity provider name."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "tofu_service_account" {
  description = "Apply service account email."
  value       = google_service_account.tofu["tactus-tofu"].email
}

output "tofu_plan_service_account" {
  description = "Plan service account email."
  value       = google_service_account.tofu["tactus-tofu-plan"].email
}

output "apply_principal" {
  description = "Environment-bound principal allowed to impersonate Apply."
  value       = google_service_account_iam_member.github["tactus-tofu"].member
}

output "plan_access" {
  description = "Plan object grants for operator comparison with effective bucket IAM."
  value = {
    for name, grant in google_storage_bucket_iam_member.plan : name => {
      principal   = grant.member
      bucket      = grant.bucket
      condition   = one(grant.condition[*].expression)
      permissions = google_project_iam_custom_role.plan[name].permissions
    }
  }
}

output "trust_condition" {
  description = "Planned WIF condition for comparison with the immutable repository IDs."
  value       = google_iam_workload_identity_pool_provider.github.attribute_condition
}

output "staging_ci_state_bucket" {
  description = "Private state bucket for the isolated staging CI root."
  value       = try(google_storage_bucket.staging_ci["state"].name, null)
}

output "staging_saved_plan_bucket" {
  description = "Private staging bucket for immutable plan, report, and receipt objects."
  value       = try(google_storage_bucket.staging_ci["plans"].name, null)
}

output "staging_ci_access" {
  description = "Expected staging CI and reviewer grants for effective IAM comparison."
  value = {
    for key, grant in google_storage_bucket_iam_member.staging_ci : key => {
      principal   = grant.member
      bucket      = grant.bucket
      condition   = one(grant.condition[*].expression)
      permissions = google_project_iam_custom_role.plan[local.staging_grants[key].role].permissions
    }
  }
}
