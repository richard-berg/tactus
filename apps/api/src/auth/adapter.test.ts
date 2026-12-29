import * as database from '@tactus/db';
import { authStore, encodeInstant, uuidv7 } from '@tactus/db';
import { decodeMime } from '@tactus/mail/testing';
import { canary } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { SYNTHETIC_NOW, withNow } from '@tactus/test-db/fixtures';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import type { RequestContext } from '../context.ts';
import { jsonPost, mountFixtures, setupWithDb } from '../fixtures/app.ts';
import { createAuth } from './auth.ts';
import { authClient, withAuthScope } from './scope.ts';

const OPERATOR = '01920000-0000-7000-8000-000000007101';
const MEMBER = '01920000-0000-7000-8000-000000007102';
const LOGIN = 'operator@example.test';
const OTHER = 'member@example.test';
const DENIED = /^auth database operation failed$/;
const OUTSIDE = /^auth database call outside a request scope$/;

function byId(id: string) {
  return [{ field: 'id', value: id }];
}

async function fixture(freshDb: FreshDb) {
  const f = setupWithDb(freshDb);
  const db = await freshDb.migrator();
  const auth = createAuth(f.deps);
  const adapter = (await auth.$context).adapter;
  const operatorLink = uuidv7(f.clock);
  const memberLink = uuidv7(f.clock);

  await withNow(db, async () => {
    await db.query(
      `insert into person
         (id, given_name, family_name, login_email, email, hide_declined_events)
       values
         ($1, 'Synthetic', 'Operator', $2, $3, false),
         ($4, 'Synthetic', 'Member', $5, null, false)`,
      [OPERATOR, LOGIN, 'contact@example.test', MEMBER, OTHER],
    );

    await db.query(
      `insert into auth_account
         (id, person_id, provider_id, account_id, created_at, updated_at)
       values
         ($1, $2, 'synthetic', $3, $7, $7),
         ($4, $5, 'synthetic', $6, $7, $7)`,
      [
        operatorLink,
        OPERATOR,
        operatorLink,
        memberLink,
        MEMBER,
        memberLink,
        encodeInstant(SYNTHETIC_NOW),
      ],
    );
  });

  function context() {
    return { wallClock: f.clock, requestId: uuidv7(f.clock) };
  }

  // Each rejected operation marks its transaction as failed.
  // Give every assertion a fresh scope so earlier denials cannot mask it.
  async function denied(
    operation: () => Promise<unknown>,
    actor: Parameters<typeof withAuthScope>[2] = { kind: 'anonymous' },
  ) {
    await expect(
      withAuthScope(f.deps, context(), actor, operation),
    ).rejects.toThrow(DENIED);
  }

  async function links() {
    const { rows } = await db.query<{ id: string; person_id: string }>(
      `select id, person_id from auth_account
       where person_id in ($1, $2) order by person_id`,
      [OPERATOR, MEMBER],
    );
    return rows;
  }

  async function expectRolledBack(requestId: string) {
    const sessions = await db.query<{ id: string }>(
      'select id from auth_session where person_id = $1',
      [OPERATOR],
    );
    expect(sessions.rows).toEqual([]);

    const audits = await db.query<{ row_id: string }>(
      'select row_id from global_audit_log where request_id = $1',
      [requestId],
    );
    expect(audits.rows).toEqual([]);
  }

  return {
    ...f,
    db,
    auth,
    adapter,
    operatorLink,
    memberLink,
    context,
    denied,
    links,
    expectRolledBack,
  };
}

dbTest(
  'the adapter rejects calls outside a request scope',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const read = () =>
      f.adapter.findOne({ model: 'user', where: byId(OPERATOR) });

    await expect(read()).rejects.toThrow(OUTSIDE);
    await expect(
      f.adapter.delete({ model: 'account', where: byId(f.operatorLink) }),
    ).rejects.toThrow(OUTSIDE);

    await withAuthScope(
      f.deps,
      f.context(),
      { kind: 'anonymous' },
      async () => {
        expect(await read()).toMatchObject({ id: OPERATOR, email: LOGIN });
      },
    );

    await expect(read()).rejects.toThrow(OUTSIDE);
  },
);

dbTest(
  'a request scope alone cannot read, register or change passkeys',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const model = 'passkey';
    const where = byId(f.operatorLink);
    const actor = { kind: 'person', personId: OPERATOR } as const;
    await f.denied(() =>
      f.adapter.findOne({
        model,
        where: [{ field: 'credentialID', value: 'synthetic' }],
      }),
    );
    await f.denied(
      () =>
        f.adapter.findMany({
          model,
          where: [{ field: 'userId', value: OPERATOR }],
        }),
      actor,
    );
    await f.denied(
      () =>
        f.adapter.create({
          model,
          data: { userId: OPERATOR, credentialID: 'synthetic' },
        }),
      actor,
    );
    await f.denied(() =>
      f.adapter.update({ model, where, update: { counter: 1 } }),
    );
    await f.denied(() => f.adapter.delete({ model, where }), actor);
  },
);

