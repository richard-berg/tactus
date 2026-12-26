import { Client } from 'pg';
import { expect, test, vi } from 'vitest';
import { bootstrapDatabase } from './index.ts';

// The API suite has the @tactus/test-db global setup and exercises the DDL on Postgres.
const passwords = {
  app: 'synthetic-app',
  migrator: 'synthetic-migrator',
  worker: 'synthetic-worker',
};

test.each(['Bad-Name', '', 'x'.repeat(64), 'x;drop', '1db'])(
  'rejects invalid database name %j before any SQL',
  async (database) => {
    const admin = new Client();
    const query = vi.spyOn(admin, 'query');
    const result = bootstrapDatabase(admin, { database, passwords });
    await expect(result).rejects.toBeInstanceOf(RangeError);
    await expect(result).rejects.toThrow(
      new RangeError('invalid database name'),
    );
    expect(query).not.toHaveBeenCalled();
  },
);

test('a role setup error carries no password, statement or raw cause', async () => {
  const admin = new Client();
  vi.spyOn(admin, 'query').mockImplementationOnce(() => {
    throw Object.assign(new Error(passwords.worker), {
      code: '42501',
      detail: passwords.app,
    });
  });
  const failure: unknown = await bootstrapDatabase(admin, {
    database: '_valid',
    passwords,
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toMatchObject({
    message: 'database bootstrap failed',
    code: '42501',
  });
  expect(failure).not.toHaveProperty('cause');
  expect(failure).not.toHaveProperty('detail');
});
