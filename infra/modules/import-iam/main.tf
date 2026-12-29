terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

variable "env" {
  type     = string
  nullable = false

  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Choose staging or production."
  }
}

# Review the rendered resources, preserving every grant and permission.
output "iam" {
  value = {
    roles = {
      for role in google_project_iam_custom_role.api :
      "projects/${role.project}/roles/${role.role_id}" => sort(tolist(role.permissions))
    }
    grants = sort([for grant in google_project_iam_member.imports :
      "${grant.member} ${grant.role} projects/${grant.project} ${one(grant.condition).title} ${one(grant.condition).expression}"
    ])
  }
}
