terraform {
  required_version = "= 1.13.13"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.9.0"
    }
  }
}

resource "google_cloud_run_v2_service" "api" {
  project             = local.project.projectId
  location            = local.project.region
  name                = "tactus-api"
  deletion_protection = var.env == "production"
  ingress             = "INGRESS_TRAFFIC_ALL"

  scaling {
    min_instance_count = 0
    max_instance_count = var.env == "production" ? 4 : 2
  }

  template {
    service_account                  = local.project.apiServiceAccount
    max_instance_request_concurrency = 80
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"
    timeout                          = "60s"

    containers {
      image = local.image
      args  = var.api_args
      ports {
        container_port = 8080
      }

      resources {
        limits            = { cpu = "1", memory = "512Mi" }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        http_get {
          path = "/api/v1/health"
          port = 8080
        }
      }

      liveness_probe {
        http_get {
          path = "/api/v1/health"
          port = 8080
        }
      }

      dynamic "env" {
        for_each = local.application
        content {
          name  = env.key
          value = env.value
        }
      }
      env {
        name  = "TACTUS_AUTH_MAIL_FROM"
        value = "Tactus <login@${local.project.mailDomain}>"
      }
      dynamic "env" {
        for_each = merge(local.application_secrets, local.r2_secrets.api, { TACTUS_AUTH_SECRET = "auth-secret" })
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = var.image_digest != null
      error_message = "Runtime activation requires a reviewed application digest."
    }
    ignore_changes = [template[0].containers[0].image, client, client_version, traffic]
  }
}

resource "google_cloud_run_v2_worker_pool" "worker" {
  project             = local.project.projectId
  location            = local.project.region
  name                = "tactus-worker"
  deletion_protection = var.env == "production"

  scaling {
    scaling_mode          = "MANUAL"
    manual_instance_count = var.worker_instances
  }

  template {
    service_account = local.project.workerServiceAccount
    containers {
      image = local.image
      args  = ["apps/api/dist/worker.js"]
      resources {
        limits = { cpu = "1", memory = "512Mi" }
      }

      dynamic "env" {
        for_each = local.worker_env
        content {
          name  = env.key
          value = env.value
        }
      }
      env {
        name  = "TACTUS_BOOTSTRAP_EMAILS"
        value = var.bootstrap_emails
      }
      dynamic "env" {
        for_each = merge(local.application_secrets, local.r2_secrets.worker, { DATABASE_URL_WORKER = "db-worker-url" })
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version]
  }
}

resource "google_cloud_run_v2_job" "migrate" {
  project             = local.project.projectId
  location            = local.project.region
  name                = "tactus-migrate"
  deletion_protection = var.env == "production"

  template {
    task_count = 1
    template {
      service_account = local.project.migratorServiceAccount
      timeout         = "600s"
      max_retries     = 0
      containers {
        image = local.image
        # Reserved for #45's gated migrator. Never substitute the bare CLI.
        args = ["apps/api/dist/bin/migrate.js"]

        dynamic "env" {
          for_each = local.common
          content {
            name  = env.key
            value = env.value
          }
        }
        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = "db-migrator-url"
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }
}

resource "google_cloud_run_v2_job" "db_bootstrap" {
  project             = local.project.projectId
  location            = local.project.region
  name                = "tactus-db-bootstrap"
  deletion_protection = var.env == "production"

  template {
    task_count = 1
    template {
      service_account = local.project.dbAdminServiceAccount
      timeout         = "300s"
      max_retries     = 0
      containers {
        image = local.image
        args  = ["apps/api/dist/bin/db-bootstrap.js"]

        dynamic "env" {
          for_each = local.common
          content {
            name  = env.key
            value = env.value
          }
        }
        dynamic "env" {
          for_each = {
            DATABASE_URL                 = "db-admin-url"
            TACTUS_APP_DATABASE_URL      = "db-app-url"
            TACTUS_MIGRATOR_DATABASE_URL = "db-migrator-url"
            TACTUS_WORKER_DATABASE_URL   = "db-worker-url"
          }
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }
}
