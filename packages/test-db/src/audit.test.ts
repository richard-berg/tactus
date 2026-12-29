// The append-only audit trail (#27, ADR-022, invariants 39 and 40): every write to a table in
// `public` writes one audit row in the same transaction, unattributed writes fail, and nobody can
// change or remove audit rows.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixedClock, Temporal } from '@tactus/clock';
import {
  AUDIT_TABLES,
  checkAuditCoverage,
  checkRlsCoverage,
  encodeInstant,
  migrate,
  ROLES,
  schema,
  sensitiveColumns,
  SESSION_SETTINGS,
  setSessionContext,
  tableKind,
  uuidv7,
} from '@tactus/db';
import { asc, eq, getTableName } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedSyntheticRows,
  SYNTHETIC_ACTOR,
  syntheticChild,
  syntheticRows,
  withNow,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const INSUFFICIENT_PRIVILEGE = '42501';
const RAISE_EXCEPTION = 'P0001';
const APPEND_ONLY = 'tactus_audit: audit rows are append-only';

// A fixed instant with nanoseconds, so the tests show truncation to microseconds.
const NOW = Temporal.Instant.from('2026-11-01T08:15:30.987654321Z');
const NOW_RECORDED = '2026-11-01T08:15:30.987654Z';
const clock = new FixedClock(NOW);
// Distinct from the fixtures' SYNTHETIC_REQUEST_ID, so the seeding's audit rows are filtered out.
const REQUEST = '01920000-0000-7000-8000-0000000000f2';
const NEW_CHILD = '01920000-0000-7000-8000-0000000003c1';
const NEW_PERSON = '01920000-0000-7000-8000-0000000003d1';

const [parentA1, parentA2, parentB1, parentB2] = syntheticRows.parents;
const [childA1] = syntheticRows.children;
const [person1] = syntheticRows.people;
if (!parentA1 || !parentA2 || !parentB1 || !parentB2 || !childA1 || !person1) {
  throw new Error('the synthetic rows changed shape');
}
// A `sensitive` value from the fixtures, for the leak checks.
const SENSITIVE = 'synthetic note A1';
if (childA1.privateNote !== SENSITIVE) {
  throw new Error('the synthetic rows changed shape');
}

type AuditRow = typeof schema.auditLog.$inferSelect;

/** The synthetic tables with the full recipe, seeded for both orgs. */
async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
  return { migrator, app: await freshDb.app() };
}

/** Runs `fn` in a committed transaction as SYNTHETIC_ACTOR, with REQUEST and `now`. */
async function write<T>(
  client: Client,
  orgId: string,
  fn: () => Promise<T>,
  now: Temporal.Instant = NOW,
): Promise<T> {
  await client.query('begin');
  try {
    await setSessionContext(client, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: REQUEST,
      now,
    });
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

async function currentXact(client: Client): Promise<bigint> {
  const { rows } = await client.query<{ xact: string }>(
    'select pg_current_xact_id()::text as xact',
  );
  return BigInt(rows[0]?.xact ?? '');
}

/** `orgId`'s audit rows with REQUEST, read by `client` with that org as the tenant, in write order. */
const tenantAudit = (client: Client, orgId: string): Promise<AuditRow[]> =>
  asTenant(client, orgId, () =>
    drizzle({ client })
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.requestId, REQUEST))
      .orderBy(asc(schema.auditLog.xactId), asc(schema.auditLog.xactSeq)),
  );

/** global_audit_log rows with REQUEST, read by the migrator (the app can't). */
const globalAudit = (migrator: Client) =>
  drizzle({ client: migrator })
    .select()
    .from(schema.globalAuditLog)
    .where(eq(schema.globalAuditLog.requestId, REQUEST))
    .orderBy(
      asc(schema.globalAuditLog.xactId),
      asc(schema.globalAuditLog.xactSeq),
    );

/** Temporal objects have no own properties for `toEqual`, and the ID is random. */
function comparable(row: { id: string; recordedAt: Temporal.Instant }) {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => key !== 'id')
      .map(([key, value]) => [
        key,
        key === 'recordedAt' ? row.recordedAt.toString() : (value as unknown),
      ]),
  );
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

/** Every own property of an error, including `stack`, as one string. */
const errorText = (error: unknown) =>
  JSON.stringify(
    Object.fromEntries(
      Object.getOwnPropertyNames(error).map((key) => [
        key,
        (error as Record<string, unknown>)[key],
      ]),
    ),
  );

const childRow = (values: {
  orgId: string;
  id: string;
  parentId: string;
  phone?: string | null | undefined;
  privateNote?: string | null | undefined;
}) => ({
  org_id: values.orgId,
  id: values.id,
  parent_id: values.parentId,
  phone: values.phone ?? null,
  private_note: values.privateNote ?? null,
});

const newChild = {
  orgId: ORG_A,
  id: NEW_CHILD,
  parentId: parentA1.id,
  phone: '555-0199',
  privateNote: 'synthetic note new',
};

const insertNewChild = (client: Client, privateNote = newChild.privateNote) =>
  client.query(
    `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
     values ($1, $2, $3, $4, $5)`,
    [ORG_A, NEW_CHILD, parentA1.id, newChild.phone, privateNote],
  );

