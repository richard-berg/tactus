import { getTableColumns } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { expect, test } from 'vitest';
import {
  checkSchema,
  dataClassOf,
  sensitiveColumns,
  tableKind,
} from './conventions.ts';
import {
  authAccount,
  authPasskey,
  authSession,
  authVerification,
  rateLimitBucket,
  person,
} from './schema/index.ts';

const auth = {
  authAccount,
  authPasskey,
  authSession,
  authVerification,
  rateLimitBucket,
};

function classes(table: PgTable) {
  return Object.fromEntries(
    Object.values(getTableColumns(table)).map((column) => [
      column.name,
      dataClassOf(column),
    ]),
  );
}

test('auth tables are global and follow the schema conventions', () => {
  expect(checkSchema({ ...auth, person })).toEqual([]);

  for (const table of Object.values(auth)) {
    expect(tableKind(table)).toBe('global');
    expect(
      getTableConfig(table)
        .columns.filter((c) => !c.notNull)
        .map((c) => c.name),
    ).toEqual(table === authPasskey ? ['name', 'transports', 'aaguid'] : []);
  }
});

test('auth stores only the specified fields and data classes', () => {
  const common = {
    id: 'directory',
    created_at: 'directory',
    updated_at: 'directory',
  };

  expect(classes(authPasskey)).toEqual({
    id: 'directory',
    person_id: 'directory',
    name: 'personal',
    credential_id: 'directory',
    public_key: 'directory',
    counter: 'directory',
    device_type: 'directory',
    backed_up: 'directory',
    transports: 'directory',
    aaguid: 'directory',
    created_at: 'directory',
  });
  expect(classes(authSession)).toEqual({
    ...common,
    person_id: 'directory',
    token: 'sensitive',
    expires_at: 'directory',
  });
  expect(classes(authVerification)).toEqual({
    ...common,
    identifier: 'personal',
    value: 'sensitive',
    expires_at: 'directory',
  });
  expect(classes(authAccount)).toEqual({
    ...common,
    person_id: 'directory',
    provider_id: 'personal',
    account_id: 'personal',
  });
  expect(classes(rateLimitBucket)).toEqual({
    id: 'directory',
    key: 'personal',
    tokens: 'directory',
    updated_at: 'directory',
  });
  expect(classes(person)).toMatchObject({
    email: 'personal',
    login_email: 'personal',
    email_verified: 'personal',
  });
  expect(person.loginEmail.notNull).toBe(false);
  expect(person.emailVerified.notNull).toBe(true);
  expect(person.emailVerified.default).toBe(false);
});

test('invariant 10: credential columns enter the redaction registry', () => {
  expect(sensitiveColumns(auth)).toEqual([
    { table: 'auth_session', key: 'token', name: 'token' },
    { table: 'auth_verification', key: 'value', name: 'value' },
  ]);
});

test('sessions cascade on person deletion and account links reference person', () => {
  for (const table of [authSession, authAccount, authPasskey]) {
    const { foreignKeys } = getTableConfig(table);
    expect(foreignKeys).toHaveLength(1);
    const reference = foreignKeys[0]?.reference();
    expect(reference?.foreignTable).toBe(person);
    expect(reference?.columns.map((c) => c.name)).toEqual(['person_id']);
    expect(reference?.foreignColumns.map((c) => c.name)).toEqual(['id']);
  }
  expect(getTableConfig(authPasskey).foreignKeys[0]?.onDelete).toBe('cascade');
  expect(getTableConfig(authSession).foreignKeys[0]?.onDelete).toBe('cascade');
});
