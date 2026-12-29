export const CAPTURED_MAIL_ORIGINS = [
  'report',
  'reminder',
  'list',
  'notification',
] as const;
export type CapturedMailOrigin = (typeof CAPTURED_MAIL_ORIGINS)[number];

export const CAPTURED_MAIL_REASONS = ['not_allowlisted', 'replay'] as const;
export type CapturedMailReason = (typeof CAPTURED_MAIL_REASONS)[number];

export const MAIL_ALLOWLIST_LIMIT = 50;

/** Exact address matching only. Preserve plus tags and domain labels. */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}
