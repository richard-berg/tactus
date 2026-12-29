import { z } from 'zod';
import { AppOrigin } from './app-origin.ts';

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
