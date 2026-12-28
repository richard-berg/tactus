import { dbTest } from '@tactus/test-db';
import { expect } from 'vitest';
import { CommandForbidden, CommandInputError } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import { consumeRateLimitCommand } from './index.ts';

dbTest(
  'rate_limit.consume accepts only anonymous platform bookkeeping and pseudonymous keys',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const input = {
      key: 'test:' + 'a'.repeat(64),
      capacity: 1,
      cost: 1,
      refillPerHour: 1,
    };
    const anonymous = context({ actor: { kind: 'anonymous' } });
    expect(commands).toContain(consumeRateLimitCommand);
    await expect(
      runCommand(pool, context(), consumeRateLimitCommand, input),
    ).rejects.toBeInstanceOf(CommandForbidden);
    await expect(
      runCommand(pool, anonymous, consumeRateLimitCommand, {
        ...input,
        key: 'operator@example.test',
      }),
    ).rejects.toBeInstanceOf(CommandInputError);
    await expect(
      runCommand(pool, anonymous, consumeRateLimitCommand, input),
    ).resolves.toMatchObject({ allowed: true, remaining: 0 });
    await expect(
      runCommand(pool, anonymous, consumeRateLimitCommand, input),
    ).resolves.toMatchObject({ allowed: false, retryAfterSeconds: 3600 });
    const db = await freshDb.migrator();
    expect(
      (await db.query('select tokens from rate_limit_bucket')).rows,
    ).toEqual([{ tokens: '0.0000' }]);
    expect((await db.query('select id from domain_event')).rows).toEqual([]);
  },
);
