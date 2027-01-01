import { FixedClock } from '@tactus/clock';
import { schema, setSessionContext, uuidv7 } from '@tactus/db';
import {
  ProfileFields,
  ProfileFieldsPatch,
  SHARED_PROFILE_FIELDS,
} from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  PERSON_LINKED,
  seedOrgs,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_REQUEST_ID,
  withNow,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import {
  CommandForbidden,
  CommandInputError,
  CommandRejected,
} from '../errors.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import { createPersonCommand, CreatePersonInput } from './persons.ts';
import { changedColumns, profileColumns } from './profile.ts';

const LOGIN = 'operator@example.test';
const CONTACT = 'contact@example.test';
const BOOTSTRAP = 'job.auth.bootstrap_people';

function operator() {
  return context({
    orgId: null,
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
  });
}

function system(purpose: string) {
  return context({
    orgId: null,
    actor: systemActor(purpose),
    source: 'system',
  });
}

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  return {
    migrator,
    pool: freshDb.appPool(),
    db: drizzle({ client: migrator, schema }),
  };
}

test('only provisioning accepts loginEmail', () => {
  const input = {
    givenName: 'Synthetic',
    email: ' Contact@Example.TEST ',
    loginEmail: ' Operator@Example.TEST ',
    emailVerified: true,
  };

  expect(CreatePersonInput.parse(input)).toEqual({
    givenName: 'Synthetic',
    email: CONTACT,
    loginEmail: LOGIN,
  });
  expect(ProfileFields.parse(input)).toEqual({
    givenName: 'Synthetic',
    email: CONTACT,
  });
  expect(SHARED_PROFILE_FIELDS).toContain('email');
  expect(SHARED_PROFILE_FIELDS).not.toContain('loginEmail');
  expect(SHARED_PROFILE_FIELDS).not.toContain('emailVerified');

  for (const loginEmail of [LOGIN, null]) {
    expect(ProfileFieldsPatch.safeParse({ loginEmail }).success).toBe(false);
    expect(
      ProfileFieldsPatch.parse({
        email: null,
        loginEmail,
        emailVerified: true,
      }),
    ).toEqual({ email: null });
  }
});

dbTest(
  'provisioning normalizes both addresses independently',
  async ({ freshDb }) => {
    const { db, pool } = await seeded(freshDb);
    const { personId } = await runCommand(
      pool,
      operator(),
      createPersonCommand,
      {
        givenName: 'Synthetic',
        email: ' Contact@Example.TEST ',
        loginEmail: ' Operator@Example.TEST ',
      },
    );

    const rows = await db
      .select()
      .from(schema.person)
      .where(eq(schema.person.id, personId));

    expect(rows).toMatchObject([
      { email: CONTACT, loginEmail: LOGIN, emailVerified: false },
    ]);
  },
);

dbTest(
  'contact matches never provision or attach a login',
  async ({ freshDb }) => {
    const { db, pool } = await seeded(freshDb);

    for (const givenName of ['First', 'Second']) {
      const { personId } = await runCommand(
        pool,
        operator(),
        createPersonCommand,
        { givenName, email: LOGIN },
      );
      const rows = await db
        .select()
        .from(schema.person)
        .where(eq(schema.person.id, personId));

      expect(rows).toMatchObject([
        { email: LOGIN, loginEmail: null, emailVerified: false },
      ]);
    }

    const byLogin = () =>
      db
        .select({ id: schema.person.id, email: schema.person.email })
        .from(schema.person)
        .where(eq(schema.person.loginEmail, LOGIN));

    expect(await byLogin()).toEqual([]);

    const { personId } = await runCommand(
      pool,
      system(BOOTSTRAP),
      createPersonCommand,
      { givenName: 'Operator', loginEmail: LOGIN },
    );

    expect(await byLogin()).toEqual([{ id: personId, email: null }]);
  },
);