describe('schema and coverage', () => {
  test('AUDIT_TABLES names the audit tables in the product schema', () => {
    expect(getTableName(schema.auditLog)).toBe(AUDIT_TABLES.tenant);
    expect(tableKind(schema.auditLog)).toBe('tenant');
    expect(getTableName(schema.globalAuditLog)).toBe(AUDIT_TABLES.global);
    expect(tableKind(schema.globalAuditLog)).toBe('global');
  });

  test('old_row and new_row are sensitive, so the logger redacts them', () => {
    expect(sensitiveColumns(schema)).toEqual([
      // An admin's private attendance note (#34).
      { table: 'attendance', key: 'attendanceNote', name: 'attendance_note' },
      // A leave's reason, which may be health-related (#117).
      { table: 'leave', key: 'leaveReason', name: 'leave_reason' },
      // An admin's private audition notes (#36).
      { table: 'audition', key: 'auditionNotes', name: 'audition_notes' },
      { table: 'audit_log', key: 'oldRow', name: 'old_row' },
      { table: 'audit_log', key: 'newRow', name: 'new_row' },
      { table: 'global_audit_log', key: 'oldRow', name: 'old_row' },
      { table: 'global_audit_log', key: 'newRow', name: 'new_row' },
      // Both the session credential and the stored email-code hash need redaction.
      { table: 'auth_session', key: 'token', name: 'token' },
      { table: 'auth_verification', key: 'value', name: 'value' },
      // customColumn() (#116), on productions and events since #32.
      { table: 'org_person', key: 'custom', name: 'custom' },
      { table: 'event', key: 'custom', name: 'custom' },
      { table: 'production', key: 'custom', name: 'custom' },
    ]);
  });

  dbTest(
    'checkAuditCoverage() passes the migrated template database',
    async ({ db, freshDb }) => {
      expect(await checkAuditCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(await freshDb.migrator())).toEqual([]);
    },
  );

  dbTest(
    'createTables() applies the whole per-table recipe',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      for (const client of [migrator, app]) {
        expect(await checkAuditCoverage(client)).toEqual([]);
        expect(await checkRlsCoverage(client)).toEqual([]);
      }
    },
  );
});

