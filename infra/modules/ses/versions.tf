terraform {
  required_version = "= 1.13.13"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75.0"
    }
  }
}
