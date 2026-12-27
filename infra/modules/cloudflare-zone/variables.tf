variable "account_id" {
  description = "Cloudflare account holding the existing jointactus.com zone."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Provide the 32-character lowercase hexadecimal account ID."
  }
}
