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

variable "project_id" {
  type     = string
  nullable = false
}

variable "project_number" {
  type     = string
  nullable = false
}

variable "repository_id" {
  type     = string
  nullable = false
}

variable "owner_id" {
  type     = string
  nullable = false
}

provider "google" {
  project = var.project_id
  region  = "us-east1"
}

module "bootstrap" {
  source = "../../modules/gcp-bootstrap"

  environment    = "production"
  project_id     = var.project_id
  project_number = var.project_number
  repository_id  = var.repository_id
  owner_id       = var.owner_id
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
