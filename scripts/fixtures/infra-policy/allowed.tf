# No roles/owner, roles/editor, or roles/viewer.
provider "google" {}
/* provider "cloudflare" { api_key = var.value } */
resource "google_project_iam_member" "plan" {
  project = var.project
  role    = "roles/monitoring.viewer"
  member  = var.plan_member
}
locals { issuer = "https://token.actions.githubusercontent.com" }
provider "aws" { region = var.region }
resource "aws_iam_user" "sender" {
  path = "/tactus/"
  name = "synthetic"
}
data "aws_iam_policy_document" "sender" {
  statement {
    actions = ["ses:SendEmail"]
  }
}
