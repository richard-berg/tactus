# A proposal for operator review. Both deployment roots keep this module absent.
resource "google_cloud_run_v2_service_iam_member" "invoke_api" {
  project  = google_cloud_run_v2_service.api.project
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "deploy" {
  project  = google_cloud_run_v2_service.api.project
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.developer"
  member   = "serviceAccount:${local.project.deployerServiceAccount}"
}

resource "google_cloud_run_v2_worker_pool_iam_member" "deploy" {
  project  = google_cloud_run_v2_worker_pool.worker.project
  location = google_cloud_run_v2_worker_pool.worker.location
  name     = google_cloud_run_v2_worker_pool.worker.name
  role     = "roles/run.developer"
  member   = "serviceAccount:${local.project.deployerServiceAccount}"
}

resource "google_cloud_run_v2_job_iam_member" "deploy" {
  for_each = {
    migrate   = google_cloud_run_v2_job.migrate.name
    bootstrap = google_cloud_run_v2_job.db_bootstrap.name
  }

  project  = local.project.projectId
  location = local.project.region
  name     = each.value
  role     = "roles/run.developer"
  member   = "serviceAccount:${local.project.deployerServiceAccount}"
}
