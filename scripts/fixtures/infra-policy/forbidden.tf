resource "google_service_account_key" "example" {} # service account key
resource "google_project_iam_policy" "example" {} # authoritative IAM
resource "google_project_iam_binding" "example" {} # authoritative IAM
resource "google_storage_bucket_iam_policy" "example" {} # authoritative IAM
locals { owner = "roles/owner" } # basic role
locals { editor = "roles/editor" } # basic role
locals { viewer = "roles/viewer" } # basic role
locals { anonymous = "allUsers" } # public principal
locals { authenticated = "allAuthenticatedUsers" } # public principal
provider "google" { credentials = var.value } # credential argument
provider "google" { access_token = var.value } # credential argument
provider "cloudflare" { api_key = var.value } # credential argument
provider "cloudflare" { api_token = var.value } # credential argument
resource "cloudflare_api_token" "example" {} # Cloudflare token resource
resource "cloudflare_account_token" "example" {} # Cloudflare token resource
resource "cloudflare_r2_custom_domain" "extra" {} # unreviewed R2 resource
resource "cloudflare_r2_bucket_cors" "extra" {} # unreviewed R2 resource
module "storage" { source = "../../modules/r2" } # R2 deployment
locals { delete_objects_transition = {} } # R2 object expiry
resource "google_sql_database" "example" {} # Cloud SQL
locals { service = "sqladmin.googleapis.com" } # Cloud SQL
locals { role = "roles/cloudsql.admin" } # Cloud SQL
locals { permission = "cloudsql.instances.connect" } # Cloud SQL
variable "neon_owner_url" {} # Neon management secret
variable "neon_management_token" {} # Neon management secret
variable "NEON_DATABASE_OWNER_URL" {} # Neon management secret
variable "NEON_API_KEY" {} # Neon management secret
resource "google_project_iam_audit_config" "example" {} # authoritative IAM
module "logging" { source = "../../modules/alerts" } # offline or unresolved module source
module "imports" { source = "../../modules/import-iam" } # offline or unresolved module source
module "previews" { source = "../../modules/preview" } # offline or unresolved module source
invoker_iam_disabled = true # invoker IAM bypass
invoker_iam_disabled = var.flag # invoker IAM bypass
locals { annotation = "run.googleapis.com/invoker-iam-disabled" } # invoker IAM bypass
locals { basic = "roles/\u006fwner" } # basic role
resource "google_secret_manager_secret_version" "example" {} # secret version
data "google_secret_manager_secret_version_access" "example" {} # secret version
resource "random_password" "example" {} # credential value
locals { secret_data = "example" } # credential value
resource "google_sql_database_instance" "example" {} # Cloud SQL
cloud_sql_instance { instances = [] } # Cloud SQL
locals { path = "/cloudsql" } # Cloud SQL
output "cloud_sql_connection" { value = "" } # Cloud SQL
resource "neon_project" "example" { plan = "scale" } # hosted database provisioning
locals { url = "postgres://canary:canary@example.invalid/example" } # literal database URL
resource "aws_iam_access_key" "sender" {} # AWS access key
resource "aws_iam_user_login_profile" "sender" {} # AWS console login
resource "aws_iam_role_policy_attachment" "example" { policy_arn = "arn:aws:iam::aws:policy/AmazonSESFullAccess" } # AWS managed full access
data "aws_iam_policy_document" "example" { statement { actions = ["ses:SendEmail", "*"] } } # wildcard action
locals { statement = { Action = "*" } } # wildcard action
locals { statement = { "Action": ["*"] } } # wildcard action
resource "aws_iam_user" "sender" {} # AWS user path
resource "aws_iam_user" "sender" { path = "/" } # AWS user path
provider "aws" { access_key = var.value } # credential argument
provider "aws" { secret_key = var.value } # credential argument
provider "aws" { token = var.value } # credential argument
provider "aws" { profile = var.value } # credential argument
provider "aws" { shared_credentials_files = [var.value] } # credential argument
