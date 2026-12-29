import { z } from 'zod';

/** Lower-case letters, digits, and single hyphens; 3–40 characters; starts and ends alphanumeric. */
export const OrgSlug = z
  .string({ error: 'Expected an org slug' })
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, {
    error: 'Invalid org slug',
  })
  .refine((slug) => !slug.includes('--'), { error: 'Invalid org slug' });
