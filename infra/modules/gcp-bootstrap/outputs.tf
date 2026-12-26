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
