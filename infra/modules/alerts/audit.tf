resource "google_project_iam_audit_config" "secret_manager" {
  project = local.project.projectId
  service = "secretmanager.googleapis.com"

  audit_log_config {
    log_type = "DATA_READ"
  }

  audit_log_config {
    log_type = "ADMIN_READ"
  }
}
