// Account linking, shared-profile sync, and account deletion (#115), run through runCommand() as
// tactus_app after seedOrgs(): invariants 12 and 47.
import { schema, setSessionContext, type Actor } from '@tactus/db';
import type { DomainEvent } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedOrgs,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import { CommandForbidden, CommandRejected } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  clearOverrideCommand,
  deletePersonCommand,
  linkOrgPersonCommand,
  setSharingCommand,
  updateOrgPersonCommand,
  updateProfileCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const LINKED: Actor = { kind: 'person', id: PERSON_LINKED };
const UNLINKED: Actor = { kind: 'person', id: PERSON_UNLINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const [A_LIN, A_ALTO, A_TENOR] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
];
const [B_LIN] = ORG_B_PEOPLE.map((p) => p.id) as [string];

const platform = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: null, actor });
const inOrg = (orgId = ORG_A, actor: Actor = OPERATOR): CommandContext =>
  context({ orgId, actor });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  return { migrator, pool: freshDb.appPool() };
}

const run = (
  pool: Pool,
  command: unknown,
  input: unknown,
  ctx: CommandContext,
) => runCommand(pool, ctx, command as CommandDefinition, input);

const orgPersonOf = (migrator: Client, orgId: string, orgPersonId: string) =>
  asTenant(migrator, orgId, async () => {
    const [row] = await drizzle({ client: migrator })
      .select()
      .from(schema.orgPerson)
      .where(eq(schema.orgPerson.id, orgPersonId));
    return row;
  });

const setOrgPerson = (
  migrator: Client,
  orgId: string,
  orgPersonId: string,
  set: Partial<typeof schema.orgPerson.$inferInsert>,
) =>
  asTenant(migrator, orgId, () =>
    drizzle({ client: migrator })
      .update(schema.orgPerson)
      .set(set)
      .where(eq(schema.orgPerson.id, orgPersonId)),
  );

const eventsOf = (migrator: Client, orgId: string) =>
  asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query<{
      type: string;
      payload: Record<string, unknown>;
      xact_id: string;
    }>(
      `select type, payload, xact_id::text from domain_event
       order by domain_event.xact_id, domain_event.seq`,
    );
    return rows;
  });

const auditOf = (migrator: Client, orgId: string) =>
  asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query<{
      org_id: string;
      op: string;
      row_id: string;
      xact_id: string;
    }>(
      `select org_id, op, row_id, xact_id::text from audit_log
       where table_name = 'org_person' order by audit_log.xact_id, audit_log.xact_seq`,
    );
    return rows;
  });

const personOf = async (migrator: Client, personId: string) => {
  const [row] = await drizzle({ client: migrator })
    .select()
    .from(schema.person)
    .where(eq(schema.person.id, personId));
  return row;
};

const linksOf = async (migrator: Client, personId: string) => {
  const { rows } = await migrator.query<{ linked_org_id: string }>(
    'select linked_org_id from person_org_link where person_id = $1 order by 1',
    [personId],
  );
  return rows.map((r) => r.linked_org_id);
};

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

// Start the second command after the first has written, then hold the first
// transaction open until Postgres confirms the second is blocked on it.
function concurrentWrites<I, O, T>(
  pool: Pool,
  ctx: CommandContext,
  first: CommandDefinition<string, I, O, DomainEvent>,
  input: I,
  second: () => Promise<T>,
) {
  const written = Promise.withResolvers<undefined>();
  const holdFirst = defineCommand({
    ...first,
    async handler(tx, ctx, patch) {
      const result = await first.handler(tx, ctx, patch);
      written.resolve(undefined);
      const waiters = async () => {
        const { rows } = await tx.execute(sql`
          select 1 from pg_locks
          where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
        `);
        return rows;
      };
      await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
      return result;
    },
  });
  return {
    firstWrite: runCommand(pool, ctx, holdFirst, input),
    edit: written.promise.then(second),
  };
}

