// `person.create` (#30): a global Person, for #41's seeding and #71's bootstrap job. #115 owns
// profile edits and account deletion, in sync.ts.
import { schema, uuidv7 } from '@tactus/db';
import { ProfileFields } from '@tactus/domain';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { isUniqueViolation } from '../pg-error.ts';
import { operatorOnly } from './policies.ts';
import { profileColumns } from './profile.ts';

/** #71's unique index on the login email. */
const PERSON_EMAIL_KEY = 'person_email_key';

/**
 * Inserts a global `person` with the given profile (the email trimmed and lower-cased by
 * `ProfileFields`), no time zone or locale, and declined events shown. Emits nothing: `person` is
 * global. Throws `CommandRejected('email_taken')` once #71's `person_email_key` exists.
 */
export async function createPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ProfileFields,
): Promise<{ personId: string }> {
  const personId = uuidv7(ctx.clock);
  try {
    await tx.insert(schema.person).values({
      id: personId,
      ...profileColumns(input),
      timeZone: null,
      locale: null,
      hideDeclinedEvents: false,
    });
  } catch (error) {
    if (isUniqueViolation(error, PERSON_EMAIL_KEY)) {
      throw new CommandRejected('email_taken', { status: 409 });
    }
    throw error;
  }
  return { personId };
}

export const createPersonCommand = defineCommand({
  type: 'person.create',
  scope: 'platform',
  input: ProfileFields,
  system: ['seed.synthetic', 'job.auth.bootstrap_people'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createPerson,
});