describe('capture', () => {
  for (const email of ['contact@example.test', null]) {
    dbTest(
      `first verification pseudonymizes only email fields in both snapshots ${email ? 'with' : 'without'} contact email`,
      async ({ freshDb }) => {
        const app = await freshDb.app();
        const migrator = await freshDb.migrator();
        const login = 'operator@example.test';
        const initial = await write(app, ORG_A, async () => {
          const inserted = await app.query<{
            snapshot: Record<string, unknown>;
          }>(
            `insert into person (id, given_name, login_email, email, hide_declined_events)
             values ($1, 'Synthetic', $2, $3, false) returning to_jsonb(person) as snapshot`,
            [NEW_PERSON, login, email],
          );
          await setSessionContext(app, {
            orgId: null,
            actor: { kind: 'anonymous' },
            requestId: REQUEST,
            now: NOW,
          });
          await app.query(
            'update person set email_verified = true where id = $1',
            [NEW_PERSON],
          );
          const live = await app.query(
            'select login_email, email from person where id = $1',
            [NEW_PERSON],
          );
          expect(live.rows).toEqual([{ login_email: login, email }]);
          await app.query(
            'update person set email_verified = false where id = $1',
            [NEW_PERSON],
          );
          await app.query(
            `update person set email_verified = true, given_name = 'Updated' where id = $1`,
            [NEW_PERSON],
          );
          return inserted.rows[0]?.snapshot;
        });
        expect(initial).toMatchObject({
          login_email: login,
          email,
          email_verified: false,
        });
        const rows = await globalAudit(migrator);
        expect(rows).toHaveLength(4);
        const [insert, verify, undo, edit] = rows;
        expect(insert?.newRow).toEqual(initial);
        expect(verify).toMatchObject({
          tableName: 'person',
          rowId: NEW_PERSON,
          op: 'update',
          actorKind: 'anonymous',
          changedColumns: ['email_verified'],
          xactSeq: 2,
        });
        const masked = {
          ...initial,
          login_email: 'login:' + String(verify?.id),
          email: email === null ? null : 'contact:' + String(verify?.id),
        };
        expect(verify?.oldRow).toEqual(masked);
        expect(verify?.newRow).toEqual({ ...masked, email_verified: true });
        expect(undo?.oldRow).toEqual({ ...initial, email_verified: true });
        expect(undo?.newRow).toEqual(initial);
        expect(edit?.oldRow).toEqual(initial);
        expect(edit?.newRow).toEqual({
          ...initial,
          email_verified: true,
          given_name: 'Updated',
        });
      },
    );
  }

  dbTest(
    'a signed-in actor changing only the verification flag retains whole person snapshots',
    async ({ freshDb }) => {
      const app = await freshDb.app();
      const migrator = await freshDb.migrator();
      const fields = {
        login_email: 'operator@example.test',
        email: 'contact@example.test',
      };
      await write(app, ORG_A, async () => {
        await app.query(
          `insert into person (id, given_name, login_email, email, hide_declined_events)
           values ($1, 'Synthetic', $2, $3, false)`,
          [NEW_PERSON, fields.login_email, fields.email],
        );
        await app.query(
          'update person set email_verified = true where id = $1',
          [NEW_PERSON],
        );
      });
      const rows = await globalAudit(migrator);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        actorKind: 'person',
        changedColumns: ['email_verified'],
        oldRow: { ...fields, email_verified: false },
        newRow: { ...fields, email_verified: true },
      });
    },
  );

  dbTest(
    'an insert writes one audit row with the whole new row',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const xact = await write(app, ORG_A, async () => {
        await drizzle({ client: app }).insert(syntheticChild).values(newChild);
        return currentXact(app);
      });
      const rows = await tenantAudit(app, ORG_A);
      expect(rows.map(comparable)).toEqual([
        {
          orgId: ORG_A,
          tableName: 'synthetic_child',
          rowId: NEW_CHILD,
          op: 'insert',
          oldRow: null,
          // Including the `sensitive` value (decision 1).
          newRow: childRow(newChild),
          changedColumns: null,
          actorKind: 'person',
          actorId: SYNTHETIC_ACTOR,
          actorPurpose: null,
          requestId: REQUEST,
          dbRole: ROLES.app,
          xactId: xact,
          xactSeq: 1,
          recordedAt: NOW_RECORDED,
        },
      ]);
    },
  );

  dbTest(
    'an update records both rows and exactly the changed columns, sorted',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await write(app, ORG_A, () =>
        app.query(
          `update synthetic_child set private_note = 'synthetic note changed', phone = null
           where id = $1`,
          [childA1.id],
        ),
      );
      const rows = await tenantAudit(app, ORG_A);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        op: 'update',
        rowId: childA1.id,
        oldRow: childRow(childA1),
        newRow: childRow({
          ...childA1,
          phone: null,
          privateNote: 'synthetic note changed',
        }),
        changedColumns: ['phone', 'private_note'],
      });
    },
  );

  dbTest(
    'an update that changes nothing writes no audit row',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const { rowCount } = await write(app, ORG_A, () =>
        app.query('update synthetic_child set phone = phone where id = $1', [
          childA1.id,
        ]),
      );
      expect(rowCount).toBe(1);
      expect(await tenantAudit(app, ORG_A)).toEqual([]);
    },
  );

  dbTest('a delete records the old row', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await write(app, ORG_A, () =>
      app.query('delete from synthetic_child where id = $1', [childA1.id]),
    );
    const rows = await tenantAudit(app, ORG_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      op: 'delete',
      rowId: childA1.id,
      oldRow: childRow(childA1),
      newRow: null,
      changedColumns: null,
    });
  });

  dbTest(
    'a statement touching N rows writes N audit rows',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await write(app, ORG_A, () =>
        app.query(`update synthetic_parent set label = label || ' (renamed)'`),
      );
      const rows = await tenantAudit(app, ORG_A);
      expect(rows.map((row) => row.rowId).sort()).toEqual([
        parentA1.id,
        parentA2.id,
      ]);
      expect(rows.map((row) => row.xactSeq)).toEqual([1, 2]);
    },
  );

  dbTest(
    'xact_seq counts writes within one transaction and restarts in the next',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const first = await write(app, ORG_A, async () => {
        await insertNewChild(app);
        await app.query(
          `update synthetic_child set phone = '555-0198' where id = $1`,
          [NEW_CHILD],
        );
        await app.query('delete from synthetic_child where id = $1', [
          NEW_CHILD,
        ]);
        return currentXact(app);
      });
      const later = Temporal.Instant.from('2026-11-01T08:15:31Z');
      const second = await write(
        app,
        ORG_A,
        async () => {
          await insertNewChild(app);
          return currentXact(app);
        },
        later,
      );
      expect(second).not.toBe(first);
      const rows = await tenantAudit(app, ORG_A);
      expect(
        rows.map((row) => ({
          op: row.op,
          xactId: row.xactId,
          xactSeq: row.xactSeq,
          recordedAt: row.recordedAt.toString(),
        })),
      ).toEqual([
        { op: 'insert', xactId: first, xactSeq: 1, recordedAt: NOW_RECORDED },
        { op: 'update', xactId: first, xactSeq: 2, recordedAt: NOW_RECORDED },
        { op: 'delete', xactId: first, xactSeq: 3, recordedAt: NOW_RECORDED },
        {
          op: 'insert',
          xactId: second,
          xactSeq: 1,
          recordedAt: later.toString(),
        },
      ]);
    },
  );

  dbTest(
    'writes to a global table go to global_audit_log, and tenant writes only to audit_log',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await write(app, ORG_A, async () => {
        await app.query(
          `insert into synthetic_person (id, display_name, email)
           values ($1, 'Synthetic New', 'new@example.test')`,
          [NEW_PERSON],
        );
        await app.query(
          `update synthetic_parent set label = 'renamed' where id = $1`,
          [parentA1.id],
        );
      });
      expect((await globalAudit(migrator)).map(comparable)).toEqual([
        {
          tableName: 'synthetic_person',
          rowId: NEW_PERSON,
          op: 'insert',
          oldRow: null,
          newRow: {
            id: NEW_PERSON,
            display_name: 'Synthetic New',
            email: 'new@example.test',
          },
          changedColumns: null,
          actorKind: 'person',
          actorId: SYNTHETIC_ACTOR,
          actorPurpose: null,
          requestId: REQUEST,
          dbRole: ROLES.app,
          xactId: expect.any(BigInt) as unknown,
          xactSeq: 1,
          recordedAt: NOW_RECORDED,
        },
      ]);
      expect(
        (await tenantAudit(app, ORG_A)).map((row) => [
          row.tableName,
          row.xactSeq,
        ]),
      ).toEqual([['synthetic_parent', 2]]);
    },
  );

  dbTest('a rolled-back write leaves no audit row', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    await expect(
      write(app, ORG_A, async () => {
        await insertNewChild(app);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await tenantAudit(app, ORG_A)).toEqual([]);
  });

  dbTest(
    'audit IDs are UUIDv7 from tactus.now, distinct within one instant',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const ids = Array.from({ length: 1000 }, () => uuidv7(clock));
      await write(app, ORG_A, () =>
        app.query(
          `insert into synthetic_parent (org_id, id, person_id, label)
           select $1, id, $3, 'bulk' from unnest($2::uuid[]) as id`,
          [ORG_A, ids, person1.id],
        ),
      );
      const auditIds = (await tenantAudit(app, ORG_A)).map((row) => row.id);
      expect(auditIds).toHaveLength(1000);
      expect(new Set(auditIds).size).toBe(1000);
      for (const id of auditIds) {
        const hex = id.replaceAll('-', '');
        expect(hex[12]).toBe('7');
        expect(Number.parseInt(hex[16] ?? '', 16) >> 2).toBe(0b10);
        expect(Number.parseInt(hex.slice(0, 12), 16)).toBe(
          NOW.epochMilliseconds,
        );
      }
    },
  );

  dbTest(
    'tactus_uuidv7() at the epoch, the 48-bit limit, and beyond',
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      const make = async (at: Temporal.Instant) => {
        const { rows } = await migrator.query<{ id: string }>(
          'select public.tactus_uuidv7($1::timestamptz)::text as id',
          [encodeInstant(at)],
        );
        return rows[0]?.id ?? '';
      };
      const MAX = 2 ** 48 - 1;
      for (const [ms, prefix] of [
        [0, '00000000-0000-7'],
        [MAX, 'ffffffff-ffff-7'],
        [NOW.epochMilliseconds, ''],
      ] as const) {
        const id = await make(Temporal.Instant.fromEpochMilliseconds(ms));
        expect(id.startsWith(prefix)).toBe(true);
        const hex = id.replaceAll('-', '');
        expect(Number.parseInt(hex.slice(0, 12), 16)).toBe(ms);
        expect(hex[12]).toBe('7');
        expect(Number.parseInt(hex[16] ?? '', 16) >> 2).toBe(0b10);
      }
      // Microseconds round down to the millisecond.
      const id = await make(
        Temporal.Instant.from('2026-11-01T08:15:30.987999Z'),
      );
      expect(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toBe(
        Temporal.Instant.from('2026-11-01T08:15:30.987Z').epochMilliseconds,
      );
      for (const ms of [-1, MAX + 1]) {
        await expect(
          make(Temporal.Instant.fromEpochMilliseconds(ms)),
        ).rejects.toMatchObject({
          code: RAISE_EXCEPTION,
          message:
            'tactus_uuidv7: the instant is outside the 48-bit millisecond range',
        });
      }
    },
  );
});