test('the registry lists every #115 command', () => {
  expect(commands).toEqual(
    expect.arrayContaining([
      linkOrgPersonCommand,
      setSharingCommand,
      clearOverrideCommand,
      updateProfileCommand,
      deletePersonCommand,
    ]),
  );
  expect(linkOrgPersonCommand.system).toEqual(['seed.synthetic']);
  for (const command of [
    setSharingCommand,
    clearOverrideCommand,
    updateProfileCommand,
    deletePersonCommand,
  ]) {
    expect(command.system).toEqual([]);
  }
});

describe('org_person.link', () => {
  dbTest(
    "copies the person's shared fields, leaves the rest, adds the link, and emits org_person.linked",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await run(
        pool,
        linkOrgPersonCommand,
        {
          orgPersonId: A_ALTO,
          personId: PERSON_UNLINKED,
          sharedFields: ['email', 'name'],
        },
        inOrg(),
      );
      expect(await orgPersonOf(migrator, ORG_A, A_ALTO)).toEqual(
        expect.objectContaining({
          personId: PERSON_UNLINKED,
          sharedFields: ['name', 'email'],
          givenName: 'Una',
          familyName: 'Unlinked',
          preferredName: null,
          email: 'unlinked@example.test',
          // Not shared: the org's values stay.
          pronouns: 'she/her',
          phone: '555-0111',
          bio: 'A synthetic alto.',
        }),
      );
      expect(await linksOf(migrator, PERSON_UNLINKED)).toEqual([ORG_A]);
      expect((await eventsOf(migrator, ORG_A)).map((e) => e.payload)).toEqual([
        {
          orgPersonId: A_ALTO,
          personId: PERSON_UNLINKED,
          sharedFields: ['name', 'email'],
        },
      ]);
    },
  );

  dbTest(
    "keeps the org's value of an overridden field; seed.synthetic may link",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // The tenor's phone is overridden.
      await run(
        pool,
        linkOrgPersonCommand,
        {
          orgPersonId: A_TENOR,
          personId: PERSON_UNLINKED,
          sharedFields: ['name', 'phone'],
        },
        context({
          orgId: ORG_A,
          actor: systemActor('seed.synthetic'),
          source: 'system',
        }),
      );
      expect(await orgPersonOf(migrator, ORG_A, A_TENOR)).toEqual(
        expect.objectContaining({
          givenName: 'Una',
          phone: '555-0112',
          overriddenFields: ['phone'],
        }),
      );
    },
  );

  dbTest(
    'a link waiting on a profile edit copies the committed value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const email = 'updated@example.test';
      const { firstWrite, edit } = concurrentWrites(
        pool,
        platform(UNLINKED),
        updateProfileCommand,
        { personId: PERSON_UNLINKED, patch: { email } },
        () =>
          run(
            pool,
            linkOrgPersonCommand,
            {
              orgPersonId: A_ALTO,
              personId: PERSON_UNLINKED,
              sharedFields: ['email'],
            },
            inOrg(),
          ),
      );
      await Promise.all([firstWrite, edit]);
      expect(await orgPersonOf(migrator, ORG_A, A_ALTO)).toMatchObject({
        personId: PERSON_UNLINKED,
        email,
      });
      expect(await eventsOf(migrator, ORG_A)).toMatchObject([
        { type: 'org_person.linked' },
      ]);
    },
  );

  dbTest(
    'a concurrent link to another account cannot replace the first link',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const input = {
        orgPersonId: A_ALTO,
        personId: PERSON_UNLINKED,
        sharedFields: ['email' as const],
      };
      const { firstWrite, edit } = concurrentWrites(
        pool,
        inOrg(),
        linkOrgPersonCommand,
        input,
        () =>
          run(
            pool,
            linkOrgPersonCommand,
            { ...input, personId: SYNTHETIC_OPERATOR },
            inOrg(),
          ),
      );
      await Promise.all([
        expect(firstWrite).resolves.toBeUndefined(),
        expect(edit).rejects.toMatchObject({
          code: 'already_linked',
          status: 409,
        }),
      ]);
      expect(await orgPersonOf(migrator, ORG_A, A_ALTO)).toMatchObject({
        personId: PERSON_UNLINKED,
        email: 'unlinked@example.test',
      });
      expect(await linksOf(migrator, PERSON_UNLINKED)).toEqual([ORG_A]);
      expect(await linksOf(migrator, SYNTHETIC_OPERATOR)).toEqual([]);
      expect(await eventsOf(migrator, ORG_A)).toMatchObject([
        { type: 'org_person.linked', payload: input },
      ]);
    },
  );

  dbTest(
    'an OrgPerson with an account, or a person already linked in the org, is already_linked; others are forbidden',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      for (const input of [
        { orgPersonId: A_LIN, personId: PERSON_UNLINKED, sharedFields: [] },
        { orgPersonId: A_ALTO, personId: PERSON_LINKED, sharedFields: [] },
      ]) {
        const error = await rejection(
          run(pool, linkOrgPersonCommand, input, inOrg()),
        );
        expect({ code: error.code, status: error.status }).toEqual({
          code: 'already_linked',
          status: 409,
        });
      }
      await expect(
        run(
          pool,
          linkOrgPersonCommand,
          { orgPersonId: A_ALTO, personId: PERSON_UNLINKED, sharedFields: [] },
          inOrg(ORG_A, LINKED),
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
    },
  );
});

