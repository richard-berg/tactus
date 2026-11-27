// People and orgs (#30): the tables' constraints and privileges, the person-org link mirror, the
// read helpers, invariant 44 (at most one OrgPerson per (org, person)), and `seedOrgs()`.
import { FixedClock, Temporal } from '@tactus/clock';
import {
  actorOrgPersonId,
  findOrgBySlug,
  getOrg,
  getOrgSettings,
  grantPlatformOperator,
  isPlatformOperator,
  NoCurrentOrgError,
  orgsOfPerson,
  ROLES,
  schema,
  setSessionContext,
  type Actor,
} from '@tactus/db';
import {
  ABSENCE_ROUNDING,
  HOME_REGIONS,
  ORG_STATUSES,
  SHARED_PROFILE_FIELDS,
} from '@tactus/domain';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_ORG_SETTINGS,
  SYNTHETIC_ORGS,
  SYNTHETIC_PERSONS,
  SYNTHETIC_REQUEST_ID,
  withNow,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const INSUFFICIENT_PRIVILEGE = '42501';
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

const LINKED_IN_A = ORG_A_PEOPLE[0]?.id ?? '';
const LINKED_IN_B = ORG_B_PEOPLE[0]?.id ?? '';
const NEW_ORG_PERSON = '01920000-0000-7000-8000-0000000004c1';
const NEW_ORG_PERSON_2 = '01920000-0000-7000-8000-0000000004c2';

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  return { migrator, app: await freshDb.app() };
}

/**
 * Runs `fn` as the app in a transaction with `orgId` as the tenant (or none) and `actor`, then rolls
 * back.
 */
