// People and orgs commands (#30), run through runCommand() as tactus_app after seedOrgs().
import { Temporal } from '@tactus/clock';
import { schema, type Actor } from '@tactus/db';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  seedOrgs,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandConflictError,
  CommandForbidden,
  CommandInputError,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  createOrg,
  createOrgCommand,
  createOrgPerson,
  createOrgPersonCommand,
  createPerson,
  createPersonCommand,
  updateOrg,
  updateOrgCommand,
  updateOrgPerson,
  updateOrgPersonCommand,
  updateOrgSettings,
  updateOrgSettingsCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const SERVICE: Actor = { kind: 'service_account', id: SYNTHETIC_OPERATOR };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const NEW_ORG = '01920000-0000-7000-8000-0000000005c1';
const NEW_ORG_2 = '01920000-0000-7000-8000-0000000005c2';
const UNLINKED_IN_A = ORG_A_PEOPLE[1]?.id ?? '';
const UNLINKED_IN_B = ORG_B_PEOPLE[1]?.id ?? '';

const platform = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: null, actor });
const inOrg = (orgId: string, actor: Actor = OPERATOR): CommandContext =>
  context({ orgId, actor });
const asSystem = (purpose: string, orgId: string | null = null) =>
  context({ orgId, actor: systemActor(purpose), source: 'system' });

const newOrg = {
  slug: 'org-c',
  name: 'Synthetic Org C',
  timeZone: 'America/Chicago',
  locale: 'en-us',
};

async function seeded(freshDb: FreshDb, { orgs = true } = {}) {
  const migrator = await freshDb.migrator();
  if (orgs) await seedOrgs(migrator);
  return { migrator, pool: freshDb.appPool() };
}

/** Rows of `sql` as the migrator, with `orgId` as the tenant. */
async function tenantRows<T>(
  migrator: Client,
  orgId: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query(sql, params);
    return rows as T[];
  });
}

const eventsOf = (migrator: Client, orgId: string) =>
  tenantRows<{
    type: string;
    payload: unknown;
    command: string;
    seq: number;
    actor_purpose: string | null;
    xact_id: string;
  }>(
    migrator,
    orgId,
    `select type, payload, command, seq, actor_purpose, xact_id::text from domain_event
     order by xact_id, seq`,
  );

const globalAudit = async (migrator: Client, table: string, rowId: string) => {
  const { rows } = await migrator.query<{
    op: string;
    actor_kind: string | null;
    actor_purpose: string | null;
    xact_id: string;
  }>(
    `select op, actor_kind, actor_purpose, xact_id::text from global_audit_log
     where table_name = $1 and row_id = $2 order by xact_id, xact_seq`,
    [table, rowId],
  );
  return rows;
};

const tenantAudit = (migrator: Client, orgId: string, table: string) =>
  tenantRows<{
    op: string;
    row_id: string;
    new_row: Record<string, unknown> | null;
    changed_columns: string[] | null;
    actor_purpose: string | null;
    xact_id: string;
  }>(
    migrator,
    orgId,
    `select op, row_id, new_row, changed_columns, actor_purpose, xact_id::text from audit_log
     where table_name = $1 order by xact_id, xact_seq`,
    [table],
  );

const count = async (migrator: Client, table: string) => {
  const { rows } = await migrator.query<{ n: number }>(
    `select count(*)::int as n from ${table}`,
  );
  return rows[0]?.n;
};

const orgPeople = (migrator: Client, orgId: string) =>
  asTenant(migrator, orgId, () =>
    drizzle({ client: migrator, schema })
      .select()
      .from(schema.orgPerson)
      .orderBy(schema.orgPerson.id),
  );

describe('the registry', () => {
  test('lists every people command', () => {
    expect(commands).toEqual(
      expect.arrayContaining([
        createPersonCommand,
        createOrgCommand,
        updateOrgCommand,
        updateOrgSettingsCommand,
        createOrgPersonCommand,
        updateOrgPersonCommand,
      ]),
    );
  });
});

