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

import type { z } from 'zod';

export const CreatePersonInput = ProfileFields.extend({
  loginEmail: ProfileFields.shape.email,
});
export type CreatePersonInput = z.infer<typeof CreatePersonInput>;

/** Unique index on person.login_email. */
const PERSON_EMAIL_KEY = 'person_email_key';

/** Creates a global person, optionally provisioning an unverified login. */
export async function createPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreatePersonInput,
): Promise<{ personId: string }> {
  const personId = uuidv7(ctx.clock);
  // Transaction-level callers can invoke this handler directly.
  const loginEmail =
    CreatePersonInput.shape.loginEmail.parse(input.loginEmail) ?? null;

  try {
    await tx.insert(schema.person).values({
      id: personId,
      ...profileColumns(input),
      loginEmail,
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
  input: CreatePersonInput,
  system: ['seed.synthetic', 'job.auth.bootstrap_people'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createPerson,
});