async function asApp<T>(
  app: Client,
  orgId: string | null,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  actor: Actor = { kind: 'person', id: SYNTHETIC_ACTOR },
): Promise<T> {
  await app.query('begin');
  try {
    await setSessionContext(app, {
      orgId,
      actor,
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    } as Parameters<typeof setSessionContext>[1]);
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

/** Runs `sql` as the app in a rolled-back transaction and returns its error code, if any. */
async function codeOf(app: Client, orgId: string | null, sql: string) {
  return asApp(app, orgId, () =>
    app.query(sql).then(
      () => undefined,
      (error: unknown) => (error as { code?: string }).code,
    ),
  );
}

const count = async (client: Client, table: string) => {
  const { rows } = await client.query<{ n: number }>(
    `select count(*)::int as n from ${table}`,
  );
  return rows[0]?.n;
};

/** The quoted values a check lists, in order. */
const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the people tables', () => {
  dbTest(
    'the app can read person_org_link and platform_operator but not write them',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const sql of [
        `insert into person_org_link (id, person_id, linked_org_id, org_person_id)
           values ('${NEW_ORG_PERSON}', '${PERSON_UNLINKED}', '${ORG_A}', '${NEW_ORG_PERSON}')`,
        `update person_org_link set org_person_id = '${NEW_ORG_PERSON}'`,
        'delete from person_org_link',
        `insert into platform_operator (id, person_id, granted_at)
           values ('${NEW_ORG_PERSON}', '${PERSON_UNLINKED}', '2026-01-01 00:00:00.000000+00')`,
        `update platform_operator set person_id = '${PERSON_UNLINKED}'`,
        'delete from platform_operator',
      ]) {
        expect(await codeOf(app, null, sql), sql).toBe(INSUFFICIENT_PRIVILEGE);
      }
      await asApp(app, null, async () => {
        expect(await count(app, 'person_org_link')).toBe(2);
        expect(await count(app, 'platform_operator')).toBe(1);
      });
    },
  );

  dbTest(
    'tactus_person_org_link_sync() is a locked-down SECURITY DEFINER function',
    async ({ db }) => {
      const { rows } = await db.query<{
        definer: boolean;
        owner: string;
        config: string[] | null;
        public_execute: boolean;
        app_execute: boolean;
      }>(
        `select p.prosecdef as definer, p.proowner::regrole::text as owner, p.proconfig as config,
           exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute,
           has_function_privilege($1, p.oid, 'EXECUTE') as app_execute
         from pg_proc p where p.oid = to_regprocedure('public.tactus_person_org_link_sync()')`,
        [ROLES.app],
      );
      expect(rows).toEqual([
        {
          definer: true,
          owner: ROLES.migrator,
          config: ['search_path=""'],
          public_execute: false,
          app_execute: false,
        },
      ]);
    },
  );

  dbTest(
    'each check constraint allows exactly its list from @tactus/domain',
    async ({ db }) => {
      const { rows } = await db.query<{ name: string; definition: string }>(
        `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k join pg_namespace n on n.oid = k.connamespace
         where n.nspname = 'public' and k.contype = 'c'
           and k.conname = any($1::text[])`,
        [
          [
            'org_status_check',
            'org_home_region_check',
            'org_settings_absence_rounding_check',
            'org_person_shared_fields_check',
            'org_person_overridden_fields_check',
          ],
        ],
      );
      const lists = Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      );
      expect(lists).toEqual({
        org_status_check: [...ORG_STATUSES],
        org_home_region_check: [...HOME_REGIONS],
        org_settings_absence_rounding_check: [...ABSENCE_ROUNDING],
        org_person_shared_fields_check: [...SHARED_PROFILE_FIELDS],
        org_person_overridden_fields_check: [...SHARED_PROFILE_FIELDS],
      });
    },
  );

  dbTest(
    'the check constraints reject values outside their lists, and a second settings row',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const sql of [
        // An UPDATE, because #58's status trigger rejects any non-evaluation INSERT before the CHECK.
        `update org set status = 'closed' where id = '${ORG_A}'`,
        `insert into org (id, slug, name, home_region, time_zone, locale, status)
           values ('${NEW_ORG_PERSON}', 'org-c', 'C', 'eu', 'UTC', 'en', 'evaluation')`,
      ]) {
        expect(await codeOf(app, null, sql), sql).toBe(CHECK_VIOLATION);
      }
      const orgPersonRow = (shared: string, overridden: string) =>
        `insert into org_person (org_id, id, given_name, shared_fields, overridden_fields)
           values ('${ORG_A}', '${NEW_ORG_PERSON}', 'X', '${shared}', '${overridden}')`;
      for (const sql of [
        `update org_settings set absence_rounding = 'ceil'`,
        `insert into org_settings (org_id, id, rsvp_partial_enabled, rsvp_virtual_enabled,
           leave_approval_required, absence_rounding)
           values ('${ORG_A}', '${NEW_ORG_PERSON}', false, false, true, 'none')`,
        orgPersonRow('{nickname}', '{}'),
        orgPersonRow('{}', '{name,nickname}'),
      ]) {
        expect(await codeOf(app, ORG_A, sql), sql).toBe(CHECK_VIOLATION);
      }
      expect(
        await codeOf(app, ORG_A, orgPersonRow('{name,email}', '{bio}')),
      ).toBeUndefined();
    },
  );

  dbTest(
    'invariant 44: at most one OrgPerson per (org, person); any number unlinked',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const insert = (orgId: string, id: string, personId: string | null) =>
        `insert into org_person (org_id, id, person_id, given_name, shared_fields, overridden_fields)
           values ('${orgId}', '${id}', ${personId === null ? 'null' : `'${personId}'`}, 'X', '{}', '{}')`;
      expect(
        await codeOf(app, ORG_A, insert(ORG_A, NEW_ORG_PERSON, PERSON_LINKED)),
      ).toBe(UNIQUE_VIOLATION);
      // PERSON_LINKED already has an OrgPerson in both orgs (the fixtures).
      expect(
        await asApp(app, ORG_B, async (db) =>
          db.select().from(schema.orgPerson),
        ).then((rows) => rows.filter((r) => r.personId === PERSON_LINKED)),
      ).toHaveLength(1);
      for (const orgId of [ORG_A, ORG_B]) {
        expect(
          await codeOf(
            app,
            orgId,
            insert(orgId, NEW_ORG_PERSON, PERSON_UNLINKED),
          ),
        ).toBeUndefined();
      }
      expect(
        await asApp(app, ORG_A, async () => {
          await app.query(insert(ORG_A, NEW_ORG_PERSON, null));
          await app.query(insert(ORG_A, NEW_ORG_PERSON_2, null));
          const { rows } = await app.query<{ n: number }>(
            'select count(*)::int as n from org_person where person_id is null',
          );
          return rows[0]?.n;
        }),
      ).toBe(5);
    },
  );
});

