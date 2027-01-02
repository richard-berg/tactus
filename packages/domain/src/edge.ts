import { z } from 'zod';
import { AppOrigin } from './app-origin.ts';

// Public wire contract only. The browser never knows the real ingest host or key.
export const SENTRY_TUNNEL = '/api/_sentry';
export const SENTRY_PLACEHOLDER_DSN = 'https://public@tunnel.invalid/0';

// The browser and tunnel must agree, including on previews with a stray DSN.
export function browserReportingEnvironment(host: string) {
  if (host === 'jointactus.com') return 'production';
  if (host === 'staging.jointactus.com') return 'staging';
  return 'local';
}

// Even a local development origin must use TLS to receive the edge credential.
export const EdgeApiOrigin = AppOrigin.refine((origin) =>
  origin.startsWith('https://'),
);

// Compare the literal header value. Visible ASCII makes every character one byte.
// Exclude commas so joined duplicate fields can never match.
export const EdgeSecret = z
  .string()
  .min(32)
  .regex(/^[!-~]+$/)
  .refine((value) => !value.includes(','));
