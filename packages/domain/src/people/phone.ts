import { z } from 'zod';

/** Digits, spaces, and `+ ( ) - .`, with at least one digit. */
export const Phone = z
  .string({ error: 'Invalid phone' })
  .trim()
  .max(40, { error: 'Invalid phone' })
  .regex(/^[0-9 +().-]*[0-9][0-9 +().-]*$/, { error: 'Invalid phone' });
