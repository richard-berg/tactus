// Custom fields (#116): custom_field_def's coverage and constraints, org_person.custom and its GIN
// index, the containment query plan, and `seedCustomFields()`.
import {
  checkAuditCoverage,
  checkRlsCoverage,
  DATA_CLASSES,
  ROLES,
  schema,
  sensitiveColumns,
  setSessionContext,
} from '@tactus/db';
import {
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_VISIBILITY,
} from '@tactus/domain';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_CUSTOM_FIELDS,
  ORG_A_CUSTOM_VALUES,
  ORG_A_PEOPLE,
  ORG_B,
  seedCustomFields,
  SYNTHETIC_ACTOR,
  SYNTHETIC_CUSTOM_FIELDS,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';

const NEW_ID = '01920000-0000-7000-8000-0000000008f1';

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedCustomFields(migrator);
  return { migrator, app: await freshDb.app() };
}

/** Runs `fn` as the app in a transaction with `orgId` as the tenant, then rolls back. */
async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await app.query('begin');
  try {
    await setSessionContext(app, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

/** Runs `text` as the app in a rolled-back transaction and returns its error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
): Promise<{ code?: string; constraint?: string } | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) => error as { code?: string; constraint?: string },
    ),
  );
}

const insertDef = (
  orgId: string,
  fields: Partial<{
    id: string;
    entity: string;
    key: string;
    label: string;
    type: string;
    dataClass: string;
    visibility: string;
    memberEditable: boolean;
    options: string | null;
  }> = {},
) => {
  const f = {
    id: NEW_ID,
    entity: 'org_person',
    key: 'new_field',
    label: 'New field',
    type: 'text',
    dataClass: 'directory',
    visibility: 'members',
    memberEditable: false,
    options: null,
    ...fields,
  };
  return [
    `insert into custom_field_def (org_id, id, entity, key, label, type, data_class, visibility,
       member_editable, options, sort_order)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, 1)`,
    [
      orgId,
      f.id,
      f.entity,
      f.key,
      f.label,
      f.type,
      f.dataClass,
      f.visibility,
      f.memberEditable,
      f.options,
    ],
  ] as [string, unknown[]];
};

/** The quoted values a check lists, in order. */
const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

interface PlanNode {
  'Node Type'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  Filter?: string;
  Plans?: PlanNode[];
}

/** Every node of an `explain (format json)` plan, depth first. */
function planNodes(explained: unknown): PlanNode[] {
  const walk = (node: PlanNode): PlanNode[] => [
    node,
    ...(node.Plans ?? []).flatMap(walk),
  ];
  const [root] = explained as [{ Plan: PlanNode }];
  return walk(root.Plan);
}

describe('custom_field_def and org_person.custom', () => {
  dbTest(
    'are forced, audited, and covered on the migrated template; btree_gin is installed by the migrator',
    async ({ db, freshDb }) => {
      const migrator = await freshDb.migrator();
      for (const client of [db, migrator]) {
        expect(await checkRlsCoverage(client)).toEqual([]);
        expect(await checkAuditCoverage(client)).toEqual([]);
      }
      const { rows } = await db.query<{
        forced: boolean;
        triggers: string[];
      }>(
        `select c.relforcerowsecurity as forced,
           array(select t.tgname::text from pg_trigger t
                 where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers
         from pg_class c where c.oid = 'public.custom_field_def'::regclass`,
      );
      expect(rows).toEqual([
        { forced: true, triggers: ['audit', 'audit_no_truncate'] },
      ]);
      const extension = await db.query<{ owner: string }>(
        `select extowner::regrole::text as owner from pg_extension where extname = 'btree_gin'`,
      );
      expect(extension.rows).toEqual([{ owner: ROLES.migrator }]);
    },
  );

  dbTest(
    'org_person_custom_idx is a GIN index on (org_id, custom jsonb_path_ops)',
    async ({ db }) => {
      const { rows } = await db.query<{
        method: string;
        first: string;
        definition: string;
      }>(
        `select am.amname as method,
           pg_get_indexdef(i.indexrelid, 1, true) as first,
           pg_get_indexdef(i.indexrelid) as definition
         from pg_index i
         join pg_class c on c.oid = i.indexrelid
         join pg_am am on am.oid = c.relam
         where c.relname = 'org_person_custom_idx'`,
      );
      expect(rows).toEqual([
        {
          method: 'gin',
          first: 'org_id',
          definition:
            'CREATE INDEX org_person_custom_idx ON public.org_person USING gin (org_id, custom jsonb_path_ops)',
        },
      ]);
    },
  );

  dbTest(
    'org_person.custom is NOT NULL, defaults to {}, and is a sensitive column',
    async ({ db }) => {
      const { rows } = await db.query<{ nullable: string; fallback: string }>(
        `select is_nullable as nullable, column_default as fallback
         from information_schema.columns
         where table_name = 'org_person' and column_name = 'custom'`,
      );
      expect(rows).toEqual([{ nullable: 'NO', fallback: "'{}'::jsonb" }]);
      expect(sensitiveColumns(schema)).toContainEqual({
        table: 'org_person',
        key: 'custom',
        name: 'custom',
      });
      expect(
        sensitiveColumns(schema).filter((c) => c.table === 'custom_field_def'),
      ).toEqual([]);
    },
  );

  dbTest('each check constraint allows exactly its list', async ({ db }) => {
    const { rows } = await db.query<{ name: string; definition: string }>(
      `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k
         where k.conrelid = 'public.custom_field_def'::regclass and k.contype = 'c'
           and k.conname = any($1::text[])`,
      [
        [
          'custom_field_def_entity_check',
          'custom_field_def_type_check',
          'custom_field_def_data_class_check',
          'custom_field_def_visibility_check',
        ],
      ],
    );
    expect(
      Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      ),
    ).toEqual({
      custom_field_def_entity_check: [...CUSTOM_FIELD_ENTITIES],
      custom_field_def_type_check: [...CUSTOM_FIELD_TYPES],
      custom_field_def_data_class_check: [...DATA_CLASSES],
      custom_field_def_visibility_check: [...CUSTOM_FIELD_VISIBILITY],
    });
  });

  dbTest(
    'the check constraints reject an exposed sensitive field, unknown values, and bad keys, labels, and options',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [Parameters<typeof insertDef>[1], string][] = [
        [
          { dataClass: 'sensitive', visibility: 'members' },
          'custom_field_def_sensitive_visibility_check',
        ],
        [
          {
            dataClass: 'sensitive',
            visibility: 'admins',
            memberEditable: true,
          },
          'custom_field_def_sensitive_editable_check',
        ],
        [{ entity: 'venue' }, 'custom_field_def_entity_check'],
        [{ type: 'file' }, 'custom_field_def_type_check'],
        [{ dataClass: 'secret' }, 'custom_field_def_data_class_check'],
        [{ visibility: 'everyone' }, 'custom_field_def_visibility_check'],
        [{ key: 'Bad-Key' }, 'custom_field_def_key_check'],
        [{ key: `a${'b'.repeat(40)}` }, 'custom_field_def_key_check'],
        [{ label: '' }, 'custom_field_def_label_check'],
        [{ label: 'x'.repeat(81) }, 'custom_field_def_label_check'],
        [{ type: 'select' }, 'custom_field_def_options_check'],
        [{ type: 'select', options: '{}' }, 'custom_field_def_options_check'],
        [{ type: 'text', options: '[]' }, 'custom_field_def_options_check'],
      ];
      for (const [fields, constraint] of cases) {
        expect(
          await errorOf(app, ORG_A, ...insertDef(ORG_A, fields)),
          JSON.stringify(fields),
        ).toMatchObject({ code: CHECK_VIOLATION, constraint });
      }
      // The same rules accept these.
      for (const fields of [
        { dataClass: 'sensitive', visibility: 'admins' },
        { type: 'multi_select', options: '[]' },
        { key: `a${'b'.repeat(39)}`, label: 'x'.repeat(80) },
      ]) {
        expect(
          await errorOf(app, ORG_A, ...insertDef(ORG_A, fields)),
          JSON.stringify(fields),
        ).toBeUndefined();
      }
    },
  );

  dbTest(
    'a key is unique per (org, entity), retired fields included; other entities and orgs may reuse it',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      // retired_flag is retired, voice_range isn't.
      for (const key of ['voice_range', 'retired_flag']) {
        expect(
          await errorOf(app, ORG_A, ...insertDef(ORG_A, { key })),
          key,
        ).toMatchObject({
          code: UNIQUE_VIOLATION,
          constraint: 'custom_field_def_key_idx',
        });
      }
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertDef(ORG_A, { key: 'voice_range', entity: 'event' }),
        ),
      ).toBeUndefined();
      expect(
        await errorOf(app, ORG_B, ...insertDef(ORG_B, { key: 'voice_range' })),
      ).toBeUndefined();
    },
  );

  dbTest(
    "a tenant sees only its own definitions, and can't write another org's",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await asApp(app, ORG_B, (db) =>
          db.select().from(schema.customFieldDef),
        ),
      ).toEqual([]);
      expect(
        (
          await asApp(app, ORG_A, (db) =>
            db.select().from(schema.customFieldDef),
          )
        ).length,
      ).toBe(SYNTHETIC_CUSTOM_FIELDS.length);
      expect(await errorOf(app, ORG_B, ...insertDef(ORG_A))).toMatchObject({
        code: '42501',
      });
    },
  );

  dbTest(
    'a raw-SQL change to an immutable column is still audited',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          `update custom_field_def set data_class = 'directory' where id = $1`,
          [ORG_A_CUSTOM_FIELDS.joinedOn],
        ),
      );
      const { rows } = await asTenant(migrator, ORG_A, () =>
        migrator.query<{ op: string; changed_columns: string[] }>(
          `select op, changed_columns from audit_log
           where table_name = 'custom_field_def' and row_id = $1 and op = 'update'`,
          [ORG_A_CUSTOM_FIELDS.joinedOn],
        ),
      );
      expect(rows).toEqual([{ op: 'update', changed_columns: ['data_class'] }]);
    },
  );
});