describe('org.create', () => {
  dbTest(
    'as the operator: the org, its default settings, one event, and audit rows in one transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { orgId } = await runCommand(
        pool,
        platform(),
        createOrgCommand,
        newOrg,
      );
      const { rows: orgs } = await migrator.query(
        'select id, slug, name, home_region, time_zone, locale, status from org where id = $1',
        [orgId],
      );
      expect(orgs).toEqual([
        {
          id: orgId,
          slug: 'org-c',
          name: 'Synthetic Org C',
          home_region: 'us',
          time_zone: 'America/Chicago',
          locale: 'en-US',
          status: 'evaluation',
        },
      ]);
      expect(
        await tenantRows(
          migrator,
          orgId,
          'select org_id, id, rsvp_partial_enabled, rsvp_virtual_enabled, leave_approval_required, absence_rounding from org_settings',
        ),
      ).toEqual([
        {
          org_id: orgId,
          id: orgId,
          rsvp_partial_enabled: false,
          rsvp_virtual_enabled: false,
          leave_approval_required: true,
          absence_rounding: 'none',
        },
      ]);
      const events = await eventsOf(migrator, orgId);
      expect(events).toMatchObject([
        { type: 'org.created', payload: { orgId }, command: 'org.create' },
      ]);
      const orgAudit = await globalAudit(migrator, 'org', orgId);
      const settingsAudit = await tenantAudit(migrator, orgId, 'org_settings');
      const eventAudit = await tenantAudit(migrator, orgId, 'domain_event');
      expect(orgAudit).toMatchObject([{ op: 'insert', actor_kind: 'person' }]);
      expect(settingsAudit).toMatchObject([{ op: 'insert', row_id: orgId }]);
      expect(eventAudit).toMatchObject([{ op: 'insert' }]);
      const xacts = new Set(
        [...events, ...orgAudit, ...settingsAudit, ...eventAudit].map(
          (row) => row.xact_id,
        ),
      );
      expect(xacts.size).toBe(1);
    },
  );

  dbTest(
    'refuses a non-operator, anonymous, or a service account, and writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const actor of [NON_OPERATOR, ANONYMOUS, SERVICE]) {
        await expect(
          runCommand(pool, platform(actor), createOrgCommand, newOrg),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      expect(await count(migrator, 'org')).toBe(2);
      const { rows } = await migrator.query(`
        select count(*)::int as n from global_audit_log where table_name = 'org'`);
      expect(rows).toEqual([{ n: 2 }]);
    },
  );

  dbTest('rejects a taken slug, and invalid input', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const error: unknown = await runCommand(
      pool,
      platform(),
      createOrgCommand,
      {
        ...newOrg,
        slug: 'org-a',
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommandRejected);
    expect(error).toMatchObject({ code: 'slug_taken', status: 409 });
    for (const bad of [
      { timeZone: '+05:00' },
      { timeZone: 'America/Nowhere' },
      { locale: 'en_US!' },
      { slug: 'Org C' },
      { name: '' },
      { homeRegion: 'eu' },
    ]) {
      await expect(
        runCommand(pool, platform(), createOrgCommand, { ...newOrg, ...bad }),
      ).rejects.toBeInstanceOf(CommandInputError);
    }
  });

  dbTest(
    'with an id (F5): uses it; a reused id conflicts; a non-v7 id is invalid',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb, { orgs: false });
      const seed = asSystem('seed.synthetic');
      expect(
        await runCommand(pool, seed, createOrgCommand, {
          ...newOrg,
          id: ORG_A,
          slug: 'org-a',
        }),
      ).toEqual({ orgId: ORG_A });
      const { rows } = await migrator.query('select id from org');
      expect(rows).toEqual([{ id: ORG_A }]);
      await expect(
        runCommand(pool, seed, createOrgCommand, {
          ...newOrg,
          id: ORG_A,
          slug: 'org-z',
        }),
      ).rejects.toBeInstanceOf(CommandConflictError);
      await expect(
        runCommand(pool, seed, createOrgCommand, {
          ...newOrg,
          id: '01920000-0000-4000-8000-0000000005c1',
        }),
      ).rejects.toBeInstanceOf(CommandInputError);
    },
  );
});

