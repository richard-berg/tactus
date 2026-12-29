mock_provider "google" {}
mock_provider "random" {}

run "no_hosted_runtime_or_database_credentials_by_default" {
  command = plan

  assert {
    condition     = length(module.runtime) == 0 && output.runtime == null
    error_message = "Keep the hosted runtime disabled by default."
  }
}