describe('the person-org link mirror', () => {
  dbTest(
    'follows each OrgPerson link, and each change is audited with the writer',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      const links = async () => {
        const { rows } = await migrator.query<{
          person_id: string;
          linked_org_id: string;
          org_person_id: string;
        }>(
          `select person_id, linked_org_id, org_person_id from person_org_link
           where linked_org_id = $1 and org_person_id = $2`,
          [ORG_A, NEW_ORG_PERSON],
        );
        return rows;
      };
      const write = (sql: string) =>
        asTenant(app, ORG_A, () => app.query(sql), SYNTHETIC_NOW);

      await write(
        `insert into org_person (org_id, id, person_id, given_name, shared_fields, overridden_fields)
         values ('${ORG_A}', '${NEW_ORG_PERSON}', '${PERSON_UNLINKED}', 'Una', '{}', '{}')`,
      );
      expect(await links()).toEqual([
        {
          person_id: PERSON_UNLINKED,
          linked_org_id: ORG_A,
          org_person_id: NEW_ORG_PERSON,
        },
      ]);

      await write(
        `update org_person set given_name = 'Una B' where id = '${NEW_ORG_PERSON}'`,
      );
      await write(
        `update org_person set person_id = '${SYNTHETIC_OPERATOR}' where id = '${NEW_ORG_PERSON}'`,
      );
      expect(await links()).toEqual([
        {
          person_id: SYNTHETIC_OPERATOR,
          linked_org_id: ORG_A,
          org_person_id: NEW_ORG_PERSON,
        },
      ]);

      await write(
        `update org_person set person_id = null where id = '${NEW_ORG_PERSON}'`,
      );
      expect(await links()).toEqual([]);

      await write(
        `update org_person set person_id = '${PERSON_UNLINKED}' where id = '${NEW_ORG_PERSON}'`,
      );
      await write(`delete from org_person where id = '${NEW_ORG_PERSON}'`);
      expect(await links()).toEqual([]);

      const { rows } = await migrator.query<{
        op: string;
        person: string;
        actor_kind: string;
        actor_id: string;
        db_role: string;
      }>(
        `select op, coalesce(new_row, old_row) ->> 'person_id' as person, actor_kind, actor_id,
           db_role
         from global_audit_log
         where table_name = 'person_org_link'
           and coalesce(new_row, old_row) ->> 'org_person_id' = $1
         order by xact_id, xact_seq`,
        [NEW_ORG_PERSON],
      );
      const writer = {
        actor_kind: 'person',
        actor_id: SYNTHETIC_ACTOR,
        db_role: ROLES.app,
      };
      expect(rows).toEqual([
        { op: 'insert', person: PERSON_UNLINKED, ...writer },
        { op: 'delete', person: PERSON_UNLINKED, ...writer },
        { op: 'insert', person: SYNTHETIC_OPERATOR, ...writer },
        { op: 'delete', person: SYNTHETIC_OPERATOR, ...writer },
        { op: 'insert', person: PERSON_UNLINKED, ...writer },
        { op: 'delete', person: PERSON_UNLINKED, ...writer },
      ]);
    },
  );

  dbTest(
    'deleting a person who still has an OrgPerson fails, and nothing changes',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      const before = await Promise.all(
        ['person', 'person_org_link'].map((t) => count(migrator, t)),
      );
      expect(
        await codeOf(
          app,
          null,
          `delete from person where id = '${PERSON_LINKED}'`,
        ),
      ).toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        withNow(migrator, () =>
          migrator.query(`delete from person where id = '${PERSON_LINKED}'`),
        ),
      ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
      expect(
        await Promise.all(
          ['person', 'person_org_link'].map((t) => count(migrator, t)),
        ),
      ).toEqual(before);
    },
  );
});