describe('person.create', () => {
  for (const [name, ctx] of [
    ['the operator', platform()],
    ['systemActor(seed.synthetic)', asSystem('seed.synthetic')],
    [
      'systemActor(job.auth.bootstrap_people)',
      asSystem('job.auth.bootstrap_people'),
    ],
  ] as const) {
    dbTest(`as ${name}: one person, one audit row`, async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await count(migrator, 'person');
      const { personId } = await runCommand(pool, ctx, createPersonCommand, {
        givenName: 'Ada',
        familyName: 'Synthetic',
        email: 'Ada@Example.TEST ',
      });
      expect(await count(migrator, 'person')).toBe((before ?? 0) + 1);
      const { rows } = await migrator.query(
        'select email, time_zone, locale, hide_declined_events from person where id = $1',
        [personId],
      );
      expect(rows).toEqual([
        {
          email: 'ada@example.test',
          time_zone: null,
          locale: null,
          hide_declined_events: false,
        },
      ]);
      expect(await globalAudit(migrator, 'person', personId)).toMatchObject([
        {
          op: 'insert',
          actor_purpose: ctx.actor.kind === 'system' ? ctx.actor.purpose : null,
        },
      ]);
    });
  }

  dbTest(
    'refuses a non-operator, anonymous, or import.commit, and writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const ctx of [
        platform(NON_OPERATOR),
        platform(ANONYMOUS),
        asSystem('import.commit'),
      ]) {
        await expect(
          runCommand(pool, ctx, createPersonCommand, { givenName: 'Ada' }),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      expect(await count(migrator, 'person')).toBe(3);
    },
  );

  test('input errors never echo the input', async () => {
    const secret = canary('email');
    const error: unknown = await runCommand(
      // Input is checked before connecting.
      {} as never,
      platform(),
      createPersonCommand,
      { givenName: secret.repeat(5), email: secret, phone: secret, bio: 1 },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommandInputError);
    expectNoCanaries(
      { error, message: (error as Error).message, json: JSON.stringify(error) },
      [secret],
    );
  });
});

describe('the system actor', () => {
  dbTest(
    'seed.synthetic creates an org, its settings, and people without the operator check',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb, { orgs: false });
      const { orgId } = await runCommand(
        pool,
        asSystem('seed.synthetic'),
        createOrgCommand,
        newOrg,
      );
      const seedInOrg = asSystem('seed.synthetic', orgId);
      await runCommand(pool, seedInOrg, updateOrgSettingsCommand, {
        absenceRounding: 'floor',
      });
      const { orgPersonId } = await runCommand(
        pool,
        seedInOrg,
        createOrgPersonCommand,
        { givenName: 'Ada' },
      );
      expect(
        (await globalAudit(migrator, 'org', orgId)).map((r) => r.actor_purpose),
      ).toEqual(['seed.synthetic']);
      const audit = [
        ...(await tenantAudit(migrator, orgId, 'org_settings')),
        ...(await tenantAudit(migrator, orgId, 'org_person')),
      ];
      expect(audit.map((r) => [r.op, r.actor_purpose])).toEqual([
        ['insert', 'seed.synthetic'],
        ['update', 'seed.synthetic'],
        ['insert', 'seed.synthetic'],
      ]);
      expect(audit[2]?.row_id).toBe(orgPersonId);
      expect(
        (await eventsOf(migrator, orgId)).map((e) => e.actor_purpose),
      ).toEqual(['seed.synthetic', 'seed.synthetic', 'seed.synthetic']);
    },
  );

  dbTest('org.update refuses every system actor', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    for (const purpose of ['seed.synthetic', 'import.commit']) {
      await expect(
        runCommand(pool, asSystem(purpose, ORG_A), updateOrgCommand, {
          name: 'Renamed',
        }),
      ).rejects.toBeInstanceOf(CommandForbidden);
    }
  });

  dbTest(
    "import.commit's org_person.update doesn't mark overrides",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await runCommand(
          pool,
          asSystem('import.commit', ORG_A),
          updateOrgPersonCommand,
          { orgPersonId: UNLINKED_IN_A, patch: { phone: '555-0199' } },
        ),
      ).toEqual({ changed: ['phone'] });
      const row = (await orgPeople(migrator, ORG_A)).find(
        (p) => p.id === UNLINKED_IN_A,
      );
      expect(row).toMatchObject({ phone: '555-0199', overriddenFields: [] });
    },
  );
});

