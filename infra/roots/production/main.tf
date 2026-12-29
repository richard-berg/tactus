terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9.0"
    }
  }

  backend "gcs" {
    bucket = "tactus-518404-tfstate"
    prefix = "env"
  }
}

locals {
  project = jsondecode(file("${path.root}/../../environments.json")).production
}

provider "google" {
  project = local.project.projectId
  region  = local.project.region
}

module "env" {
  source = "../../modules/gcp-env"

  env        = "production"
  project_id = local.project.projectId
  region     = local.project.region
}

output "deployer_service_account" {
  value = module.env.service_accounts.deployer
}

output "service_accounts" {
  value = module.env.service_accounts
}

output "artifact_repository" {
  value = module.env.artifact_repository
}

# Review activation separately per environment. A flag or tfvars file cannot
# authorize public ingress or supply an unreviewed deployment image.
module "runtime" {
  source     = "../../modules/gcp-runtime"
  count      = 0
  depends_on = [module.env]

  env              = "production"
  image_digest     = null
  bootstrap_emails = ""
}

output "runtime" {
  value = one(module.runtime[*].runtime)
}
