output "zone_id" {
  description = "Imported zone ID for future records."
  value       = cloudflare_zone.this.id
}

output "zone_name" {
  description = "Apex of the managed zone."
  value       = cloudflare_zone.this.name
}