describe('the transaction-level operations', () => {
  dbTest(
    'run together in one platform command, with the same rows and events as the commands, in one transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const seedAll = defineCommand({
        type: 'synthetic.seed_people',
        scope: 'platform',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        async handler(tx, ctx) {
          const { personId } = await createPerson(tx, ctx, {
            givenName: 'Ada',
          });
          const { orgId } = await createOrg(tx, ctx, {
            ...newOrg,
            locale: 'en-US',
            id: NEW_ORG,
            homeRegion: 'us',
          });
          const orgPersonId = await tx.forOrg(orgId, async (inOrgTx, c) => {
            await updateOrg(inOrgTx, c, { name: 'Renamed' });
            await updateOrgSettings(inOrgTx, c, { rsvpVirtualEnabled: true });
            const created = await createOrgPerson(inOrgTx, c, {
              givenName: 'Ada',
            });
            await updateOrgPerson(inOrgTx, c, {
              orgPersonId: created.orgPersonId,
              patch: { bio: 'Synthetic.' },
            });
            return created.orgPersonId;
          });
          return { personId, orgId, orgPersonId };
        },
      });
      const { personId, orgId, orgPersonId } = await runCommand(
        pool,
        platform(),
        seedAll,
        {},
      );
      const events = await eventsOf(migrator, orgId);
      expect(events.map((e) => [e.type, e.payload, e.seq])).toEqual([
        ['org.created', { orgId }, 1],
        ['org.updated', { changed: ['name'] }, 2],
        ['org_settings.updated', { changed: ['rsvp_virtual_enabled'] }, 3],
        ['org_person.created', { orgPersonId }, 4],
        ['org_person.updated', { orgPersonId, changed: ['bio'] }, 5],
      ]);
      const [person] = await orgPeople(migrator, orgId);
      expect(person).toMatchObject({
        id: orgPersonId,
        givenName: 'Ada',
        bio: 'Synthetic.',
        personId: null,
        sharedFields: [],
        overriddenFields: ['bio'],
      });
      const xacts = new Set([
        ...events.map((e) => e.xact_id),
        ...(await globalAudit(migrator, 'person', personId)).map(
          (r) => r.xact_id,
        ),
        ...(await globalAudit(migrator, 'org', orgId)).map((r) => r.xact_id),
        ...(await tenantAudit(migrator, orgId, 'org_person')).map(
          (r) => r.xact_id,
        ),
      ]);
      expect(xacts.size).toBe(1);
    },
  );
});