// Operator decision (2026-11-01, #116; ADR-004): under strict FORCE RLS, `@>` (`jsonb_contains`) isn't
// leakproof, so Postgres applies it only after the tenant policy and never as an index condition. A
// containment query reaches the org's rows through the `(org_id, id)` primary key and filters them.
describe('containment queries on org_person.custom', () => {
  dbTest(
    "are tenant-scoped through the primary key with a bound value, and return only the tenant's rows",
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      // 1,200 more people in each org; one in a hundred is "high".
      for (const [orgId, prefix] of [
        [ORG_A, '01920000-0000-7000-8a00-'],
        [ORG_B, '01920000-0000-7000-8b00-'],
      ] as const) {
        await asTenant(migrator, orgId, () =>
          migrator.query(
            `insert into org_person (org_id, id, given_name, shared_fields, overridden_fields, custom)
             select $1, ($2 || lpad(to_hex(g), 12, '0'))::uuid,
               'Synthetic', '{}', '{}',
               jsonb_build_object('voice_range', case when g % 100 = 0 then 'high' else 'low' end)
             from generate_series(1, 1200) as g`,
            [orgId, prefix],
          ),
        );
      }
      await migrator.query('analyze org_person');
      const containment = JSON.stringify({ voice_range: 'high' });
      const query =
        'select id, org_id from org_person where custom @> $1::jsonb';
      const { plan, ids } = await asApp(app, ORG_A, async () => {
        // With two orgs a sequential scan is cheapest; with many, the planner takes the org's slice of
        // the primary key. Ruling out the sequential scan shows which index it reaches for.
        await app.query('set local enable_seqscan = off');
        const explained = await app.query<{ 'QUERY PLAN': unknown }>(
          `explain (format json) ${query}`,
          [containment],
        );
        const result = await app.query<{ id: string; org_id: string }>(query, [
          containment,
        ]);
        return {
          plan: planNodes(explained.rows[0]?.['QUERY PLAN']),
          ids: result.rows,
        };
      });
      const scans = plan.filter((node) => node['Index Name'] !== undefined);
      expect(scans.map((node) => node['Index Name'])).toEqual([
        'org_person_org_id_id_pk',
      ]);
      // The tenant policy is the index condition; the bound containment is a filter after it.
      expect(scans[0]?.['Index Cond']).toMatch(
        /^\(org_id = \(NULLIF\(current_setting\('tactus\.org_id'/,
      );
      expect(scans[0]?.['Index Cond']).not.toContain('custom');
      expect(
        plan.some((node) =>
          node.Filter?.includes('custom @> \'{"voice_range": "high"}\'::jsonb'),
        ),
      ).toBe(true);
      // 12 generated rows, plus Lin from seedCustomFields().
      expect(ids).toHaveLength(13);
      expect(new Set(ids.map((row) => row.org_id))).toEqual(new Set([ORG_A]));
      expect(ids.map((row) => row.id)).toContain(ORG_A_PEOPLE[0]?.id);
    },
  );
});

describe('seedCustomFields()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    await seedCustomFields(migrator);
    const db = drizzle({ client: migrator, schema });
    const defs = await asTenant(migrator, ORG_A, () =>
      db.select().from(schema.customFieldDef).orderBy(schema.customFieldDef.id),
    );
    expect(defs).toEqual(SYNTHETIC_CUSTOM_FIELDS);
    const people = await asTenant(migrator, ORG_A, () =>
      db
        .select({ id: schema.orgPerson.id, custom: schema.orgPerson.custom })
        .from(schema.orgPerson)
        .orderBy(schema.orgPerson.id),
    );
    expect(people).toEqual(
      ORG_A_PEOPLE.map((p) => ({
        id: p.id,
        custom: ORG_A_CUSTOM_VALUES[p.id] ?? {},
      })),
    );
    expect(
      await asTenant(migrator, ORG_B, () =>
        db.select().from(schema.customFieldDef),
      ),
    ).toEqual([]);
    // One of each kind the tests rely on.
    expect(
      SYNTHETIC_CUSTOM_FIELDS.map((d) => [
        d.key,
        d.type,
        d.dataClass,
        d.retiredAt !== null,
      ]),
    ).toEqual([
      ['voice_range', 'select', 'directory', false],
      ['emergency_contact', 'text', 'sensitive', false],
      ['buddy', 'person_ref', 'directory', false],
      ['joined_on', 'date', 'personal', false],
      ['retired_flag', 'boolean', 'directory', true],
    ]);
  });
});
