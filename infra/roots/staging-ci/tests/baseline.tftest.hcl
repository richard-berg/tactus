run "stage_one_creates_only_the_built_in_marker" {
  command = plan

  assert {
    condition     = terraform_data.baseline.input == "staging"
    error_message = "Use the isolated staging state marker."
  }
}