describe('the read helpers', () => {
  dbTest(
    "getOrg() and getOrgSettings() return the tenant's values, and throw without one",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const [orgId, index] of [
        [ORG_A, 0],
        [ORG_B, 1],
      ] as const) {
        const { id, slug, name, status, homeRegion, timeZone, locale } =
          SYNTHETIC_ORGS[index] ?? {};
        const settings = SYNTHETIC_ORG_SETTINGS[index];
        await asApp(app, orgId, async (db) => {
          expect(await getOrg(db)).toEqual({
            id,
            slug,
            name,
            status,
            homeRegion,
            timeZone,
            locale,
          });
          expect(await getOrgSettings(db)).toEqual({
            rsvpPartialEnabled: settings?.rsvpPartialEnabled,
            rsvpVirtualEnabled: settings?.rsvpVirtualEnabled,
            leaveApprovalRequired: settings?.leaveApprovalRequired,
            absenceRounding: settings?.absenceRounding,
            helpPositionId: settings?.helpPositionId,
            leaveAttendanceValueId: null,
          });
        });
      }
      await asApp(app, null, async (db) => {
        await expect(getOrg(db)).rejects.toBeInstanceOf(NoCurrentOrgError);
        await expect(getOrgSettings(db)).rejects.toBeInstanceOf(
          NoCurrentOrgError,
        );
      });
      // The migrator is bound by FORCE too, and the helpers filter on the tenant themselves.
      const migrator = await freshDb.migrator();
      await withNow(migrator, async () => {
        const db = drizzle({ client: migrator });
        await expect(getOrg(db)).rejects.toBeInstanceOf(NoCurrentOrgError);
        await expect(getOrgSettings(db)).rejects.toBeInstanceOf(
          NoCurrentOrgError,
        );
      });
    },
  );

  dbTest(
    'findOrgBySlug() and orgsOfPerson() need no tenant',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asApp(app, null, async (db) => {
        expect(await findOrgBySlug(db, 'org-b')).toEqual({
          id: ORG_B,
          slug: 'org-b',
          name: 'Synthetic Org B',
          status: 'evaluation',
        });
        expect(await findOrgBySlug(db, 'org-z')).toBeNull();
        expect(await orgsOfPerson(db, PERSON_LINKED)).toEqual([
          { orgId: ORG_A, orgPersonId: LINKED_IN_A },
          { orgId: ORG_B, orgPersonId: LINKED_IN_B },
        ]);
        expect(await orgsOfPerson(db, PERSON_UNLINKED)).toEqual([]);
      });
    },
  );

  dbTest(
    'actorOrgPersonId() and isPlatformOperator() look at the actor',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const linked: Actor = { kind: 'person', id: PERSON_LINKED };
      const cases: [string, Actor, string | null][] = [
        [ORG_A, linked, LINKED_IN_A],
        [ORG_B, linked, LINKED_IN_B],
        [ORG_A, { kind: 'person', id: PERSON_UNLINKED }, null],
        [ORG_A, { kind: 'service_account', id: PERSON_LINKED }, null],
        [ORG_A, { kind: 'anonymous' }, null],
      ];
      for (const [orgId, actor, expected] of cases) {
        await asApp(
          app,
          orgId,
          async (db) => {
            expect(await actorOrgPersonId(db, { actor })).toBe(expected);
          },
          actor,
        );
      }
      await asApp(app, null, async (db) => {
        expect(
          await isPlatformOperator(db, {
            kind: 'person',
            id: SYNTHETIC_OPERATOR,
          }),
        ).toBe(true);
        expect(await isPlatformOperator(db, linked)).toBe(false);
        expect(
          await isPlatformOperator(db, {
            kind: 'service_account',
            id: SYNTHETIC_OPERATOR,
          }),
        ).toBe(false);
        expect(await isPlatformOperator(db, { kind: 'anonymous' })).toBe(false);
      });
    },
  );
});

describe('grantPlatformOperator() (db:grant-operator)', () => {
  dbTest(
    'adds the row as the migrator, audited, and is idempotent',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      const at = Temporal.Instant.from('2026-11-01T12:00:00Z');
      await grantPlatformOperator(migrator, new FixedClock(at), PERSON_LINKED);
      await grantPlatformOperator(migrator, new FixedClock(at), PERSON_LINKED);
      const { rows } = await migrator.query<{ person_id: string }>(
        'select person_id from platform_operator order by person_id',
      );
      expect(rows.map((r) => r.person_id)).toEqual([
        SYNTHETIC_OPERATOR,
        PERSON_LINKED,
      ]);
      const audit = await migrator.query<{
        actor_kind: string | null;
        db_role: string;
      }>(
        `select actor_kind, db_role from global_audit_log
         where table_name = 'platform_operator' and new_row ->> 'person_id' = $1`,
        [PERSON_LINKED],
      );
      expect(audit.rows).toEqual([
        { actor_kind: null, db_role: ROLES.migrator },
      ]);
      await expect(
        grantPlatformOperator(migrator, new FixedClock(at), NEW_ORG_PERSON),
      ).rejects.toMatchObject({ cause: { code: FOREIGN_KEY_VIOLATION } });
    },
  );
});

describe('seedOrgs()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    await seedOrgs(migrator);
    expect(await count(migrator, 'person')).toBe(SYNTHETIC_PERSONS.length);
    expect(await count(migrator, 'org')).toBe(SYNTHETIC_ORGS.length);
    expect(await count(migrator, 'platform_operator')).toBe(1);
    expect(await count(migrator, 'person_org_link')).toBe(2);
    for (const [orgId, people] of [
      [ORG_A, ORG_A_PEOPLE],
      [ORG_B, ORG_B_PEOPLE],
    ] as const) {
      const rows = await asTenant(migrator, orgId, () =>
        drizzle({ client: migrator, schema })
          .select()
          .from(schema.orgPerson)
          .orderBy(schema.orgPerson.id),
      );
      expect(rows).toEqual(people);
      expect(
        await asTenant(migrator, orgId, () => count(migrator, 'org_settings')),
      ).toBe(1);
    }
    expect(ORG_A_PEOPLE).toHaveLength(4);
    expect(ORG_A_PEOPLE.filter((p) => p.personId === null)).toHaveLength(3);
    expect(ORG_A_PEOPLE.filter((p) => p.overriddenFields.length)).toHaveLength(
      1,
    );
    expect(ORG_B_PEOPLE).toHaveLength(2);
  });
});
