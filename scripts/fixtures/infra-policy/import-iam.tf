locals {
  project = jsondecode(file("${path.module}/../../environments.json"))[var.env]
}

data "google_project" "env" {
  project_id = local.project.projectId

  lifecycle {
    precondition {
      condition     = can(regex("^[1-9][0-9]*$", local.project.projectNumber))
      error_message = "Record the verified project number before planning import access."
    }
    postcondition {
      condition     = self.number == local.project.projectNumber
      error_message = "The selected project must match its inventory number."
    }
  }
}

resource "google_project_iam_custom_role" "api" {
  for_each = {
    tactusImportSecretWriter = ["secretmanager.versions.add", "secretmanager.secrets.get", "secretmanager.secrets.delete"]
    tactusSecretCreator      = ["secretmanager.secrets.create"]
  }

  project     = data.google_project.env.project_id
  role_id     = each.key
  title       = each.key
  permissions = each.value
}

resource "google_project_iam_member" "imports" {
  for_each = merge(
    { "roles/secretmanager.secretAccessor" = local.project.workerServiceAccount },
    { for role in google_project_iam_custom_role.api :
      "projects/${role.project}/roles/${role.role_id}" => local.project.apiServiceAccount
    }
  )

  project = data.google_project.env.project_id
  role    = each.key
  member  = "serviceAccount:${each.value}"

  condition {
    title      = "import-credentials"
    expression = "resource.name.startsWith(\"projects/${data.google_project.env.number}/secrets/tactus-import-\")"
  }
}