describe('person.update_profile (invariant 47)', () => {
  const update = (pool: Pool, input: object, actor: Actor = LINKED) =>
    run(
      pool,
      updateProfileCommand,
      { personId: PERSON_LINKED, ...input },
      platform(actor),
    );

  dbTest(
    "updates each org's shared, non-overridden copy, with one event per org, in one transaction",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      // Org A's copy of the email is overridden.
      await setOrgPerson(migrator, ORG_A, A_LIN, {
        overriddenFields: ['email'],
      });
      await update(pool, {
        patch: { givenName: 'Lindsey', email: 'new@example.test' },
        timeZone: 'Europe/Paris',
      });
      expect(await personOf(migrator, PERSON_LINKED)).toEqual(
        expect.objectContaining({
          givenName: 'Lindsey',
          email: 'new@example.test',
          timeZone: 'Europe/Paris',
        }),
      );
      expect(await orgPersonOf(migrator, ORG_A, A_LIN)).toEqual(
        expect.objectContaining({
          givenName: 'Lindsey',
          email: 'linked@example.test',
        }),
      );
      // Org B shares only the name.
      expect(await orgPersonOf(migrator, ORG_B, B_LIN)).toEqual(
        expect.objectContaining({ givenName: 'Lindsey' }),
      );
      const [a] = await eventsOf(migrator, ORG_A);
      const [b] = await eventsOf(migrator, ORG_B);
      expect(a?.payload).toEqual({ orgPersonId: A_LIN, changed: ['name'] });
      expect(b?.payload).toEqual({ orgPersonId: B_LIN, changed: ['name'] });
      expect(a?.xact_id).toBe(b?.xact_id);
      const auditA = (await auditOf(migrator, ORG_A)).filter(
        (r) => r.xact_id === a?.xact_id,
      );
      const auditB = (await auditOf(migrator, ORG_B)).filter(
        (r) => r.xact_id === a?.xact_id,
      );
      expect(auditA).toEqual([
        expect.objectContaining({ org_id: ORG_A, op: 'update', row_id: A_LIN }),
      ]);
      expect(auditB).toEqual([
        expect.objectContaining({ org_id: ORG_B, op: 'update', row_id: B_LIN }),
      ]);
      const { rows: global } = await migrator.query<{ xact_id: string }>(
        `select xact_id::text from global_audit_log
         where table_name = 'person' and row_id = $1 and op = 'update'`,
        [PERSON_LINKED],
      );
      expect(global.map((r) => r.xact_id)).toEqual([a?.xact_id]);
    },
  );

  for (const unshare of [true, false]) {
    dbTest(
      unshare
        ? 'a profile edit waiting on an unshare keeps the last shared email'
        : 'a profile edit waiting on an admin override keeps the local email',
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const localEdit = {
          orgPersonId: A_LIN,
          patch: { email: 'local@example.test' },
        };
        const editEmail = () =>
          update(pool, { patch: { email: 'new@example.test' } });
        const { firstWrite, edit } = unshare
          ? concurrentWrites(
              pool,
              inOrg(ORG_A, LINKED),
              setSharingCommand,
              { orgPersonId: A_LIN, sharedFields: ['name'] },
              editEmail,
            )
          : concurrentWrites(
              pool,
              inOrg(),
              updateOrgPersonCommand,
              localEdit,
              editEmail,
            );
        const [, result] = await Promise.all([firstWrite, edit]);
        expect(result).toEqual({ changed: ['email'], synced: 0 });
        expect((await personOf(migrator, PERSON_LINKED))?.email).toBe(
          'new@example.test',
        );
        expect(await orgPersonOf(migrator, ORG_A, A_LIN)).toMatchObject({
          email: unshare ? 'linked@example.test' : localEdit.patch.email,
          sharedFields: unshare ? ['name'] : ['name', 'email'],
          overriddenFields: unshare ? [] : ['email'],
        });
        expect(await eventsOf(migrator, ORG_A)).toMatchObject([
          unshare
            ? {
                type: 'org_person.sharing_changed',
                payload: {
                  orgPersonId: A_LIN,
                  shared: [],
                  unshared: ['email'],
                },
              }
            : {
                type: 'org_person.updated',
                payload: { orgPersonId: A_LIN, changed: ['email'] },
              },
        ]);
        expect(await eventsOf(migrator, ORG_B)).toEqual([]);
      },
    );
  }

  dbTest(
    'a waiting duplicate profile edit writes and emits only once across both calls',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const patch = { email: 'updated@example.test' };
      const { firstWrite, edit } = concurrentWrites(
        pool,
        platform(LINKED),
        updateProfileCommand,
        { personId: PERSON_LINKED, patch },
        () => update(pool, { patch }),
      );
      expect(await Promise.all([firstWrite, edit])).toEqual([
        { changed: ['email'], synced: 1 },
        { changed: [], synced: 0 },
      ]);
      const { rows } = await migrator.query(
        `select 1 from global_audit_log
         where table_name = 'person' and row_id = $1 and op = 'update'`,
        [PERSON_LINKED],
      );
      expect(rows).toHaveLength(1);
      expect(await eventsOf(migrator, ORG_A)).toMatchObject([
        { type: 'org_person.profile_synced' },
      ]);
    },
  );

  for (const override of [false, true]) {
    dbTest(
      override
        ? 'concurrent name edits leave an overridden name untouched and emit no event there'
        : 'concurrent given and family name edits reach every sharing org',
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const localName = {
          givenName: 'Local',
          familyName: 'Override',
          preferredName: 'Alias',
        };
        if (override) {
          await setOrgPerson(migrator, ORG_B, B_LIN, {
            ...localName,
            overriddenFields: ['name'],
          });
        }

        const { firstWrite, edit } = concurrentWrites(
          pool,
          platform(LINKED),
          updateProfileCommand,
          {
            personId: PERSON_LINKED,
            patch: { givenName: 'Lindsey' },
          },
          () => update(pool, { patch: { familyName: 'Updated' } }),
        );
        const change = { changed: ['name'], synced: override ? 1 : 2 };
        expect(await Promise.all([firstWrite, edit])).toEqual([change, change]);
        const name = {
          givenName: 'Lindsey',
          familyName: 'Updated',
          preferredName: null,
        };
        expect(await personOf(migrator, PERSON_LINKED)).toMatchObject(name);
        for (const [orgId, orgPersonId] of [
          [ORG_A, A_LIN],
          [ORG_B, B_LIN],
        ] as const) {
          const overridden = override && orgId === ORG_B;
          expect(await orgPersonOf(migrator, orgId, orgPersonId)).toMatchObject(
            overridden ? { ...localName, overriddenFields: ['name'] } : name,
          );
          const event = {
            type: 'org_person.profile_synced',
            payload: { orgPersonId, changed: ['name'] },
          };
          const events = await eventsOf(migrator, orgId);
          expect(
            events.map(({ type, payload }) => ({ type, payload })),
          ).toEqual(overridden ? [] : [event, event]);
        }
      },
    );
  }

  dbTest(
    'a profile edit waiting on account deletion rejects with not_found and syncs neither org',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { firstWrite, edit } = concurrentWrites(
        pool,
        platform(LINKED),
        deletePersonCommand,
        { personId: PERSON_LINKED },
        () => update(pool, { patch: { familyName: 'Updated' } }),
      );
      await Promise.all([
        expect(firstWrite).resolves.toEqual({ unlinked: 2 }),
        expect(edit).rejects.toMatchObject({ code: 'not_found' }),
      ]);
      expect(await personOf(migrator, PERSON_LINKED)).toBeUndefined();
      for (const orgId of [ORG_A, ORG_B]) {
        expect(
          (await eventsOf(migrator, orgId)).map((event) => event.type),
        ).toEqual(['org_person.unlinked']);
      }
    },
  );

  dbTest(
    'a change to an unshared field, or a preference, reaches no org',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await update(pool, { patch: { phone: '555-0199' }, locale: 'fr-FR' });
      expect((await orgPersonOf(migrator, ORG_A, A_LIN))?.phone).toBeNull();
      expect(await eventsOf(migrator, ORG_A)).toEqual([]);
      expect(await eventsOf(migrator, ORG_B)).toEqual([]);
      // No change at all writes nothing.
      await update(pool, { patch: { phone: '555-0199' } });
      const { rows } = await migrator.query<{ n: number }>(
        `select count(*)::int as n from global_audit_log where table_name = 'person' and op = 'update'`,
      );
      expect(rows[0]?.n).toBe(1);
    },
  );

  dbTest(
    "a failure syncing the second org rolls back the person and the first org's copy",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await migrator.query(`
        create function synthetic_fail_org_b() returns trigger language plpgsql as $$
        begin
          if new.org_id = '${ORG_B}' then raise exception 'synthetic failure'; end if;
          return new;
        end $$`);
      await migrator.query(
        `create trigger synthetic_fail before update on org_person
         for each row execute function synthetic_fail_org_b()`,
      );
      await expect(
        update(pool, { patch: { givenName: 'Lindsey' } }),
      ).rejects.toThrow();
      expect((await personOf(migrator, PERSON_LINKED))?.givenName).toBe('Lin');
      expect((await orgPersonOf(migrator, ORG_A, A_LIN))?.givenName).toBe(
        'Lin',
      );
      expect(await eventsOf(migrator, ORG_A)).toEqual([]);
    },
  );

  dbTest('only the person may update their profile', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    for (const actor of [UNLINKED, OPERATOR, ANONYMOUS]) {
      await expect(
        update(pool, { patch: { givenName: 'X' } }, actor),
      ).rejects.toBeInstanceOf(CommandForbidden);
    }
  });
});

