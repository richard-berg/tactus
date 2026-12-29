resource "google_cloud_run_v2_service_iam_member" "invoke_preview" {
  project  = google_cloud_run_v2_service.preview.project
  location = google_cloud_run_v2_service.preview.location
  name     = google_cloud_run_v2_service.preview.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_service_account_iam_member" "github" {
  service_account_id = "projects/${local.project.projectId}/serviceAccounts/${local.emails.deployer}"
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/projects/${data.google_project.staging.number}/locations/global/workloadIdentityPools/github-actions/attribute.environment/preview"
}

resource "google_artifact_registry_repository_iam_member" "writer" {
  project    = google_artifact_registry_repository.preview.project
  location   = google_artifact_registry_repository.preview.location
  repository = google_artifact_registry_repository.preview.repository_id
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${local.emails.deployer}"
}

resource "google_service_account_iam_member" "deploy" {
  service_account_id = "projects/${local.project.projectId}/serviceAccounts/${local.emails.runtime}"
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${local.emails.deployer}"
}

resource "google_project_iam_member" "deploy" {
  project = local.project.projectId
  role    = "roles/run.developer"
  member  = "serviceAccount:${local.emails.deployer}"

  condition {
    title      = "preview-service-and-jobs"
    expression = "resource.name == \"projects/${local.project.projectId}/locations/${local.project.region}/services/tactus-preview\" || resource.name.startsWith(\"projects/${local.project.projectId}/locations/${local.project.region}/jobs/tactus-preview-\")"
  }
}
