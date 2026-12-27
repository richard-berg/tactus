locals {
  text = <<-EOT
    backend "gcs" {
      bucket = "example-tfstate"
    }
    /static/*
  EOT
}
resource "google_service_account_key" "bad" {
  service_account_id = var.id
}
# */