describe('org.update and org_settings.update', () => {
  dbTest(
    'change only the given fields, and a second identical update does nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const ctx = inOrg(ORG_A);
      const orgPatch = { name: 'Renamed', timeZone: 'America/New_York' };
      expect(await runCommand(pool, ctx, updateOrgCommand, orgPatch)).toEqual({
        changed: ['name'],
      });
      const settingsPatch = {
        rsvpPartialEnabled: true,
        rsvpVirtualEnabled: true,
        absenceRounding: 'none',
      };
      expect(
        await runCommand(pool, ctx, updateOrgSettingsCommand, settingsPatch),
      ).toEqual({ changed: ['rsvp_virtual_enabled', 'absence_rounding'] });

      const { rows } = await migrator.query(
        'select name, time_zone, locale from org where id = $1',
        [ORG_A],
      );
      expect(rows).toEqual([
        { name: 'Renamed', time_zone: 'America/New_York', locale: 'en-US' },
      ]);
      expect(
        await tenantRows(
          migrator,
          ORG_A,
          'select rsvp_partial_enabled, rsvp_virtual_enabled, leave_approval_required, absence_rounding from org_settings',
        ),
      ).toEqual([
        {
          rsvp_partial_enabled: true,
          rsvp_virtual_enabled: true,
          leave_approval_required: true,
          absence_rounding: 'none',
        },
      ]);
      const events = await eventsOf(migrator, ORG_A);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        ['org.updated', { changed: ['name'] }],
        [
          'org_settings.updated',
          { changed: ['rsvp_virtual_enabled', 'absence_rounding'] },
        ],
      ]);

      const auditBefore = await count(migrator, 'global_audit_log');
      const settingsAuditBefore = (
        await tenantAudit(migrator, ORG_A, 'org_settings')
      ).length;
      expect(await runCommand(pool, ctx, updateOrgCommand, orgPatch)).toEqual({
        changed: [],
      });
      expect(
        await runCommand(pool, ctx, updateOrgSettingsCommand, settingsPatch),
      ).toEqual({ changed: [] });
      expect(await eventsOf(migrator, ORG_A)).toHaveLength(2);
      expect(await count(migrator, 'global_audit_log')).toBe(auditBefore);
      expect(await tenantAudit(migrator, ORG_A, 'org_settings')).toHaveLength(
        settingsAuditBefore,
      );
    },
  );

  dbTest('refuse a non-operator and empty input', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    await expect(
      runCommand(pool, inOrg(ORG_A, NON_OPERATOR), updateOrgCommand, {
        name: 'X',
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    await expect(
      runCommand(pool, inOrg(ORG_A, NON_OPERATOR), updateOrgSettingsCommand, {
        absenceRounding: 'none',
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    for (const command of [
      updateOrgCommand,
      updateOrgSettingsCommand,
    ] as CommandDefinition[]) {
      await expect(
        runCommand(pool, inOrg(ORG_A), command, {}),
      ).rejects.toBeInstanceOf(CommandInputError);
    }
  });
});

describe('org_person.create and org_person.update', () => {
  dbTest(
    'create: an unlinked OrgPerson; personal values in state and audit, never in the event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const secret = canary('email');
      const address = canary('address');
      const result = await runCommand(
        pool,
        inOrg(ORG_B),
        createOrgPersonCommand,
        {
          givenName: 'Ada',
          email: `${secret}@example.test`,
          phone: '555-0131',
          address: { lines: [address], country: 'GB' },
          birthday: '1990-02-03',
        },
      );
      const { orgPersonId } = result;
      const row = (await orgPeople(migrator, ORG_B)).find(
        (p) => p.id === orgPersonId,
      );
      expect(row).toEqual({
        orgId: ORG_B,
        id: orgPersonId,
        personId: null,
        givenName: 'Ada',
        familyName: null,
        preferredName: null,
        pronouns: null,
        bio: null,
        email: `${secret}@example.test`,
        phone: '555-0131',
        address: { lines: [address], country: 'GB' },
        birthday: Temporal.PlainDate.from('1990-02-03'),
        sharedFields: [],
        overriddenFields: [],
        custom: {},
      });
      const audit = (await tenantAudit(migrator, ORG_B, 'org_person')).filter(
        (r) => r.row_id === orgPersonId,
      );
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]?.new_row)).toContain(secret);
      const events = await eventsOf(migrator, ORG_B);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        ['org_person.created', { orgPersonId }],
      ]);
      expectNoCanaries({ result, events }, [secret, address]);
    },
  );

  dbTest(
    'update: changes the given fields, marks them overridden, and names them',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const ctx = inOrg(ORG_A);
      const before = (await orgPeople(migrator, ORG_A)).find(
        (p) => p.id === UNLINKED_IN_A,
      );
      expect(
        await runCommand(pool, ctx, updateOrgPersonCommand, {
          orgPersonId: UNLINKED_IN_A,
          patch: {
            preferredName: 'Ally',
            email: 'alto@example.test',
            birthday: '1990-04-01',
            address: before?.address,
            phone: null,
          },
        }),
      ).toEqual({ changed: ['name', 'phone'] });
      const after = (await orgPeople(migrator, ORG_A)).find(
        (p) => p.id === UNLINKED_IN_A,
      );
      expect(after).toEqual({
        ...before,
        preferredName: 'Ally',
        phone: null,
        overriddenFields: ['name', 'phone'],
      });
      expect(
        (await eventsOf(migrator, ORG_A)).map((e) => [e.type, e.payload]),
      ).toEqual([
        [
          'org_person.updated',
          { orgPersonId: UNLINKED_IN_A, changed: ['name', 'phone'] },
        ],
      ]);
      // A second identical update does nothing.
      expect(
        await runCommand(pool, ctx, updateOrgPersonCommand, {
          orgPersonId: UNLINKED_IN_A,
          patch: { preferredName: 'Ally', phone: null },
        }),
      ).toEqual({ changed: [] });
      expect(await eventsOf(migrator, ORG_A)).toHaveLength(1);
    },
  );

  dbTest(
    "update: another org's OrgPerson is not found",
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        runCommand(pool, inOrg(ORG_A), updateOrgPersonCommand, {
          orgPersonId: UNLINKED_IN_B,
          patch: { bio: 'x' },
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
    },
  );

  dbTest(
    'a forced unique violation after an emit leaves no event and no row',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const racing = defineCommand({
        type: 'synthetic.racing_create',
        scope: 'org',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        async handler(tx, ctx) {
          await createOrgPerson(tx, ctx, { givenName: 'Ada' });
          // A racing insert already linked PERSON_LINKED in this org.
          await tx.insert(schema.orgPerson).values({
            orgId: ORG_A,
            id: NEW_ORG_2,
            personId: PERSON_LINKED,
            givenName: 'Lin',
            sharedFields: [],
            overriddenFields: [],
          });
          return null;
        },
      });
      const before = await orgPeople(migrator, ORG_A);
      const error: unknown = await runCommand(
        pool,
        inOrg(ORG_A),
        racing,
        {},
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommandConflictError);
      expect(error).toMatchObject({ constraint: 'org_person_person_key' });
      expect(await eventsOf(migrator, ORG_A)).toEqual([]);
      expect(await orgPeople(migrator, ORG_A)).toEqual(before);
    },
  );
});