describe('fail closed (decision 4, invariant 40)', () => {
  const NOW_SETTING = encodeInstant(NOW);
  const complete: Record<string, string> = {
    [SESSION_SETTINGS.orgId]: ORG_A,
    [SESSION_SETTINGS.actorKind]: 'person',
    [SESSION_SETTINGS.actorId]: SYNTHETIC_ACTOR,
    [SESSION_SETTINGS.requestId]: REQUEST,
    [SESSION_SETTINGS.now]: NOW_SETTING,
  };
  const without = (...names: string[]) =>
    Object.fromEntries(
      Object.entries(complete).filter(([name]) => !names.includes(name)),
    );
  const withSetting = (name: string, value: string) => ({
    ...complete,
    [name]: value,
  });

  /**
   * Sets exactly `settings` in a transaction and tries the insert behind a savepoint. Then it
   * commits, so anything the failed insert left behind would persist for the caller to find.
   */
  async function attempt(client: Client, settings: Record<string, string>) {
    await client.query('begin');
    try {
      for (const [name, value] of Object.entries(settings)) {
        await client.query('select set_config($1, $2, true)', [name, value]);
      }
      await client.query('savepoint before_insert');
      const error = await failure(insertNewChild(client, SENSITIVE));
      await client.query('rollback to savepoint before_insert');
      await client.query('commit');
      return error;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }

  const malformedNow = [
    'now',
    'today',
    'epoch',
    'infinity',
    '2026-11-01T08:15:30.987654Z',
    '2026-11-01 08:15:30+00',
    '2026-11-01 04:15:30.987654-04',
    '2026-02-30 00:00:00.000000+00',
    '1969-12-31 23:59:59.999999+00',
  ];
  const ANONYMOUS = { [SESSION_SETTINGS.actorKind]: 'anonymous' };
  const SYSTEM = {
    [SESSION_SETTINGS.actorKind]: 'system',
    [SESSION_SETTINGS.actorPurpose]: 'seed.synthetic',
  };
  const system = without(SESSION_SETTINGS.actorId);

  for (const [label, settings, message] of [
    [
      'tactus.now is unset',
      without(SESSION_SETTINGS.now),
      'tactus.now is not set',
    ],
    [
      "tactus.now is ''",
      withSetting(SESSION_SETTINGS.now, ''),
      'tactus.now is not set',
    ],
    ...malformedNow.map(
      (value) =>
        [
          `tactus.now is ${JSON.stringify(value)}`,
          withSetting(SESSION_SETTINGS.now, value),
          'tactus.now is malformed',
        ] as const,
    ),
    [
      'the actor kind is unset',
      without(SESSION_SETTINGS.actorKind),
      'tactus.actor_kind is not set',
    ],
    [
      'the actor ID is unset',
      without(SESSION_SETTINGS.actorId),
      'tactus.actor_id is not set',
    ],
    [
      'the actor is unset',
      without(SESSION_SETTINGS.actorKind, SESSION_SETTINGS.actorId),
      'tactus.actor_kind is not set',
    ],
    [
      'the actor kind is unknown',
      withSetting(SESSION_SETTINGS.actorKind, 'robot'),
      'tactus.actor_kind is not a known actor kind',
    ],
    [
      'the actor ID is malformed',
      withSetting(SESSION_SETTINGS.actorId, 'synthetic-actor'),
      'tactus.actor_id is malformed',
    ],
    [
      'the request ID is malformed',
      withSetting(SESSION_SETTINGS.requestId, 'req-1'),
      'tactus.request_id is malformed',
    ],
    [
      'an anonymous actor has an actor ID',
      { ...complete, ...ANONYMOUS },
      'tactus.actor_id must be unset for an anonymous actor',
    ],
    [
      'an anonymous actor has no request ID',
      {
        ...without(SESSION_SETTINGS.actorId, SESSION_SETTINGS.requestId),
        ...ANONYMOUS,
      },
      'tactus.request_id is not set; an anonymous actor needs one',
    ],
    // #114: the system actor.
    [
      'a system actor has an actor ID',
      { ...complete, ...SYSTEM },
      'tactus.actor_id must be unset for a system actor',
    ],
    [
      'a system actor has no request ID',
      {
        ...without(SESSION_SETTINGS.actorId, SESSION_SETTINGS.requestId),
        ...SYSTEM,
      },
      'tactus.request_id is not set; a system actor needs one',
    ],
    [
      'a system actor has no purpose',
      { ...system, [SESSION_SETTINGS.actorKind]: 'system' },
      'tactus.actor_purpose is not set; a system actor needs one',
    ],
    ...['Seed', 'seed..x', '.seed', 'seed.', 'seed-x', 'a'.repeat(65)].map(
      (purpose) =>
        [
          `a system actor's purpose is ${JSON.stringify(purpose)}`,
          { ...system, ...SYSTEM, [SESSION_SETTINGS.actorPurpose]: purpose },
          'tactus.actor_purpose is malformed',
        ] as const,
    ),
    [
      'a person actor has a purpose',
      withSetting(SESSION_SETTINGS.actorPurpose, 'seed.synthetic'),
      'tactus.actor_purpose must be unset unless the actor is system',
    ],
    [
      'an anonymous actor has a purpose',
      {
        ...without(SESSION_SETTINGS.actorId),
        ...ANONYMOUS,
        [SESSION_SETTINGS.actorPurpose]: 'seed.synthetic',
      },
      'tactus.actor_purpose must be unset unless the actor is system',
    ],
  ] as const) {
    dbTest(
      `as tactus_app, a write fails when ${label}`,
      async ({ freshDb }) => {
        const { app } = await seeded(freshDb);
        const error = await attempt(app, settings);
        expect(error).toMatchObject({
          code: RAISE_EXCEPTION,
          message: `tactus_audit: ${message}`,
          detail: undefined,
          hint: undefined,
        });
        expect(errorText(error)).not.toContain(SENSITIVE);
        // attempt() committed after rolling back to its savepoint: neither the state row nor an
        // audit row persisted.
        await asTenant(app, ORG_A, async () => {
          const state = await app.query(
            'select id from synthetic_child where id = $1',
            [NEW_CHILD],
          );
          expect(state.rows).toEqual([]);
          const audit = await app.query(
            'select id from audit_log where row_id = $1',
            [NEW_CHILD],
          );
          expect(audit.rows).toEqual([]);
        });
      },
    );
  }

  dbTest(
    'an anonymous actor with a request ID is recorded with no actor ID',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await app.query('begin');
      await setSessionContext(app, {
        orgId: ORG_A,
        actor: { kind: 'anonymous' },
        requestId: REQUEST,
        now: NOW,
      });
      await insertNewChild(app);
      await app.query('commit');
      expect(await tenantAudit(app, ORG_A)).toMatchObject([
        { actorKind: 'anonymous', actorId: null, requestId: REQUEST },
      ]);
    },
  );

  dbTest(
    'a system actor with a request ID is recorded with its purpose and no actor ID',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await app.query('begin');
      await setSessionContext(app, {
        orgId: ORG_A,
        actor: { kind: 'system', purpose: 'seed.synthetic' },
        requestId: REQUEST,
        now: NOW,
      });
      await insertNewChild(app);
      await app.query('commit');
      expect(await tenantAudit(app, ORG_A)).toMatchObject([
        {
          actorKind: 'system',
          actorId: null,
          actorPurpose: 'seed.synthetic',
          requestId: REQUEST,
        },
      ]);
    },
  );

  dbTest(
    'the actor_purpose checks refuse a purpose without a system actor, and the reverse',
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      const row = `(id, table_name, row_id, op, db_role, xact_id, xact_seq, recorded_at, actor_kind, actor_purpose)
        values ('${NEW_CHILD}', 'x', '${NEW_CHILD}', 'insert', 'x', 1, 1, '2026-11-01 00:00:00+00'`;
      // The append-only guard is for UPDATE and DELETE; the migrator owns the table and may insert.
      for (const values of [
        `'person', 'seed.synthetic')`,
        `null, 'seed.synthetic')`,
        `'system', null)`,
      ]) {
        await expect(
          migrator.query(`insert into global_audit_log ${row}, ${values}`),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'global_audit_log_actor_purpose_check',
        });
      }
    },
  );

  dbTest(
    'the migrator may write without an actor, but not without tactus.now',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      const settings = {
        [SESSION_SETTINGS.orgId]: ORG_A,
        [SESSION_SETTINGS.requestId]: REQUEST,
      };
      const error = await attempt(migrator, settings);
      expect(error).toMatchObject({
        code: RAISE_EXCEPTION,
        message: 'tactus_audit: tactus.now is not set',
      });
      expect(errorText(error)).not.toContain(SENSITIVE);

      await migrator.query('begin');
      for (const [name, value] of Object.entries({
        ...settings,
        [SESSION_SETTINGS.now]: NOW_SETTING,
      })) {
        await migrator.query('select set_config($1, $2, true)', [name, value]);
      }
      await insertNewChild(migrator);
      await migrator.query('commit');
      expect(await tenantAudit(app, ORG_A)).toMatchObject([
        {
          rowId: NEW_CHILD,
          actorKind: null,
          actorId: null,
          dbRole: ROLES.migrator,
        },
      ]);
    },
  );
});