dbTest(
  'duplicate normalized logins reject without exposing the address',
  async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const secret = canary('email');
    const loginEmail = `${secret}@example.test`;

    const result = await runCommand(pool, operator(), createPersonCommand, {
      givenName: 'First',
      loginEmail,
    });

    const error: unknown = await runCommand(
      pool,
      operator(),
      createPersonCommand,
      { givenName: 'Second', loginEmail: ` ${loginEmail.toUpperCase()} ` },
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(CommandRejected);
    expect(error).toMatchObject({ code: 'email_taken', status: 409 });
    expectNoCanaries(
      {
        result,
        error,
        message: error instanceof Error ? error.message : '',
        json: JSON.stringify(error),
      },
      [secret, secret.toUpperCase()],
    );
  },
);

dbTest(
  'invalid login input never echoes the submitted value',
  async ({ freshDb }) => {
    const secret = canary('email');
    const error: unknown = await runCommand(
      freshDb.appPool(),
      operator(),
      createPersonCommand,
      { givenName: 'Synthetic', loginEmail: secret },
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(CommandInputError);
    expectNoCanaries(
      {
        error,
        message: error instanceof Error ? error.message : '',
        json: JSON.stringify(error),
      },
      [secret],
    );
  },
);

dbTest(
  'only the operator and approved system purposes provision logins',
  async ({ freshDb }) => {
    const { pool, migrator } = await seeded(freshDb);
    const input = { givenName: 'Synthetic', loginEmail: LOGIN };

    for (const ctx of [
      context({ orgId: null, actor: { kind: 'anonymous' } }),
      context({
        orgId: null,
        actor: { kind: 'person', id: PERSON_LINKED },
      }),
      context({
        orgId: null,
        actor: { kind: 'service_account', id: SYNTHETIC_OPERATOR },
      }),
      system('import.commit'),
    ]) {
      await expect(
        runCommand(pool, ctx, createPersonCommand, input),
      ).rejects.toBeInstanceOf(CommandForbidden);
    }

    for (const purpose of ['seed.synthetic', BOOTSTRAP]) {
      const { personId } = await runCommand(
        pool,
        system(purpose),
        createPersonCommand,
        {
          ...input,
          loginEmail: purpose === BOOTSTRAP ? LOGIN : 'seed@example.test',
        },
      );

      const { rows } = await migrator.query<{
        actor_kind: string;
        actor_purpose: string;
      }>(
        `select actor_kind, actor_purpose from global_audit_log
       where table_name = 'person' and row_id = $1 and op = 'insert'`,
        [personId],
      );
      expect(rows).toEqual([{ actor_kind: 'system', actor_purpose: purpose }]);
    }
  },
);

for (const loginEmail of [
  'Operator@example.test',
  ' operator@example.test',
  'operator@example.test ',
  '\toperator@example.test',
  '',
]) {
  dbTest('database rejects a noncanonical login address', async ({ db }) => {
    await setSessionContext(db, {
      orgId: null,
      actor: { kind: 'anonymous' },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });

    await expect(
      drizzle({ client: db })
        .insert(schema.person)
        .values({
          id: uuidv7(new FixedClock(SYNTHETIC_NOW)),
          givenName: 'Synthetic',
          loginEmail,
          hideDeclinedEvents: false,
        }),
    ).rejects.toMatchObject({
      cause: {
        code: '23514',
        constraint: 'person_login_email_normalized_check',
      },
    });
  });
}

dbTest('database independently enforces login uniqueness', async ({ db }) => {
  await setSessionContext(db, {
    orgId: null,
    actor: { kind: 'anonymous' },
    requestId: SYNTHETIC_REQUEST_ID,
    now: SYNTHETIC_NOW,
  });

  const clock = new FixedClock(SYNTHETIC_NOW);
  const insert = () =>
    drizzle({ client: db })
      .insert(schema.person)
      .values({
        id: uuidv7(clock),
        givenName: 'Synthetic',
        loginEmail: LOGIN,
        hideDeclinedEvents: false,
      });

  await insert();
  await expect(insert()).rejects.toMatchObject({
    cause: { code: '23505', constraint: 'person_email_key' },
  });
});

dbTest(
  'a contact-only person cannot be marked login-verified',
  async ({ db }) => {
    await setSessionContext(db, {
      orgId: null,
      actor: { kind: 'anonymous' },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });

    await expect(
      drizzle({ client: db })
        .insert(schema.person)
        .values({
          id: uuidv7(new FixedClock(SYNTHETIC_NOW)),
          givenName: 'Synthetic',
          email: CONTACT,
          emailVerified: true,
          hideDeclinedEvents: false,
        }),
    ).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'person_email_verified_check' },
    });
  },
);

