import { index, numeric, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { dataClass, globalForeignKey, globalTable } from '../conventions.ts';
import { instant } from '../temporal.ts';
import { person } from './people.ts';

function timestamps() {
  return {
    createdAt: dataClass('directory', instant('created_at').notNull()),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
  };
}

export const authSession = globalTable(
  'auth_session',
  {
    personId: dataClass('directory', uuid('person_id').notNull()),
    token: dataClass('sensitive', text('token').notNull()),
    expiresAt: dataClass('directory', instant('expires_at').notNull()),
    ...timestamps(),
  },
  (t) => [
    globalForeignKey({
      columns: [t.personId],
      foreignTable: person,
    }).onDelete('cascade'),
    index('auth_session_person_idx').on(t.personId),
    uniqueIndex('auth_session_token_key').on(t.token),
  ],
);

export const authVerification = globalTable(
  'auth_verification',
  {
    identifier: dataClass('personal', text('identifier').notNull()),
    /** Better Auth's hashed code and attempt count. */
    value: dataClass('sensitive', text('value').notNull()),
    expiresAt: dataClass('directory', instant('expires_at').notNull()),
    ...timestamps(),
  },
  (t) => [index('auth_verification_identifier_idx').on(t.identifier)],
);

export const authAccount = globalTable(
  'auth_account',
  {
    personId: dataClass('directory', uuid('person_id').notNull()),
    providerId: dataClass('personal', text('provider_id').notNull()),
    accountId: dataClass('personal', text('account_id').notNull()),
    ...timestamps(),
  },
  (t) => [
    globalForeignKey({ columns: [t.personId], foreignTable: person }),
    index('auth_account_person_idx').on(t.personId),
    uniqueIndex('auth_account_provider_account_key').on(
      t.providerId,
      t.accountId,
    ),
  ],
);

export const rateLimitBucket = globalTable(
  'rate_limit_bucket',
  {
    key: dataClass('personal', text('key').notNull()),
    tokens: dataClass(
      'directory',
      numeric('tokens', { precision: 12, scale: 4 }).notNull(),
    ),
    updatedAt: dataClass('directory', instant('updated_at').notNull()),
  },
  (t) => [uniqueIndex('rate_limit_bucket_key').on(t.key)],
);
