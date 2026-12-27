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
    bucket = "tactus-staging-518404-tfstate"
    prefix = "env"
  }
}

locals {
  project = jsondecode(file("${path.root}/../../environments.json")).staging
}

provider "google" {
  project = local.project.projectId
  region  = local.project.region
}