describe('append-only (invariant 39)', () => {
  const someAuditRow = `(org_id, id, table_name, row_id, op, db_role, xact_id, xact_seq, recorded_at)
    values ('${ORG_A}', '${NEW_CHILD}', 'x', '${NEW_CHILD}', 'insert', 'x', 1, 1, '2026-11-01 00:00:00+00')`;

  for (const statement of [
    `insert into audit_log ${someAuditRow}`,
    `update audit_log set op = 'delete'`,
    'delete from audit_log',
    'truncate audit_log',
    'select * from global_audit_log',
    `insert into global_audit_log (id, table_name, row_id, op, db_role, xact_id, xact_seq, recorded_at)
     values ('${NEW_CHILD}', 'x', '${NEW_CHILD}', 'insert', 'x', 1, 1, '2026-11-01 00:00:00+00')`,
    `update global_audit_log set op = 'delete'`,
    'delete from global_audit_log',
    'truncate global_audit_log',
    'alter table synthetic_parent disable trigger audit',
    'alter table synthetic_parent disable trigger all',
    'drop trigger audit on synthetic_parent',
    'drop trigger audit_immutable on audit_log',
    'alter function public.tactus_audit() security invoker',
    'drop function public.tactus_audit() cascade',
    `select public.tactus_uuidv7('2026-11-01 00:00:00+00')`,
  ]) {
    dbTest(`tactus_app can't: ${statement}`, async ({ freshDb }) => {
      const { app, migrator } = await seeded(freshDb);
      // With a tenant set, so RLS isn't what stops it.
      await expect(
        asTenant(app, ORG_A, () => app.query(statement)),
      ).rejects.toMatchObject({
        code: INSUFFICIENT_PRIVILEGE,
        message: expect.stringMatching(
          /^(permission denied|must be owner)/,
        ) as unknown,
      });
      expect(await checkAuditCoverage(migrator)).toEqual([]);
    });
  }

  dbTest(
    "tactus_app reads only the tenant org's audit rows, and none without a tenant",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const orgs = await asTenant(app, ORG_A, async () => {
        const { rows } = await app.query<{ org_id: string }>(
          'select org_id from audit_log',
        );
        return rows.map((row) => row.org_id);
      });
      // Seeding wrote org A's two parents and two children.
      expect(orgs).toEqual([ORG_A, ORG_A, ORG_A, ORG_A]);
      await app.query('begin');
      expect((await app.query('select id from audit_log')).rows).toEqual([]);
      await app.query('commit');
    },
  );

  const changes = (table: string) => [
    `update ${table} set op = 'delete'`,
    `delete from ${table}`,
    `truncate ${table}`,
  ];
  const auditTables = Object.values(AUDIT_TABLES);

  dbTest(
    "the migrator, which owns the audit tables, can't update, delete, or truncate them",
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      for (const statement of auditTables.flatMap(changes)) {
        await expect(
          asTenant(migrator, ORG_A, () => migrator.query(statement)),
          statement,
        ).rejects.toMatchObject({
          code:
            statement === 'delete from audit_log'
              ? RAISE_EXCEPTION
              : INSUFFICIENT_PRIVILEGE,
        });
      }
    },
  );

  dbTest(
    'the guards block them even after the migrator re-grants itself the privileges',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await migrator.query(
        `grant update, delete, truncate on ${auditTables.join(', ')} to ${ROLES.migrator}`,
      );
      for (const statement of auditTables.flatMap(changes)) {
        // Org A's tenant makes its audit_log rows visible, so the row guard fires.
        await expect(
          asTenant(migrator, ORG_A, () => migrator.query(statement)),
          statement,
        ).rejects.toMatchObject({
          code: RAISE_EXCEPTION,
          message: APPEND_ONLY,
        });
      }
    },
  );

  dbTest(
    'TRUNCATE of an audited table fails, even for the migrator',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await expect(
        withNow(migrator, () => migrator.query('truncate synthetic_child')),
      ).rejects.toMatchObject({
        code: RAISE_EXCEPTION,
        message:
          'tactus_audit: TRUNCATE would bypass the audit trail; delete the rows instead',
      });
    },
  );
});

