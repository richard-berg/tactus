mock_provider "google" {
  mock_resource "google_iam_workload_identity_pool" {
    defaults = {
      name = "projects/123456789012/locations/global/workloadIdentityPools/github-actions"
    }
  }
}

# Synthetic number for this root's offline mock only.
variables {
  project_number = "123456789012"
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
      sort(keys(module.bootstrap.plan_access)) == sort(["tactusStateList", "tactusStateRead", "tactusStateLock"]) &&
      alltrue([for grant in module.bootstrap.plan_access :
        grant.bucket == "tactus-staging-518404-tfstate" &&
        grant.principal == "serviceAccount:tactus-tofu-plan@tactus-staging-518404.iam.gserviceaccount.com"
      ]) &&
      module.bootstrap.plan_access.tactusStateList.condition == null &&
      sort(tolist(module.bootstrap.plan_access.tactusStateList.permissions)) == sort(["storage.objects.list"]) &&
      module.bootstrap.plan_access.tactusStateRead.condition == "resource.name == 'projects/_/buckets/tactus-staging-518404-tfstate/objects/env/default.tfstate'" &&
      sort(tolist(module.bootstrap.plan_access.tactusStateRead.permissions)) == sort(["storage.objects.get"]) &&
      module.bootstrap.plan_access.tactusStateLock.condition == "resource.name == 'projects/_/buckets/tactus-staging-518404-tfstate/objects/env/default.tflock'" &&
      sort(tolist(module.bootstrap.plan_access.tactusStateLock.permissions)) == sort(["storage.objects.get", "storage.objects.create", "storage.objects.delete"])
    )
    error_message = "Check the entire staging root against the expected project, Apply principal, and Plan state grants."
  }
}
