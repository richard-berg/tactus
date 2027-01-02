# The operator starts with local state and supplies the GCS backend after bootstrap.
terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

locals {
  inventory = jsondecode(file("${path.root}/../../environments.json"))
  project   = local.inventory.production
}

variable "project_number" {
  description = "Operator-supplied project number until recorded in the inventory."
  type        = string
  default     = null
}

provider "google" {
  project = local.project.projectId
  region  = local.project.region
}

module "bootstrap" {
  source = "../../modules/gcp-bootstrap"

  environment    = "production"
  project_id     = local.project.projectId
  project_number = try(local.project.projectNumber, var.project_number)
  repository     = local.inventory.github.repository
  repository_id  = local.inventory.github.repositoryId
  owner_id       = local.inventory.github.ownerId
}

output "state_bucket" {
  value = module.bootstrap.state_bucket
}

output "wif_provider" {
  value = module.bootstrap.wif_provider
}

output "tofu_service_account" {
  value = module.bootstrap.tofu_service_account
}

output "tofu_plan_service_account" {
  value = module.bootstrap.tofu_plan_service_account
}
