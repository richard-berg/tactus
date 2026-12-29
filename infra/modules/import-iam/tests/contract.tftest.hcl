mock_provider "google" {}

run "staging_import_credentials" {
  command = plan

  variables {
    env = "staging"
  }

  override_data {
    target = data.google_project.env
    values = { number = "111111111111" }
  }

  assert {
    condition = output.iam == {
      roles = {
        "projects/tactus-staging-518404/roles/tactusImportSecretWriter" = sort(["secretmanager.versions.add", "secretmanager.secrets.get", "secretmanager.secrets.delete"])
        "projects/tactus-staging-518404/roles/tactusSecretCreator"      = sort(["secretmanager.secrets.create"])
      }
      grants = sort([
        "serviceAccount:tactus-api@tactus-staging-518404.iam.gserviceaccount.com projects/tactus-staging-518404/roles/tactusImportSecretWriter projects/tactus-staging-518404 import-credentials resource.name.startsWith(\"projects/111111111111/secrets/tactus-import-\")",
        "serviceAccount:tactus-api@tactus-staging-518404.iam.gserviceaccount.com projects/tactus-staging-518404/roles/tactusSecretCreator projects/tactus-staging-518404 import-credentials resource.name.startsWith(\"projects/111111111111/secrets/tactus-import-\")",
        "serviceAccount:tactus-worker@tactus-staging-518404.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/tactus-staging-518404 import-credentials resource.name.startsWith(\"projects/111111111111/secrets/tactus-import-\")",
      ])
    }
    error_message = "Staging must grant prefix-limited read only to the worker and prefix-limited write and create only to the API."
  }
}

run "production_import_credentials" {
  command = plan

  variables {
    env = "production"
  }

  override_data {
    target = data.google_project.env
    values = { number = "222222222222" }
  }

  assert {
    condition = output.iam == {
      roles = {
        "projects/tactus-518404/roles/tactusImportSecretWriter" = sort(["secretmanager.versions.add", "secretmanager.secrets.get", "secretmanager.secrets.delete"])
        "projects/tactus-518404/roles/tactusSecretCreator"      = sort(["secretmanager.secrets.create"])
      }
      grants = sort([
        "serviceAccount:tactus-api@tactus-518404.iam.gserviceaccount.com projects/tactus-518404/roles/tactusImportSecretWriter projects/tactus-518404 import-credentials resource.name.startsWith(\"projects/222222222222/secrets/tactus-import-\")",
        "serviceAccount:tactus-api@tactus-518404.iam.gserviceaccount.com projects/tactus-518404/roles/tactusSecretCreator projects/tactus-518404 import-credentials resource.name.startsWith(\"projects/222222222222/secrets/tactus-import-\")",
        "serviceAccount:tactus-worker@tactus-518404.iam.gserviceaccount.com roles/secretmanager.secretAccessor projects/tactus-518404 import-credentials resource.name.startsWith(\"projects/222222222222/secrets/tactus-import-\")",
      ])
    }
    error_message = "Production must grant prefix-limited read only to the worker and prefix-limited write and create only to the API."
  }
}

run "reject_staging_with_the_production_number" {
  command = plan

  variables {
    env = "staging"
  }

  override_data {
    target = data.google_project.env
    values = { number = "222222222222" }
  }

  expect_failures = [data.google_project.env]
}

run "reject_production_with_the_staging_number" {
  command = plan

  variables {
    env = "production"
  }

  override_data {
    target = data.google_project.env
    values = { number = "111111111111" }
  }

  expect_failures = [data.google_project.env]
}
