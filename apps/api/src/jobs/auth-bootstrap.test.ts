import { timeContext, FixedClock } from '@tactus/clock';
import {
  createPersonCommand,
  runCommand,
  type JobContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW, SYNTHETIC_REQUEST_ID } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { authBootstrapCron, parseBootstrapEmails } from './auth-bootstrap.ts';

const BOOTSTRAP = 'bootstrap@example.test';
const OPERATOR = 'operator@example.test';

test('normalizes and deduplicates the worker allowlist', () => {
  expect(parseBootstrapEmails(undefined)).toEqual([]);
  expect(parseBootstrapEmails('  ')).toEqual([]);
  expect(
    parseBootstrapEmails(
      ' Bootstrap@Example.TEST ,bootstrap@example.test, operator@example.test ',
    ),
  ).toEqual([BOOTSTRAP, OPERATOR]);
});

test('rejects malformed entries without returning the submitted value', () => {
  expect(parseBootstrapEmails('invalid')).toBeUndefined();
  expect(parseBootstrapEmails(`${OPERATOR},`)).toBeUndefined();
  expect(
    parseBootstrapEmails(`${'a'.repeat(101)}@example.test`),
  ).toBeUndefined();
});

dbTest(
  'bootstrap provisions only missing logins, preserves contact-only people and is idempotent',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const db = await freshDb.migrator();
    const clock = new FixedClock(SYNTHETIC_NOW);
    const log = createLogger({ clock, policy: redactionPolicy([]) });
    const cron = authBootstrapCron([BOOTSTRAP, OPERATOR], pool);
    const actor = systemActor(`job.${cron.name}`);

    const job: JobContext = {
      task: cron.name,
      jobId: '1',
      attempt: 1,
      maxAttempts: 3,
      orgId: null,
      requestId: SYNTHETIC_REQUEST_ID,
      source: 'system',
      initiator: actor,
      clock,
      log,
      run(command, input) {
        return runCommand(
          pool,
          {
            orgId: null,
            actor,
            requestId: SYNTHETIC_REQUEST_ID,
            source: 'system',
            ...timeContext(clock, null),
          },
          command,
          input,
        );
      },
    };

    const operator = await job.run(createPersonCommand, {
      givenName: 'Synthetic',
      familyName: 'Operator',
      loginEmail: OPERATOR,
    });
    const contact = await job.run(createPersonCommand, {
      givenName: 'Contact',
      email: BOOTSTRAP,
    });

    expect(cron.name).toBe('auth.bootstrap_people');
    expect(cron.pattern).toBe('*/5 * * * *');

    const args = { firesAt: clock.now(), backfilled: false };
    const attempts: string[] = [];
    const tracked: JobContext = {
      ...job,
      run(command, input) {
        attempts.push(command.type);
        return job.run(command, input);
      },
    };

    await cron.handler(args, tracked);
    await cron.handler(args, tracked);
    expect(attempts).toEqual(['person.create']);

    const { rows } = await db.query<{ id: string; loginEmail: string | null }>(
      `select id, given_name as "givenName", login_email as "loginEmail", email, email_verified as "emailVerified" from person`,
    );

    expect(rows).toHaveLength(3);
    expect(rows).toContainEqual({
      id: operator.personId,
      givenName: 'Synthetic',
      loginEmail: OPERATOR,
      email: null,
      emailVerified: false,
    });
    expect(rows).toContainEqual({
      id: contact.personId,
      givenName: 'Contact',
      loginEmail: null,
      email: BOOTSTRAP,
      emailVerified: false,
    });

    const created = rows.find((row) => row.loginEmail === BOOTSTRAP);
    if (!created) throw new Error('Missing bootstrap person');

    expect(created).toMatchObject({
      givenName: 'bootstrap',
      email: null,
      emailVerified: false,
    });

    expect(
      (
        await db.query(
          `select table_name as "tableName", op, actor_kind as "actorKind", actor_purpose as "actorPurpose" from global_audit_log where row_id=$1`,
          [created.id],
        )
      ).rows,
    ).toEqual([
      {
        tableName: 'person',
        op: 'insert',
        actorKind: 'system',
        actorPurpose: 'job.auth.bootstrap_people',
      },
    ]);

    // Force a competing insert between the lookup and the command.
    const race = authBootstrapCron(
      ['race@example.test', 'next@example.test'],
      pool,
    );
    let competing = true;
    await race.handler(args, {
      ...job,
      async run(command, input) {
        if (competing) {
          competing = false;
          await job.run(command, input);
        }
        return job.run(command, input);
      },
    });

    const { rows: afterRace } = await db.query(
      `select login_email as "loginEmail" from person`,
    );
    expect(afterRace).toHaveLength(5);
    expect(afterRace).toContainEqual({ loginEmail: 'race@example.test' });
    expect(afterRace).toContainEqual({ loginEmail: 'next@example.test' });
  },
);
