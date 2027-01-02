import {
  CommandRejected,
  createPersonCommand,
  defineCron,
  type CronHandler,
} from '@tactus/commands';
import { existingLoginEmails } from '@tactus/db';
import { ProfileFields } from '@tactus/domain';
import type { Pool } from 'pg';

export const authBootstrapCronName = 'auth.bootstrap_people';

/** An absent or blank allowlist disables provisioning. Invalid entries fail startup. */
export function parseBootstrapEmails(
  value: string | undefined,
): string[] | undefined {
  if (!value?.trim()) return [];

  const emails = new Set<string>();
  for (const entry of value.split(',')) {
    const parsed = ProfileFields.shape.email.unwrap().safeParse(entry);
    if (!parsed.success) return undefined;

    const email = parsed.data;
    const givenName = email.slice(0, email.indexOf('@'));
    if (!ProfileFields.shape.givenName.safeParse(givenName).success) {
      return undefined;
    }
    emails.add(email);
  }
  return [...emails];
}

export function authBootstrapCron(
  emails: readonly string[],
  pool: Pool,
): CronHandler {
  return defineCron({
    name: authBootstrapCronName,
    pattern: '*/5 * * * *',
    async handler(_args, job) {
      if (emails.length === 0) return;

      const existing = await existingLoginEmails(pool, emails);

      for (const loginEmail of emails) {
        if (existing.has(loginEmail)) continue;

        try {
          await job.run(createPersonCommand, {
            givenName: loginEmail.slice(0, loginEmail.indexOf('@')),
            loginEmail,
          });
        } catch (error) {
          // Another worker can provision the login after our lookup.
          if (
            error instanceof CommandRejected &&
            error.code === 'email_taken'
          ) {
            continue;
          }
          throw error;
        }
      }
    },
  });
}