describe('strict FORCE', () => {
  const labels = async (client: Client, orgId: string) =>
    asTenant(client, orgId, async () => {
      const { rows } = await client.query<{ label: string }>(
        'select label from synthetic_parent order by label',
      );
      return rows.map((row) => row.label);
    });

  /** Org's audit rows for synthetic_parent updates, read by the app, as `[row, db_role, actor]`. */
  const parentUpdates = (app: Client, orgId: string) =>
    asTenant(app, orgId, async () => {
      const { rows } = await app.query<Record<string, string | null>>(
        `select org_id, row_id, db_role, actor_kind from audit_log
         where table_name = 'synthetic_parent' and op = 'update' order by row_id`,
      );
      return rows;
    });

  const updates = (orgId: string, ids: string[]) =>
    ids.map((id) => ({
      org_id: orgId,
      row_id: id,
      db_role: ROLES.migrator,
      actor_kind: null,
    }));

  dbTest(
    "a backfill that sets each org as the tenant records each org's audit rows under it",
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await migrator.query('begin');
      await migrator.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.now,
        encodeInstant(NOW),
      ]);
      for (const orgId of [ORG_A, ORG_B]) {
        await migrator.query('select set_config($1, $2, true)', [
          SESSION_SETTINGS.orgId,
          orgId,
        ]);
        await migrator.query(
          `update synthetic_parent set label = label || ' (backfilled)'`,
        );
      }
      await migrator.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.orgId,
        '',
      ]);
      await migrator.query('commit');
      expect(await parentUpdates(app, ORG_A)).toEqual(
        updates(ORG_A, [parentA1.id, parentA2.id]),
      );
      expect(await parentUpdates(app, ORG_B)).toEqual(
        updates(ORG_B, [parentB1.id, parentB2.id]),
      );
    },
  );

  /** A cross-org backfill as one transaction, lifting FORCE on `lift` and restoring it on `restore`. */
  async function crossOrgBackfill(
    migrator: Client,
    lift: string[],
    restore: string[],
  ) {
    await migrator.query('begin');
    try {
      await migrator.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.now,
        encodeInstant(NOW),
      ]);
      for (const table of lift) {
        await migrator.query(
          `alter table ${table} no force row level security`,
        );
      }
      await migrator.query(
        `update synthetic_parent set label = label || ' (backfilled)'`,
      );
      for (const table of restore) {
        await migrator.query(`alter table ${table} force row level security`);
      }
      await migrator.query('commit');
    } catch (error) {
      await migrator.query('rollback');
      throw error;
    }
  }

  dbTest(
    'a cross-org backfill that lifts FORCE only on the source table fails, because audit_log is forced',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await expect(
        crossOrgBackfill(migrator, ['synthetic_parent'], ['synthetic_parent']),
      ).rejects.toMatchObject({
        code: INSUFFICIENT_PRIVILEGE,
        message: expect.stringContaining(
          'violates row-level security policy for table "audit_log"',
        ) as unknown,
      });
      expect(await labels(app, ORG_A)).toEqual(['parent A1', 'parent A2']);
      expect(await parentUpdates(app, ORG_A)).toEqual([]);
      expect(await checkRlsCoverage(migrator)).toEqual([]);
    },
  );

  dbTest(
    'a cross-org backfill that lifts and restores FORCE on both tables succeeds',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      const both = ['synthetic_parent', 'audit_log'];
      await crossOrgBackfill(migrator, both, both);
      expect(await labels(app, ORG_B)).toEqual([
        'parent B1 (backfilled)',
        'parent B2 (backfilled)',
      ]);
      expect(await parentUpdates(app, ORG_A)).toEqual(
        updates(ORG_A, [parentA1.id, parentA2.id]),
      );
      expect(await parentUpdates(app, ORG_B)).toEqual(
        updates(ORG_B, [parentB1.id, parentB2.id]),
      );
      expect(await checkRlsCoverage(migrator)).toEqual([]);
      expect(await checkAuditCoverage(migrator)).toEqual([]);
    },
  );

  dbTest(
    'a cross-org backfill that commits without restoring FORCE on audit_log is reported',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await crossOrgBackfill(
        migrator,
        ['synthetic_parent', 'audit_log'],
        ['synthetic_parent'],
      );
      expect(await checkRlsCoverage(migrator)).toEqual([
        'audit_log: row-level security is not forced; add a migration with ALTER TABLE audit_log FORCE ROW LEVEL SECURITY',
      ]);
    },
  );

  /** A migrations folder holding `sql` as consecutive custom migrations. */
  async function migrationsFolder(
    sql: string[],
    onCleanup: (fn: () => Promise<void>) => void,
  ) {
    const folder = await mkdtemp(join(tmpdir(), 'tactus-migrations-'));
    onCleanup(() => rm(folder, { recursive: true, force: true }));
    await mkdir(join(folder, 'meta'));
    // Later than every committed migration, so migrate() applies them after those.
    const when = 1_900_000_000_000;
    const entries = sql.map((_, idx) => ({
      idx,
      version: '7',
      when: when + idx,
      tag: `000${String(idx)}_probe`,
      breakpoints: true,
    }));
    await writeFile(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
    );
    for (const [idx, text] of sql.entries()) {
      await writeFile(join(folder, `${entries[idx]?.tag ?? ''}.sql`), text);
    }
    return folder;
  }

  const insertParentSql = (id: string) =>
    `insert into synthetic_parent (org_id, id, person_id, label)
     values ('${ORG_A}', '${id}', '${person1.id}', 'migrated');`;
  const MIGRATED = [
    '01920000-0000-7000-8000-0000000004a1',
    '01920000-0000-7000-8000-0000000004a2',
  ] as const;

  const migratedAudit = (app: Client) =>
    asTenant(app, ORG_A, () =>
      drizzle({ client: app })
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.tableName, 'synthetic_parent'))
        .orderBy(asc(schema.auditLog.rowId)),
    ).then((rows) =>
      rows.filter((row) => MIGRATED.includes(row.rowId as never)),
    );

  dbTest(
    "one migrate() run is one transaction, so a migration's settings leak into the next",
    async ({ freshDb, onTestFinished }) => {
      const { migrator, app } = await seeded(freshDb);
      const folder = await migrationsFolder(
        [
          // Only the first sets tactus.now and the tenant, and neither clears them.
          `select set_config('tactus.now', '${encodeInstant(NOW)}', true);
           --> statement-breakpoint
           select set_config('tactus.org_id', '${ORG_A}', true);
           --> statement-breakpoint
           ${insertParentSql(MIGRATED[0])}`,
          insertParentSql(MIGRATED[1]),
        ],
        onTestFinished,
      );
      await drizzleMigrate(drizzle({ client: migrator }), {
        migrationsFolder: folder,
        migrationsTable: 'probe_migrations',
      });
      const rows = await migratedAudit(app);
      expect(rows).toHaveLength(2);
      const [first, second] = rows;
      expect(second?.xactId).toBe(first?.xactId);
      expect(rows.map((row) => row.xactSeq)).toEqual([1, 2]);
      expect(rows.map((row) => row.recordedAt.toString())).toEqual([
        NOW_RECORDED,
        NOW_RECORDED,
      ]);
    },
  );

  dbTest(
    "migrate() gives every migration in the run its clock's instant as tactus.now",
    async ({ freshDb, onTestFinished }) => {
      const { migrator, app } = await seeded(freshDb);
      const setTenant = `select set_config('tactus.org_id', '${ORG_A}', true);`;
      const clearTenant = `select set_config('tactus.org_id', '', true);`;
      const folder = await migrationsFolder(
        MIGRATED.map((id) =>
          [setTenant, insertParentSql(id), clearTenant].join(
            '\n--> statement-breakpoint\n',
          ),
        ),
        onTestFinished,
      );
      const deployedAt = Temporal.Instant.from('2026-11-02T03:04:05.000006Z');
      await migrate(migrator, new FixedClock(deployedAt), {
        migrationsFolder: folder,
      });
      const rows = await migratedAudit(app);
      expect(
        rows.map((row) => [row.xactSeq, row.recordedAt.toString(), row.dbRole]),
      ).toEqual([
        [1, deployedAt.toString(), ROLES.migrator],
        [2, deployedAt.toString(), ROLES.migrator],
      ]);
      const { rows: after } = await migrator.query<{ now: string }>(
        'select current_setting($1, true) as now',
        [SESSION_SETTINGS.now],
      );
      expect(after).toEqual([{ now: '' }]);
    },
  );
});

