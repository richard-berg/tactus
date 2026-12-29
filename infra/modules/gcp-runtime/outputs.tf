output "runtime" {
  description = "Non-secret inventory fields to verify after rollout."
  value = {
    apiService   = google_cloud_run_v2_service.api.name
    apiUrl       = google_cloud_run_v2_service.api.uri
    workerPool   = google_cloud_run_v2_worker_pool.worker.name
    migrateJob   = google_cloud_run_v2_job.migrate.name
    bootstrapJob = google_cloud_run_v2_job.db_bootstrap.name
  }
}
