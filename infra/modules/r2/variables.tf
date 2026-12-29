variable "env" {
  type     = string
  nullable = false

  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "Choose staging or production."
  }
}

variable "account_id" {
  description = "Cloudflare account ID from the reviewed inventory."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Provide the 32-character lowercase hexadecimal account ID."
  }
}
