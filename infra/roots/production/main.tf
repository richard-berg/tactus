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
    bucket = "${var.project_id}-tfstate"
    prefix = "env"
  }
}

variable "project_id" {
  description = "Existing production GCP project ID, supplied at backend initialization."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Provide a valid production project ID."
  }
}

provider "google" {
  project = var.project_id
  region  = "us-east1"
}
