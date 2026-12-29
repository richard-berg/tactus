import {
  uuidv7,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  schema,
  WIPE_POLICY,
} from '@tactus/db';
import { FixedClock } from '@tactus/clock';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_PEOPLE,
  ORG_B_PEOPLE,
  seedOrgs,
  SYNTHETIC_NOW,
} from './fixtures/index.ts';
import {
  CHANNELS,
  TRIGGER_KINDS,
  ReminderCategory,
  ReminderUrgency,
  REMINDER_OUTCOMES,
  REPORT_OUTCOMES,
  REPORT_ERROR_KINDS,
  DELIVERY_STATUSES,
  DELIVERY_ERROR_KINDS,
  MAIL_ERROR_CODES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_ORIGINS,
  NOTIFICATION_SUBJECTS,
  URGENCIES,
  TEMPLATE_KINDS,
} from '@tactus/domain';
import { expect } from 'vitest';
import { dbTest } from './index.ts';

dbTest(
  'message_template is classified, audited, isolated, and enforces the domain kinds',
  async ({ db }) => {
    expect(checkSchema(schema)).toEqual([]);
    expect(await checkRlsCoverage(db)).toEqual([]);
    expect(await checkAuditCoverage(db)).toEqual([]);
    expect(WIPE_POLICY['message_template']).toBe('purge');
    const { rows } = await db.query<{ definition: string }>(
      "select pg_get_constraintdef(oid) as definition from pg_constraint where conname='message_template_kind_check'",
    );
    const definition = rows[0]?.definition ?? '';
    expect(
      [...definition.matchAll(/'([^']+)'::text/g)].map((match) => match[1]),
    ).toEqual(TEMPLATE_KINDS);
  },
);

dbTest('notification CHECK lists exactly match the domain', async ({ db }) => {
  for (const [name, values] of [
    ['reminder_rule_trigger_kind_check', TRIGGER_KINDS],
    ['reminder_rule_category_check', ReminderCategory.options],
    ['reminder_rule_urgency_check', ReminderUrgency.options],
    ['reminder_run_subject_type_check', NOTIFICATION_SUBJECTS],
    ['reminder_run_outcome_check', REMINDER_OUTCOMES],
    ['report_run_outcome_check', REPORT_OUTCOMES],
    ['report_run_error_kind_check', REPORT_ERROR_KINDS],
    ['notification_category_check', NOTIFICATION_CATEGORIES],
    ['notification_origin_check', NOTIFICATION_ORIGINS],
    ['notification_subject_type_check', NOTIFICATION_SUBJECTS],
    ['notification_urgency_check', URGENCIES],
    ['notification_delivery_channel_check', CHANNELS],
    ['notification_delivery_status_check', DELIVERY_STATUSES],
    ['notification_delivery_error_kind_check', DELIVERY_ERROR_KINDS],
    ['notification_delivery_error_code_check', MAIL_ERROR_CODES],
  ] as const) {
    const { rows } = await db.query<{ definition: string }>(
      'select pg_get_constraintdef(oid) as definition from pg_constraint where conname=$1',
      [name],
    );
    expect(
      Array.from(
        (rows[0]?.definition ?? '').matchAll(/'([^']+)'/g),
        (m) => m[1],
      ),
      name,
    ).toEqual(values);
  }
  expect(WIPE_POLICY['notification']).toBe('purge');
  expect(WIPE_POLICY['notification_delivery']).toBe('purge');
});

dbTest(
  'invariants 1 and 22: notification foreign keys, isolation, CHECKs and per-tenant uniqueness',
  async ({ freshDb }) => {
    await seedOrgs(await freshDb.migrator());
    const app = await freshDb.app();
    const db = drizzle({ client: app });
    const { notification: n, notificationDelivery: d } = schema;
    const clock = new FixedClock(SYNTHETIC_NOW);
    const id = () => uuidv7(clock);
    const write = <T>(fn: () => Promise<T>) => asTenant(app, ORG_A, fn);
    const row: typeof n.$inferInsert = {
      orgId: ORG_A,
      id: id(),
      recipientOrgPersonId: ORG_A_PEOPLE[0]?.id ?? '',
      category: 'tasks',
      urgency: 'normal',
      origin: 'report',
      originId: id(),
      runId: id(),
      payload: { title: 'Task', summary: 'Details' },
      createdAt: SYNTHETIC_NOW,
    };
    const delivery: typeof d.$inferInsert = {
      orgId: ORG_A,
      id: id(),
      notificationId: row.id,
      channel: 'email',
      status: 'queued',
      updatedAt: SYNTHETIC_NOW,
    };
    const fk = { cause: { code: '23503' } };
    const check = { cause: { code: '23514' } };
    const unique = { cause: { code: '23505' } };
    const insert = (patch: Record<string, unknown>) =>
      write(async () => db.insert(n).values({ ...row, ...patch }));
    const deliver = (patch: Record<string, unknown>) =>
      write(async () => db.insert(d).values({ ...delivery, ...patch }));
    for (const patch of [
      { category: 'other' },
      { urgency: 'other' },
      { origin: 'list' },
      { subjectId: id() },
      { subjectType: 'event' },
      { subjectId: id(), subjectType: 'other' },
      { payload: { title: 'x'.repeat(201), summary: '' } },
      { payload: { title: '', summary: 'x'.repeat(501) } },
    ]) {
      await expect(insert(patch)).rejects.toMatchObject(check);
    }
    await expect(
      insert({ recipientOrgPersonId: ORG_B_PEOPLE[0]?.id }),
    ).rejects.toMatchObject(fk);
    await insert({});
    await expect(insert({ id: id() })).rejects.toMatchObject(unique);
    const foreignId = id();
    const captureId = id();
    await asTenant(app, ORG_B, async () => {
      expect(await db.select().from(n)).toEqual([]);
      await db.insert(n).values({
        ...row,
        orgId: ORG_B,
        id: foreignId,
        recipientOrgPersonId: ORG_B_PEOPLE[0]?.id ?? '',
      });
      await db.insert(schema.capturedMail).values({
        orgId: ORG_B,
        id: captureId,
        origin: 'report',
        reason: 'not_allowlisted',
        intendedRecipients: ['blocked@example.org'],
        fromHeader: 'notify@example.org',
        replyTo: [],
        subject: 'Report',
        textBody: 'Tasks',
        headers: {},
        capturedAt: SYNTHETIC_NOW,
      });
    });
    for (const patch of [
      { channel: 'other' },
      { status: 'other' },
      { errorKind: 'other' },
      { errorCode: 'other' },
      { attempts: -1 },
    ])
      await expect(deliver(patch)).rejects.toMatchObject(check);
    await expect(deliver({ notificationId: foreignId })).rejects.toMatchObject(
      fk,
    );
    await expect(deliver({ capturedMailId: captureId })).rejects.toMatchObject(
      fk,
    );
    await deliver({});
    await expect(deliver({ id: id() })).rejects.toMatchObject(unique);
    await asTenant(app, ORG_B, async () => {
      expect(await db.select().from(d)).toEqual([]);
    });
  },
);
