# Audit inputs only. Neither input can create resources or authorize grants.
# A plan test can present a reviewed list and include grants outside the
# per-resource declarations in the comparison, e.g. a project-level grant.
variable "reviewed_iam" {
  type    = list(string)
  default = null
}

variable "external_iam" {
  type     = list(string)
  nullable = false
  default  = []
}

locals {
  writer = google_artifact_registry_repository_iam_member.writer
  github = google_service_account_iam_member.github
  grants = sort(concat(
    [for grant in google_secret_manager_secret_iam_member.reader : "${grant.member} ${grant.role} projects/${grant.project}/secrets/${grant.secret_id}"],
    ["${local.writer.member} ${local.writer.role} projects/${local.writer.project}/locations/${local.writer.location}/repositories/${local.writer.repository}"],
    [for grant in google_service_account_iam_member.deploy : "${grant.member} ${grant.role} ${grant.service_account_id}"],
    ["${local.github.member} ${local.github.role} ${local.github.service_account_id}"],
    var.external_iam,
  ))
}

output "iam" {
  description = "Sorted planned grants including any external grants supplied for audit."
  value       = local.grants

  precondition {
    # Keep duplicates visible. A set comparison could hide redundant grants.
    condition = var.reviewed_iam == null ? true : local.grants == sort([
      for triple in var.reviewed_iam : replace(replace(replace(triple, "{project}", var.project_id), "{number}", data.google_project.env.number), "{env}", var.env)
    ])
    error_message = "The planned member, role and resource triples must exactly match the reviewed environment IAM."
  }
}
