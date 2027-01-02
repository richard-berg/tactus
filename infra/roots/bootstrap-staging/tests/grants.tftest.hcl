mock_provider "google" {
  mock_resource "google_iam_workload_identity_pool" {
    defaults = {
      name = "projects/123456789012/locations/global/workloadIdentityPools/github-actions"
    }
  }
}

# Synthetic number for this root's offline mock only.
variables {
  project_number        = "123456789012"
  staging_plan_reviewer = "group:staging-review@example.invalid"
}

run "staging_uses_its_own_identity_and_state" {
  command = plan

  assert {
    condition = (
      strcontains(module.bootstrap.trust_condition, "assertion.environment == 'infra-plan-staging'") &&
      strcontains(module.bootstrap.trust_condition, "assertion.workflow_ref == 'tactus-project/tactus/.github/workflows/infra-apply.yml@refs/heads/main'") &&
      strcontains(module.bootstrap.trust_condition, "assertion.environment == 'staging' && assertion.workflow_ref == 'tactus-project/tactus/.github/workflows/deploy.yml@refs/heads/main'") &&
      output.state_bucket == "tactus-staging-518404-tfstate" &&
      module.bootstrap.apply_principal == "principalSet://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/github-actions/attribute.environment/infra-staging" &&
      length(module.bootstrap.plan_access) == 0 &&
      output.staging_ci_state_bucket == "tactus-staging-518404-tfstate-ci" &&
      output.staging_saved_plan_bucket == "tactus-staging-518404-tfplans" &&
      length(module.bootstrap.staging_ci_access) == 9 &&
      module.bootstrap.staging_ci_access.review_read.principal == "group:staging-review@example.invalid"
    )
    error_message = "Check the entire staging root against the expected project, Apply principal, and Plan state grants."
  }
}