dbTest('the adapter rejects an unmapped model', async ({ freshDb }) => {
  const f = await fixture(freshDb);

  // The public guard sanitizes the underlying unmapped-model error.
  await f.denied(() =>
    f.adapter.findOne({ model: 'unmapped', where: byId(OPERATOR) }),
  );
});

dbTest(
  'the adapter rejects person creation and deletion',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);

    await f.denied(() =>
      f.adapter.create({
        model: 'user',
        data: {
          name: 'Synthetic Stranger',
          email: 'stranger@example.test',
          emailVerified: false,
        },
      }),
    );

    await f.denied(() =>
      f.adapter.delete({ model: 'user', where: byId(OPERATOR) }),
    );

    await f.denied(() =>
      f.adapter.deleteMany({ model: 'user', where: byId(OPERATOR) }),
    );

    const { rows } = await f.db.query<{ id: string }>(
      'select id from person order by id',
    );
    expect(rows).toEqual([{ id: OPERATOR }, { id: MEMBER }]);
  },
);

dbTest(
  'the adapter rejects login, contact, name and mixed person updates',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const changed = 'changed@example.test';

    const patches: Record<string, unknown>[] = [
      { email: changed },
      { loginEmail: changed },
      { login_email: changed },
      { contactEmail: changed },
      { name: 'Changed' },
      { givenName: 'Changed' },
      { familyName: 'Changed' },
      { preferredName: 'Changed' },
      { given_name: 'Changed' },
      { family_name: 'Changed' },
      { preferred_name: 'Changed' },
      { emailVerified: true, email: changed },
      { emailVerified: true, loginEmail: changed },
      { emailVerified: true, givenName: 'Changed' },
    ];

    for (const update of patches) {
      await f.denied(() =>
        f.adapter.update({ model: 'user', where: byId(OPERATOR), update }),
      );
    }

    await f.denied(() =>
      f.adapter.updateMany({
        model: 'user',
        where: byId(OPERATOR),
        update: { email: changed },
      }),
    );

    const { rows } = await f.db.query<{
      login_email: string;
      email: string;
      given_name: string;
      family_name: string;
      preferred_name: string | null;
      email_verified: boolean;
    }>(
      `select login_email, email, given_name, family_name,
              preferred_name, email_verified
       from person where id = $1`,
      [OPERATOR],
    );
    expect(rows).toEqual([
      {
        login_email: LOGIN,
        email: 'contact@example.test',
        given_name: 'Synthetic',
        family_name: 'Operator',
        preferred_name: null,
        email_verified: false,
      },
    ]);
  },
);

dbTest(
  'the adapter rejects verification changes outside first verification',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);

    for (const emailVerified of [true, false]) {
      await f.denied(() =>
        f.adapter.update({
          model: 'user',
          where: byId(OPERATOR),
          update: { emailVerified },
        }),
      );
    }

    const { rows } = await f.db.query<{ email_verified: boolean }>(
      'select email_verified from person where id = $1',
      [OPERATOR],
    );
    expect(rows).toEqual([{ email_verified: false }]);
  },
);

dbTest(
  'the adapter rejects account creation and modification',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const before = await f.links();

    await f.denied(() =>
      f.adapter.create({
        model: 'account',
        data: {
          userId: OPERATOR,
          providerId: 'synthetic',
          accountId: uuidv7(f.clock),
        },
      }),
    );

    await f.denied(() =>
      f.adapter.update({
        model: 'account',
        where: byId(f.operatorLink),
        update: { providerId: 'changed' },
      }),
    );

    await f.denied(() =>
      f.adapter.update({
        model: 'account',
        where: byId(f.operatorLink),
        update: { userId: MEMBER },
      }),
    );

    await f.denied(() =>
      f.adapter.updateMany({
        model: 'account',
        where: [{ field: 'userId', value: OPERATOR }],
        update: { accountId: uuidv7(f.clock) },
      }),
    );

    expect(await f.links()).toEqual(before);

    const { rows } = await f.db.query<{
      provider_id: string;
      account_id: string;
    }>('select provider_id, account_id from auth_account where id = $1', [
      f.operatorLink,
    ]);
    expect(rows).toEqual([
      { provider_id: 'synthetic', account_id: f.operatorLink },
    ]);
  },
);

dbTest(
  'the adapter rejects account deletion outside first verification, including another person’s row ID',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const before = await f.links();

    expect(before).toEqual([
      { id: f.operatorLink, person_id: OPERATOR },
      { id: f.memberLink, person_id: MEMBER },
    ]);

    await f.denied(() =>
      f.adapter.delete({ model: 'account', where: byId(f.operatorLink) }),
    );

    await f.denied(
      () => f.adapter.delete({ model: 'account', where: byId(f.memberLink) }),
      { kind: 'person', personId: OPERATOR },
    );

    await f.denied(() =>
      f.adapter.delete({
        model: 'account',
        where: [{ field: 'userId', value: OPERATOR }],
      }),
    );

    await f.denied(() =>
      f.adapter.deleteMany({
        model: 'account',
        where: [{ field: 'userId', value: MEMBER }],
      }),
    );

    await f.denied(() => f.adapter.deleteMany({ model: 'account', where: [] }));

    expect(await f.links()).toEqual(before);
  },
);

