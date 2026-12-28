resource "google_project_iam_member" "import_reader" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${local.emails.worker}"

  condition {
    title      = "import-credentials"
    expression = "resource.name.startsWith(\"projects/${data.google_project.env.number}/secrets/tactus-import-\")"
  }
}
