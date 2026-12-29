mock_provider "cloudflare" {}

variables {
  env        = "staging"
  account_id = "01010101010101010101010101010101"
}

run "staging_private_buckets" {
  command = plan

  assert {
    condition = (
      length(cloudflare_r2_bucket.production) == 0 &&
      toset(keys(cloudflare_r2_bucket.staging)) == toset(["tactus-staging-imports", "tactus-staging-media"]) &&
      length(cloudflare_r2_managed_domain.private) == 2 &&
      length(cloudflare_r2_bucket_lifecycle.multipart) == 2 &&
      alltrue([for name, bucket in cloudflare_r2_bucket.staging : (
        bucket.name == name && bucket.account_id == var.account_id && bucket.location == "enam" &&
        cloudflare_r2_managed_domain.private[name].account_id == var.account_id &&
        cloudflare_r2_managed_domain.private[name].bucket_name == name &&
        !cloudflare_r2_managed_domain.private[name].enabled &&
        cloudflare_r2_bucket_lifecycle.multipart[name].account_id == var.account_id &&
        cloudflare_r2_bucket_lifecycle.multipart[name].bucket_name == name
      )])
    )
    error_message = "Use exactly the two private ENAM staging buckets with a lifecycle rule on each."
  }

  assert {
    condition = alltrue([for policy in cloudflare_r2_bucket_lifecycle.multipart : (
      length(policy.rules) == 1 &&
      one(policy.rules).enabled && one(policy.rules).conditions.prefix == "" &&
      one(policy.rules).abort_multipart_uploads_transition.condition.type == "Age" &&
      one(policy.rules).abort_multipart_uploads_transition.condition.max_age == 604800 &&
      one(policy.rules).delete_objects_transition == null && one(policy.rules).storage_class_transitions == null
    )])
    error_message = "Abort incomplete uploads after seven days and preserve all completed objects."
  }
}

run "production_private_buckets" {
  command = plan

  variables {
    env = "production"
  }

  assert {
    condition = (
      length(cloudflare_r2_bucket.staging) == 0 &&
      toset(keys(cloudflare_r2_bucket.production)) == toset(["tactus-production-imports", "tactus-production-media"]) &&
      length(cloudflare_r2_managed_domain.private) == 2 &&
      length(cloudflare_r2_bucket_lifecycle.multipart) == 2 &&
      alltrue([for name, bucket in cloudflare_r2_bucket.production : (
        bucket.name == name && bucket.account_id == var.account_id && bucket.location == "enam" &&
        cloudflare_r2_managed_domain.private[name].account_id == var.account_id &&
        cloudflare_r2_managed_domain.private[name].bucket_name == name &&
        !cloudflare_r2_managed_domain.private[name].enabled &&
        cloudflare_r2_bucket_lifecycle.multipart[name].account_id == var.account_id &&
        cloudflare_r2_bucket_lifecycle.multipart[name].bucket_name == name
      )])
    )
    error_message = "Use exactly the two private ENAM production buckets with a lifecycle rule on each."
  }

  assert {
    condition = alltrue([for policy in cloudflare_r2_bucket_lifecycle.multipart : (
      length(policy.rules) == 1 &&
      one(policy.rules).enabled && one(policy.rules).conditions.prefix == "" &&
      one(policy.rules).abort_multipart_uploads_transition.condition.type == "Age" &&
      one(policy.rules).abort_multipart_uploads_transition.condition.max_age == 604800 &&
      one(policy.rules).delete_objects_transition == null && one(policy.rules).storage_class_transitions == null
    )])
    error_message = "Abort incomplete uploads after seven days and preserve all completed objects."
  }
}

run "reject_unknown_environment" {
  command = plan
  variables {
    env = "preview"
  }
  expect_failures = [var.env]
}

run "reject_malformed_account" {
  command = plan
  variables {
    account_id = "example.invalid/"
  }
  expect_failures = [var.account_id]
}
