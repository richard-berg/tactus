terraform {
  required_version = "= 1.13.13"

  backend "gcs" {
    bucket = "tactus-staging-518404-tfstate-ci"
    prefix = "ci"
  }
}

# Rehearse the initial apply and a subsequent no-change plan using only the
# isolated state backend. Foundation resources are managed by the operator.
resource "terraform_data" "baseline" {
  input = "staging"
}