dbTest(
  'contact edits preserve login, verification and existing sessions',
  async ({ freshDb }) => {
    const { db, pool, migrator } = await seeded(freshDb);
    const { personId } = await runCommand(
      pool,
      operator(),
      createPersonCommand,
      { givenName: 'Synthetic', email: CONTACT, loginEmail: LOGIN },
    );

    const clock = new FixedClock(SYNTHETIC_NOW);
    const sessionId = uuidv7(clock);

    await withNow(migrator, async () => {
      await db
        .update(schema.person)
        .set({ emailVerified: true })
        .where(eq(schema.person.id, personId));

      await db.insert(schema.authSession).values({
        id: sessionId,
        personId,
        token: canary('token'),
        createdAt: SYNTHETIC_NOW,
        updatedAt: SYNTHETIC_NOW,
        expiresAt: SYNTHETIC_NOW.add({ hours: 1 }),
      });

      for (const email of ['changed@example.test', null]) {
        const [current] = await db
          .select()
          .from(schema.person)
          .where(eq(schema.person.id, personId));

        if (!current) throw new Error('Missing synthetic person');

        const patch = ProfileFieldsPatch.parse({
          email,
          loginEmail: null,
          emailVerified: false,
        });
        const changes = changedColumns(current, patch);
        expect(changes).toEqual({ email });

        await db
          .update(schema.person)
          .set(changes)
          .where(eq(schema.person.id, personId));

        const rows = await db
          .select({
            email: schema.person.email,
            loginEmail: schema.person.loginEmail,
            verified: schema.person.emailVerified,
            sessionId: schema.authSession.id,
          })
          .from(schema.person)
          .innerJoin(
            schema.authSession,
            eq(schema.authSession.personId, schema.person.id),
          )
          .where(eq(schema.person.id, personId));

        expect(rows).toEqual([
          { email, loginEmail: LOGIN, verified: true, sessionId },
        ]);
      }
    });
  },
);

test('profile patches and synchronized rows compare dates and addresses by value', () => {
  const fields = {
    givenName: 'Synthetic',
    birthday: '2000-02-29',
    address: { lines: ['1 Example Way'], country: 'US' },
  };
  const current = profileColumns(fields);
  const patch = ProfileFieldsPatch.parse(fields);
  expect(changedColumns(current, patch)).toEqual({});
  expect(changedColumns(current, profileColumns(fields))).toEqual({});
  expect(
    changedColumns(current, { birthday: undefined, address: null }),
  ).toEqual({ address: null });
  expect(changedColumns(current, { birthday: null })).toEqual({
    birthday: null,
  });
});

test('profile projection excludes authentication fields', () => {
  const input = CreatePersonInput.parse({
    givenName: 'Synthetic',
    email: CONTACT,
    loginEmail: LOGIN,
  });
  const columns = profileColumns(input);
  expect(columns.email).toBe(CONTACT);
  expect(columns).not.toHaveProperty('loginEmail');
  expect(columns).not.toHaveProperty('emailVerified');
});

dbTest('the app role cannot read credential audit copies', async ({ db }) => {
  await expect(
    db.query('select new_row from global_audit_log limit 1'),
  ).rejects.toMatchObject({ code: '42501' });
});