describe('org_person.set_sharing and org_person.clear_override', () => {
  dbTest(
    "sharing copies newly shared fields and keeps the org's copy of unshared ones; only the person may",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const input = { orgPersonId: A_LIN, sharedFields: ['phone', 'name'] };
      await expect(
        run(pool, setSharingCommand, input, inOrg(ORG_A, OPERATOR)),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        run(pool, setSharingCommand, input, inOrg(ORG_A, LINKED)),
      ).resolves.toEqual({ shared: ['phone'], unshared: ['email'] });
      expect(await orgPersonOf(migrator, ORG_A, A_LIN)).toEqual(
        expect.objectContaining({
          sharedFields: ['name', 'phone'],
          phone: '555-0101',
          email: 'linked@example.test',
        }),
      );
      // The email no longer syncs.
      await run(
        pool,
        updateProfileCommand,
        { personId: PERSON_LINKED, patch: { email: 'new@example.test' } },
        platform(LINKED),
      );
      expect((await orgPersonOf(migrator, ORG_A, A_LIN))?.email).toBe(
        'linked@example.test',
      );
      const types = (await eventsOf(migrator, ORG_A)).map((e) => e.type);
      expect(types).toEqual(['org_person.sharing_changed']);
      // The same set again is a no-op.
      await expect(
        run(pool, setSharingCommand, input, inOrg(ORG_A, LINKED)),
      ).resolves.toEqual({ shared: [], unshared: [] });
    },
  );

  dbTest(
    'clearing an override re-copies the shared field from the person',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await setOrgPerson(migrator, ORG_A, A_LIN, {
        givenName: 'Override',
        overriddenFields: ['name', 'phone'],
      });
      await expect(
        run(
          pool,
          clearOverrideCommand,
          { orgPersonId: A_LIN, fields: ['name', 'bio'] },
          inOrg(ORG_A, LINKED),
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        run(
          pool,
          clearOverrideCommand,
          { orgPersonId: A_LIN, fields: ['name', 'bio'] },
          inOrg(),
        ),
      ).resolves.toEqual({ fields: ['name'] });
      expect(await orgPersonOf(migrator, ORG_A, A_LIN)).toEqual(
        expect.objectContaining({
          givenName: 'Lin',
          overriddenFields: ['phone'],
        }),
      );
      expect((await eventsOf(migrator, ORG_A)).map((e) => e.payload)).toEqual([
        { orgPersonId: A_LIN, fields: ['name'] },
      ]);
    },
  );
});