describe('checkAuditCoverage() reports', () => {
  const AUDIT_FN = 'EXECUTE FUNCTION public.tactus_audit()';
  const MUST = `must be AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW ${AUDIT_FN}; got`;
  const recreate = (events: string) => [
    'drop trigger audit on synthetic_child',
    `create trigger audit ${events} on synthetic_child for each row execute function public.tactus_audit()`,
  ];

  for (const { name, ddl, expected } of [
    {
      name: 'a missing audit trigger',
      ddl: ['drop trigger audit on synthetic_child'],
      expected: [
        'synthetic_child: trigger audit is missing; add the audit recipe ("Audit trail" in packages/db/README.md)',
      ],
    },
    {
      name: 'a disabled audit trigger',
      ddl: ['alter table synthetic_child disable trigger audit'],
      expected: ['synthetic_child: trigger audit is disabled'],
    },
    {
      name: 'a BEFORE audit trigger',
      ddl: recreate('before insert or update or delete'),
      expected: [
        `synthetic_child: trigger audit ${MUST} BEFORE INSERT OR UPDATE OR DELETE FOR EACH ROW ${AUDIT_FN}`,
      ],
    },
    {
      name: 'a statement-level audit trigger',
      ddl: [
        'drop trigger audit on synthetic_child',
        'create trigger audit after insert or update or delete on synthetic_child for each STATEMENT execute function public.tactus_audit()',
      ],
      expected: [
        `synthetic_child: trigger audit ${MUST} AFTER INSERT OR UPDATE OR DELETE FOR EACH STATEMENT ${AUDIT_FN}`,
      ],
    },
    {
      name: 'an audit trigger missing DELETE',
      ddl: recreate('after insert or update'),
      expected: [
        `synthetic_child: trigger audit ${MUST} AFTER INSERT OR UPDATE FOR EACH ROW ${AUDIT_FN}`,
      ],
    },
    {
      name: 'an audit trigger with UPDATE OF columns',
      ddl: recreate('after insert or update of phone or delete'),
      expected: [
        `synthetic_child: trigger audit ${MUST} AFTER INSERT OR UPDATE OF phone OR DELETE FOR EACH ROW ${AUDIT_FN}`,
      ],
    },
    {
      name: 'an audit trigger with a WHEN clause',
      ddl: [
        'drop trigger audit on synthetic_child',
        'create trigger audit after insert or update or delete on synthetic_child for each row when (pg_trigger_depth() < 5) execute function public.tactus_audit()',
      ],
      expected: [
        `synthetic_child: trigger audit ${MUST} AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW WHEN (…) ${AUDIT_FN}`,
      ],
    },
    {
      name: 'a missing audit_no_truncate trigger',
      ddl: ['drop trigger audit_no_truncate on synthetic_parent'],
      expected: [
        'synthetic_parent: trigger audit_no_truncate is missing; add the audit recipe ("Audit trail" in packages/db/README.md)',
      ],
    },
    {
      name: 'a new table without the recipe',
      ddl: ['create table forgotten (id uuid primary key)'],
      expected: [
        'forgotten: trigger audit is missing; add the audit recipe ("Audit trail" in packages/db/README.md)',
        'forgotten: trigger audit_no_truncate is missing; add the audit recipe ("Audit trail" in packages/db/README.md)',
      ],
    },
    {
      name: "a dropped audit table's guard",
      ddl: ['drop trigger audit_immutable on audit_log'],
      expected: [
        'audit_log: trigger audit_immutable is missing; migration 0003_audit_trail creates it',
      ],
    },
    {
      name: "a disabled audit table's TRUNCATE guard",
      ddl: [
        'alter table global_audit_log disable trigger audit_immutable_truncate',
      ],
      expected: [
        'global_audit_log: trigger audit_immutable_truncate is disabled',
      ],
    },
    {
      name: 'a disabled first-verification audit trigger',
      ddl: [
        'alter table global_audit_log disable trigger first_verification_audit',
      ],
      expected: [
        'global_audit_log: trigger first_verification_audit is disabled',
      ],
    },
    {
      name: 'tactus_app with INSERT on audit_log',
      ddl: [`grant insert on audit_log to ${ROLES.app}`],
      expected: [`audit_log: ${ROLES.app} has INSERT`],
    },
    {
      name: 'tactus_app with column UPDATE on audit_log',
      ddl: [`grant update (op) on audit_log to ${ROLES.app}`],
      expected: [`audit_log: ${ROLES.app} has UPDATE`],
    },
    {
      name: 'tactus_app with SELECT on global_audit_log',
      ddl: [`grant select on global_audit_log to ${ROLES.app}`],
      expected: [`global_audit_log: ${ROLES.app} has SELECT`],
    },
    {
      name: 'the migrator lost the narrow wipe grant',
      ddl: [`revoke delete on audit_log from ${ROLES.migrator}`],
      expected: [`audit_log: ${ROLES.migrator} needs DELETE`],
    },
    {
      name: 'migrator cannot hold update on audit_log',
      ddl: ['grant update on audit_log to tactus_migrator'],
      expected: ['audit_log: tactus_migrator has UPDATE'],
    },
    {
      name: 'migrator cannot hold truncate on audit_log',
      ddl: ['grant truncate on audit_log to tactus_migrator'],
      expected: ['audit_log: tactus_migrator has TRUNCATE'],
    },
    {
      name: 'the history purge must run with the owner privileges',
      ddl: [
        'alter function public.tactus_purge_org_history(uuid,text[]) security invoker',
      ],
      expected: [
        'public.tactus_purge_org_history(uuid,text[]) must be SECURITY DEFINER',
      ],
    },
    {
      name: 'the history purge must pin its path',
      ddl: [
        'alter function public.tactus_purge_org_history(uuid,text[]) reset search_path',
      ],
      expected: [
        "public.tactus_purge_org_history(uuid,text[]) must pin search_path = ''",
      ],
    },
    {
      name: 'the history purge cannot be public',
      ddl: [
        'grant execute on function public.tactus_purge_org_history(uuid,text[]) to public',
      ],
      expected: [
        'public.tactus_purge_org_history(uuid,text[]): unexpected EXECUTE grant to PUBLIC',
      ],
    },
    {
      name: 'the history purge cannot be shared with workers',
      ddl: [
        'grant execute on function public.tactus_purge_org_history(uuid,text[]) to tactus_worker',
      ],
      expected: [
        'public.tactus_purge_org_history(uuid,text[]): unexpected EXECUTE grant to tactus_worker',
      ],
    },
    {
      name: 'the history purge must be executable by the app',
      ddl: [
        'revoke execute on function public.tactus_purge_org_history(uuid,text[]) from tactus_app',
      ],
      expected: [
        'public.tactus_purge_org_history(uuid,text[]): tactus_app needs EXECUTE',
      ],
    },
    {
      name: 'tactus_audit() recreated without SECURITY DEFINER',
      ddl: [
        `do $$ begin execute replace(
           pg_get_functiondef('public.tactus_audit()'::regprocedure),
           ' SECURITY DEFINER', ''); end $$`,
      ],
      expected: ['public.tactus_audit() must be SECURITY DEFINER'],
    },
    {
      name: 'tactus_audit() without its pinned search_path',
      ddl: ['alter function public.tactus_audit() set search_path = public'],
      expected: ["public.tactus_audit() must pin search_path = ''"],
    },
    {
      name: 'EXECUTE on tactus_audit() granted to PUBLIC',
      ddl: ['grant execute on function public.tactus_audit() to public'],
      expected: [
        'public.tactus_audit(): PUBLIC has EXECUTE',
        `public.tactus_audit(): ${ROLES.app} has EXECUTE`,
      ],
    },
    {
      name: 'EXECUTE on tactus_audit() granted to tactus_app',
      ddl: [`grant execute on function public.tactus_audit() to ${ROLES.app}`],
      expected: [`public.tactus_audit(): ${ROLES.app} has EXECUTE`],
    },
  ]) {
    dbTest(name, async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      for (const statement of ddl) await migrator.query(statement);
      expect(await checkAuditCoverage(migrator)).toEqual(expected);
      expect(await checkAuditCoverage(app)).toEqual(expected);
    });
  }
});
