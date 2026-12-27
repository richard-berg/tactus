locals { marker = "${upper("/*")}" }
resource "google_service_account_key" "example" {
  service_account_id = var.id
}
# */
locals { other = "${upper("#")}" } /*
  backend "gcs" {
    bucket = "example-tfstate"
  }
*/