describe('person.delete (invariant 12)', () => {
  dbTest(
    'unlinks every OrgPerson, keeping its copy, deletes the person and the links, in one transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = {
        a: await orgPersonOf(migrator, ORG_A, A_LIN),
        b: await orgPersonOf(migrator, ORG_B, B_LIN),
      };
      await expect(
        run(
          pool,
          deletePersonCommand,
          { personId: PERSON_LINKED },
          platform(UNLINKED),
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        run(
          pool,
          deletePersonCommand,
          { personId: PERSON_LINKED },
          platform(LINKED),
        ),
      ).resolves.toEqual({ unlinked: 2 });
      for (const [orgId, id, row] of [
        [ORG_A, A_LIN, before.a],
        [ORG_B, B_LIN, before.b],
      ] as const) {
        expect(await orgPersonOf(migrator, orgId, id)).toEqual({
          ...row,
          personId: null,
          sharedFields: [],
        });
      }
      expect(await personOf(migrator, PERSON_LINKED)).toBeUndefined();
      expect(await linksOf(migrator, PERSON_LINKED)).toEqual([]);
      const [a] = await eventsOf(migrator, ORG_A);
      const [b] = await eventsOf(migrator, ORG_B);
      expect(a?.payload).toEqual({
        orgPersonId: A_LIN,
        reason: 'account_deleted',
      });
      expect(b?.payload).toEqual({
        orgPersonId: B_LIN,
        reason: 'account_deleted',
      });
      expect(a?.xact_id).toBe(b?.xact_id);
      expect(
        (await auditOf(migrator, ORG_B)).filter(
          (r) => r.xact_id === a?.xact_id,
        ),
      ).toEqual([
        expect.objectContaining({ org_id: ORG_B, op: 'update', row_id: B_LIN }),
      ]);
    },
  );

  dbTest(
    "the operator may delete another person's account, but not an operator's",
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const error = await rejection(
        run(
          pool,
          deletePersonCommand,
          { personId: SYNTHETIC_OPERATOR },
          platform(OPERATOR),
        ),
      );
      expect({ code: error.code, status: error.status }).toEqual({
        code: 'operator_account',
        status: 409,
      });
      await expect(
        run(
          pool,
          deletePersonCommand,
          { personId: PERSON_UNLINKED },
          platform(OPERATOR),
        ),
      ).resolves.toEqual({ unlinked: 0 });
    },
  );

  dbTest(
    'a raw DELETE of a person still referenced by OrgPersons fails with 23503',
    async ({ freshDb }) => {
      await seeded(freshDb);
      const app = await freshDb.app();
      await app.query('begin');
      await setSessionContext(app, {
        orgId: null,
        actor: { kind: 'person', id: PERSON_LINKED },
        requestId: SYNTHETIC_REQUEST_ID,
        now: SYNTHETIC_NOW,
      });
      const error = await app
        .query('delete from person where id = $1', [PERSON_LINKED])
        .then(
          () => undefined,
          (e: unknown) => e as { code?: string },
        );
      await app.query('rollback');
      expect(error?.code).toBe('23503');
    },
  );
});
