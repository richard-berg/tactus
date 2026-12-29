# Resolve the WIF pool number only from the reviewed staging project.
data "google_project" "staging" {
  project_id = local.project.projectId

  lifecycle {
    precondition {
      condition     = local.project.projectId == "tactus-staging-518404" && local.project.region == "us-east1"
      error_message = "Previews are restricted to the reviewed staging project and region."
    }
    postcondition {
      condition     = can(regex("^[1-9][0-9]*$", self.number))
      error_message = "Require a numeric project identifier for the staging pool."
    }
  }
}

resource "google_service_account" "preview" {
  for_each   = toset(["runtime", "deployer"])
  project    = local.project.projectId
  account_id = "tactus-preview-${each.key}"
}

locals {
  emails = {
    for purpose, account in google_service_account.preview :
    purpose => "${account.account_id}@${account.project}.iam.gserviceaccount.com"
  }
}