dbTest(
  'first-verification cleanup rejects another person’s account ID and rolls back the preceding deletion',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const before = await f.links();

    const contexts: RequestContext[] = [];
    mountFixtures(f.app, {
      onContext(ctx) {
        contexts.push(ctx);
      },
    });
    const response = await f.app.request(
      jsonPost('/api/v1/auth/email-code', { email: LOGIN }),
    );
    expect(response.status).toBe(202);

    const message = f.mail.sent[0];
    if (!message) throw new Error('missing code email');
    const mime = await decodeMime(message.raw);
    const code = z
      .string()
      .regex(/^\d{6}$/)
      .parse(mime.text.match(/\b\d{6}\b/)?.[0]);

    const contextResponse = await f.app.request('/api/v1/fixtures/context');
    expect(contextResponse.status).toBe(200);
    const ctx = contexts[0];
    if (!ctx) throw new Error('missing request context');

    const realStore = database.authStore;
    let deletedOwnLink = false;
    let attemptedForeignDelete = false;
    let foreignError: unknown;

    // Enter the real cleanup window after the operator's link has been
    // deleted, while the adapter still holds the verified person's links.
    const injected = vi
      .spyOn(database, 'authStore')
      .mockImplementation((rows) => {
        const store = realStore(rows);
        return {
          ...store,
          async deleteAccount(personId, id) {
            const deleted = await store.deleteAccount(personId, id);
            if (
              personId === OPERATOR &&
              id === f.operatorLink &&
              deleted.length === 1 &&
              deleted[0]?.id === f.operatorLink
            ) {
              deletedOwnLink = true;
              attemptedForeignDelete = true;
              try {
                await f.adapter.delete({
                  model: 'account',
                  where: byId(f.memberLink),
                });
              } catch (error) {
                foreignError = error;
                throw error;
              }
            }
            return deleted;
          },
        };
      });

    try {
      await expect(f.auth.verifyCode(ctx, LOGIN, code)).rejects.toThrow();
    } finally {
      injected.mockRestore();
    }

    expect(deletedOwnLink).toBe(true);
    expect(attemptedForeignDelete).toBe(true);
    expect(foreignError).toBeInstanceOf(Error);
    expect(foreignError).toMatchObject({
      message: 'auth database operation failed',
    });

    expect(await f.links()).toEqual(before);
    await f.expectRolledBack(ctx.requestId);

    const { rows } = await f.db.query<{ email_verified: boolean }>(
      'select email_verified from person where id = $1',
      [OPERATOR],
    );
    expect(rows).toEqual([{ email_verified: false }]);
  },
);

dbTest(
  'a failure inside withAuthScope rolls back the session and its audit row',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const ctx = f.context();
    const id = uuidv7(f.clock);
    const token = canary('rollback-session');
    const failure = new Error('synthetic transaction failure');

    await expect(
      withAuthScope(f.deps, ctx, { kind: 'anonymous' }, async () => {
        const store = authStore(authClient().rows);
        expect((await store.verifyPerson(OPERATOR, LOGIN))?.emailVerified).toBe(
          true,
        );
        const inserted = await store.createSession({
          id,
          personId: OPERATOR,
          token,
          createdAt: SYNTHETIC_NOW,
          updatedAt: SYNTHETIC_NOW,
          expiresAt: SYNTHETIC_NOW.add({ hours: 24 }),
        });
        expect(inserted?.id).toBe(id);

        const visible = await f.adapter.findOne({
          model: 'session',
          where: [{ field: 'token', value: token }],
        });
        expect(visible).toMatchObject({ id, userId: OPERATOR });

        throw failure;
      }),
    ).rejects.toBe(failure);

    await f.expectRolledBack(ctx.requestId);
  },
);

dbTest(
  'a caught adapter denial still prevents the enclosing transaction from committing',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const ctx = f.context();
    const id = uuidv7(f.clock);
    const before = await f.links();

    await expect(
      withAuthScope(f.deps, ctx, { kind: 'anonymous' }, async () => {
        const inserted = await authStore(authClient().rows).createSession({
          id,
          personId: OPERATOR,
          token: canary('caught-denial-session'),
          createdAt: SYNTHETIC_NOW,
          updatedAt: SYNTHETIC_NOW,
          expiresAt: SYNTHETIC_NOW.add({ hours: 24 }),
        });
        expect(inserted?.id).toBe(id);

        await expect(
          f.adapter.delete({
            model: 'account',
            where: byId(f.memberLink),
          }),
        ).rejects.toThrow(DENIED);
      }),
    ).rejects.toThrow(/^auth transaction failed$/);

    await f.expectRolledBack(ctx.requestId);
    expect(await f.links()).toEqual(before);
  },
);
