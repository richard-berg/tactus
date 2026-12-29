resource "google_storage_bucket_iam_member" "unsafe" {
  bucket = "example-db-dumps"
  member = var.member
  role   = "roles/storage.admin"
}
