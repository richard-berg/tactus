output "service_accounts" {
  description = "Per-environment service account emails, keyed by purpose."
  value       = local.emails
}

output "artifact_repository" {
  description = "Docker repository prefix, without the image name or digest."
  value       = "${google_artifact_registry_repository.app.location}-docker.pkg.dev/${google_artifact_registry_repository.app.project}/${google_artifact_registry_repository.app.repository_id}"
}
