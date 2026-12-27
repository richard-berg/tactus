# No roles/owner, roles/editor, or roles/viewer.
provider "google" {}
/* provider "cloudflare" { api_key = var.value } */
resource "google_project_iam_member" "plan" {
  project = var.project
  role    = "roles/monitoring.viewer"
  member  = var.plan_member
}
locals { issuer = "https://token.actions.githubusercontent.com" }
