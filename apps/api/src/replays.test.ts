import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import {
  createMessageTemplateCommand,
  createReminderRuleCommand,
  createReportScheduleCommand,
  cronHandlers,
  installReminderPresetCommand,
  postgresError,
  recordAttendanceCommand,
  recordRsvpCommand,
  runCommand,
  setEventStatusCommand,
  taskHandlers,
  transitionProductionCommand,
  type CommandContext,
} from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import { encodeInstant, schema, uuidv7 } from '@tactus/db';
import {
  RehearsalDebrief,
  type OutboundMail,
  type ReminderTrigger,
} from '@tactus/domain';
import * as notify from '@tactus/notify';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_EVENT_TYPES,
  ORG_A_LEAVES,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  ORG_A_PRODUCTIONS,
  ORG_B,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  POLICY_EVENTS,
  seedAuditions,
  seedCustomFields,
  seedDebriefCanaries,
  seedLeave,
  seedOrgs,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from './app.ts';
import { setupWithDb } from './fixtures/app.ts';
import { registerAuthFixture } from './fixtures/auth.ts';
import { counts } from './fixtures/counts.ts';
import { ADMIN, MEMBER, orgRequest, seedOrgLogins } from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';
import { productReports } from './reports.ts';

afterEach(() => vi.restoreAllMocks());
const instant = Temporal.Instant.from('2026-03-03T23:30:00Z');
const later = instant.add({ hours: 30 * 24 });
const cadence = { weekdays: [2], time: '18:30' };
const eventId = ORG_A_EVENTS.spring.rehearsal1;
const event = { type: 'event', id: eventId };
const production = { type: 'production', id: ORG_A_PRODUCTIONS.spring };
const offsetMinutes = -10050; // 2026-03-10 23:00 UTC, across a DST change
const recurring: ReminderTrigger = {
  kind: 'recurring',
  cadence,
  contextProduction: null,
  contextEventTypeIds: null,
};
const relative: ReminderTrigger = {
  kind: 'event_relative',
  offsetMinutes,
  eventTypeIds: null,
};
const start: ReminderTrigger = {
  kind: 'production_start_relative',
  offsetMinutes,
  ensembleId: null,
};
const ids = ORG_A_PEOPLE.map((p) => p.id);
const people = { kind: 'people', ids };
const overlap = { kind: 'or', of: [people, people] };
const post = (
  target: unknown,
  asOf = instant.toString(),
  headers: Record<string, string> = {},
) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ target, asOf }),
});
const result = z.object({ capturedMailIds: z.array(z.uuid()) }).loose();

function context(orgId: string, at: Temporal.Instant): CommandContext {
  const clock = new FixedClock(at);
  return {
    ...timeContext(clock, null),
    actor: { kind: 'person', id: ADMIN },
    orgId,
    requestId: uuidv7(clock),
    source: 'admin',
  };
}

async function setup(freshDb: FreshDb, wall = SYNTHETIC_NOW) {
  const db = await seedOrgLogins(freshDb);
  await seedOrgs(db, { live: [ORG_B] });
  await seedLeave(db);
  const fixture = setupWithDb(freshDb);
  const { app, pool, clock, deps } = fixture;
  vi.spyOn(clock, 'now').mockReturnValue(wall);
  const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
  const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
  const before = instant.subtract({ minutes: 1 });
  async function schedule(active = true, orgId = ORG_A) {
    const person = orgId === ORG_A ? ids[0] : ORG_B_PEOPLE[0]?.id;
    const row = await runCommand(
      pool,
      context(orgId, before),
      createReportScheduleCommand,
      {
        name: 'Report',
        kind: 'rsvp_list',
        active,
        cadence,
        recipients: [
          {
            kind: 'audience',
            expression: { version: 1, root: { kind: 'people', ids: [person] } },
          },
        ],
        replyToPositionId:
          orgId === ORG_A ? ORG_A_POSITIONS.sectionLeader : null,
      },
      { reports: deps.reports },
    );
    return { kind: 'report_schedule', id: row.id };
  }
  async function rule(
    trigger: ReminderTrigger,
    patch: Record<string, unknown> = {},
    orgId = ORG_A,
  ) {
    const ctx = context(orgId, before);
    const name = trigger.kind;
    const { templateId } = await runCommand(
      pool,
      ctx,
      createMessageTemplateCommand,
      {
        kind: trigger.kind,
        name,
        subject: 'Hi {{ recipient.first_name }}',
        body:
          trigger.kind === 'event_relative'
            ? '{{ event.title }} {{ recipient.rsvp }}'
            : 'Synthetic reminder',
      },
    );
    const root =
      orgId === ORG_A
        ? overlap
        : { kind: 'people', ids: ORG_B_PEOPLE.map((p) => p.id) };
    const row = await runCommand(pool, ctx, createReminderRuleCommand, {
      name,
      trigger,
      templateId,
      audience: { version: 1, root },
      capCount: 2,
      ...patch,
    });
    return { kind: 'reminder_rule', id: row.id };
  }
  async function replay(
    target: unknown,
    asOf = instant.toString(),
    request = admin,
  ) {
    const response = await request('replays', post(target, asOf));
    expect(response.status).toBe(200);
    const value = result.parse(await response.json());
    expect(value).toMatchObject({
      target,
      asOf: encodeInstant(Temporal.Instant.from(asOf)),
      outcome: value.capturedMailIds.length ? 'captured' : 'nothing_to_send',
      recipientCount: value.capturedMailIds.length,
    });
    return value;
  }
  async function captured(orgId = ORG_A) {
    return asTenant(
      db,
      orgId,
      async () =>
        (
          await db.query(
            'select * from captured_mail where org_id=$1 order by id',
            [orgId],
          )
        ).rows as Record<string, unknown>[],
    );
  }
  async function events() {
    return asTenant(
      db,
      ORG_A,
      async () =>
        (
          await db.query(
            "select payload,actor_id,source from domain_event where org_id=$1 and type='scheduled_run.replayed' order by id",
            [ORG_A],
          )
        ).rows as unknown[],
    );
  }
  return {
    ...fixture,
    admin,
    other,
    db,
    rule,
    schedule,
    replay,
    captured,
    events,
  };
}

dbTest(
  'scheduled report and all reminder triggers replay the same email after later answers and marks',
  async ({ freshDb }) => {
    const f = await setup(freshDb, later);
    const { db, pool, deps, logger } = f;
    await asTenant(db, ORG_A, async () => {
      await db.query(
        'delete from rsvp where org_id=$1 and org_person_id=$2 and event_id=$3',
        [ORG_A, ids[0], eventId],
      );
      await db.query(
        'delete from attendance where org_id=$1 and org_person_id=$2 and event_id=$3',
        [ORG_A, ids[0], eventId],
      );
    });
    const eventRule = await f.rule(relative);
    const productionRule = await f.rule(start, {
      audience: {
        version: 1,
        root: {
          kind: 'or',
          of: [
            { kind: 'people', ids: [ids[1]] },
            {
              kind: 'attended',
              event: eventId,
              values: { categories: ['present'] },
            },
          ],
        },
      },
    });
    const productionTarget = { ...productionRule, subject: production };
    const targets = [
      await f.schedule(),
      await f.rule(recurring, {
        audience: {
          version: 1,
          root: {
            kind: 'notResponded',
            target: {
              production: { kind: 'id', id: production.id },
              match: 'any',
              upcoming: true,
            },
          },
        },
      }),
      { ...eventRule, subject: event },
      productionTarget,
    ];
    const ctx = context(ORG_A, instant);
    const runner = createJobRunner({
      pool,
      clock: ctx.clock,
      log: logger,
      taskHandlers,
      cronHandlers,
      reports: deps.reports,
      notifyConfig: {
        appOrigin: deps.appOrigin,
        mailDomain: 'mail.example.test',
      },
    });
    const tick = runner.options.taskList['notify.org_tick'];
    if (!tick) throw new Error('Missing org tick');
    await tick(
      {
        orgId: ORG_A,
        actor: ctx.actor,
        requestId: ctx.requestId,
        payload: { tickAt: instant.toString() },
      },
      { job: { id: '1', attempts: 1, max_attempts: 5 } } as Parameters<
        typeof tick
      >[1],
    );
    const scheduled = await asTenant(
      db,
      ORG_A,
      async () =>
        (
          await db.query<{ origin_id: string; email: OutboundMail }>(
            'select origin_id,email from notification where org_id=$1 and email is not null order by recipient_org_person_id',
            [ORG_A],
          )
        ).rows,
    );
    expect(new Set(scheduled.map((row) => row.origin_id))).toEqual(
      new Set(targets.map((t) => t.id)),
    );
    const who = { orgPersonId: ids[0], eventId };
    await runCommand(pool, context(ORG_A, later), recordRsvpCommand, {
      ...who,
      source: 'self',
      value: 'yes',
    });
    await runCommand(pool, context(ORG_A, later), recordAttendanceCommand, {
      ...who,
      source: 'admin',
      attendanceValueDefId: ORG_A_ATTENDANCE_VALUES.present,
    });
    const reports = vi.spyOn(notify, 'planReportRun');
    const reminders = vi.spyOn(notify, 'planReminderRun');
    for (const target of targets) {
      const expected = scheduled.filter((row) => row.origin_id === target.id);
      const { capturedMailIds } = await f.replay(target);
      expect(capturedMailIds).toHaveLength(expected.length);
      const rows = await f.captured();
      for (const [index, { email }] of expected.entries()) {
        const row = rows.find((item) => item['id'] === capturedMailIds[index]);
        expect(row).toMatchObject({
          origin_id: target.id,
          origin: target.kind === 'report_schedule' ? 'report' : 'reminder',
          reason: 'replay',
          idempotency_key: null,
          subject: email.subject,
          text_body: email.text,
          html_body: email.html,
          from_header:
            '"' + String(email.from.name) + '" <' + email.from.address + '>',
          reply_to: email.replyTo?.map((addr) => addr.address),
          intended_recipients: email.to.map((addr) => addr.address),
        });
        expect(JSON.stringify(row)).not.toContain('replay-inert-token');
      }
    }
    expect(reports).toHaveBeenCalledOnce();
    expect(reminders).toHaveBeenCalledTimes(3);
    for (const call of [...reports.mock.calls, ...reminders.mock.calls])
      expect(call[4].tokens).toBe(notify.inertTokenMinter);
    // The alto always qualifies. The linked person joins only at the mark's recorded instant.
    expect(
      await f.replay(
        productionTarget,
        later.subtract({ microseconds: 1 }).toString(),
      ),
    ).toMatchObject({ recipientCount: 1 });
    expect(await f.replay(productionTarget, later.toString())).toMatchObject({
      recipientCount: 2,
    });
    // Tighten the current rule. Its scheduled notifications count at T but
    // remain invisible even one microsecond earlier. Captures never count.
    const path = 'reminder-rules/' + eventRule.id;
    const { id, ...fields } = z
      .object({ id: z.uuid() })
      .loose()
      .parse(await (await f.admin(path)).json());
    expect(id).toBe(eventRule.id);
    expect(
      (
        await f.admin(path, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...fields, capCount: 1 }),
        })
      ).status,
    ).toBe(200);
    const target = { ...eventRule, subject: event };
    expect(await f.replay(target)).toMatchObject({
      recipientCount: 0,
      suppressed: { leave: 0, cap: 4 },
    });
    expect(
      await f.replay(target, instant.subtract({ microseconds: 1 }).toString()),
    ).toMatchObject({ recipientCount: 2, suppressed: { leave: 0, cap: 0 } });
    expect(f.mail.sent).toEqual([]);
  },
);

dbTest(
  'debrief replays capture the historical totals for authorized recipients only',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    const notes = [
      canary('rsvp'),
      canary('mark'),
      canary('reason'),
      canary('audition'),
    ] as const;
    await seedDebriefCanaries(db, notes);
    const { deps, mail, logs } = setupWithDb(freshDb);
    const app = createApp({ ...deps, reports: productReports() });
    registerAuthFixture(app, deps);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const created = await admin('report-schedules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Synthetic debrief',
        kind: 'rehearsal_debrief',
        active: false,
        cadence,
        recipients: [
          {
            kind: 'audience',
            expression: {
              version: 1,
              root: { kind: 'people', ids: ids.slice(0, 2) },
            },
          },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await created.json());
    // The rehearsal has ended, but its marks were recorded two days later.
    const asOf = '2026-10-09T03:00:00Z';
    const path = 'reports/rehearsal-debrief';
    const historical = await admin(path, { headers: { 'Tactus-As-Of': asOf } });
    const report = RehearsalDebrief.parse(await historical.json());
    expect(report.event.id).toBe(POLICY_EVENTS.marked.r1);
    const current = await admin(path + '?eventId=' + report.event.id);
    expect(
      RehearsalDebrief.parse(await current.json()).tonight.totals,
    ).not.toEqual(report.tonight.totals);
    const replay = await admin(
      'replays',
      post({ kind: 'report_schedule', id }, asOf),
    );
    expect(replay.status).toBe(200);
    const { capturedMailIds } = result
      .extend({ capturedMailIds: z.tuple([z.uuid()]) })
      .parse(await replay.json());
    const captured = await admin('captured-mail/' + capturedMailIds[0]);
    expect(captured.status).toBe(200);
    const body: unknown = await captured.json();
    const { columns, totals } = report.tonight;
    expectNoCanaries([body, logs.text()], notes);
    expect(body).toMatchObject({
      origin: 'report',
      originId: id,
      reason: 'replay',
      asOf,
      intendedRecipients: ['linked@example.test'],
    });
    const { subject, textBody } = z
      .object({ subject: z.string(), textBody: z.string() })
      .parse(body);
    expect(subject).toContain(report.event.title);
    expect(textBody).toContain(
      'Total | ' + columns.map(({ key }) => totals[key]).join(' | '),
    );
    expect(mail.sent).toEqual([]);
  },
);

dbTest(
  'invariants 16 and 22: inactive targets, no duplicate recipients, no jobs or delivery in either org',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { admin, other, db, rule, schedule, replay } = f;
    const report = await schedule(false);
    const reminder = {
      ...(await rule(relative, { active: false })),
      subject: event,
    };
    const live = await rule(recurring, {}, ORG_B);
    expect(
      (
        await admin('mail-allowlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address: 'linked@example.test' }),
        })
      ).status,
    ).toBe(201);
    const stable = async () =>
      (await counts(db)).map((row) =>
        Object.fromEntries(
          Object.entries(row ?? {}).filter(
            ([name]) =>
              !['captured_mail', 'domain_event', 'audit_log'].includes(name),
          ),
        ),
      );
    // A debounced refresh can update an existing job without changing its count.
    const queue = async () =>
      (
        await db.query<Record<string, unknown>>(
          'select * from graphile_worker.jobs order by id',
        )
      ).rows;
    const jobs = await queue();
    const before = await stable();
    const at = '2026-03-01T22:00:00-05:00';
    expect(await replay(report, at)).toMatchObject({
      recipientCount: 1,
      noAddress: 0,
      suppressed: { leave: 0, cap: 0 },
    });
    const result = await replay(reminder, at);
    expect(result).toMatchObject({
      recipientCount: 2,
      noAddress: 2,
      suppressed: { leave: 0, cap: 0 },
    });
    expect(await replay(live, at, other)).toMatchObject({
      recipientCount: 1,
      noAddress: 1,
    });
    expect(await stable()).toEqual(before);
    expect(await queue()).toEqual(jobs);
    expect(f.mail.sent).toEqual([]);
    expect(await f.captured(ORG_B)).toMatchObject([
      { reason: 'replay', intended_recipients: ['soprano@example.test'] },
    ]);
    const rows = await f.captured();
    expect(rows).toHaveLength(3);
    const page = await admin(
      'captured-mail?reason=replay&originId=' + reminder.id,
      { headers: { 'Tactus-As-Of': at } },
    );
    expect(page.status).toBe(200);
    const { items } = z
      .object({
        items: z.array(
          z.object({ id: z.uuid(), asOf: z.string(), capturedAt: z.string() }),
        ),
      })
      .parse(await page.json());
    expect(items.map((i) => i.id).sort()).toEqual(
      result.capturedMailIds.toSorted(),
    );
    for (const item of items)
      expect(item).toMatchObject({
        asOf: Temporal.Instant.from(at).toString(),
        capturedAt: SYNTHETIC_NOW.toString(),
      });
  },
);

dbTest(
  'an off-cadence nag replay skips empty lists at the exact RSVP cutoff and reports only leave and cap',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const ctx = context(ORG_A, SYNTHETIC_NOW);
    const { rule } = await runCommand(
      f.pool,
      ctx,
      installReminderPresetCommand,
      {
        preset: 'unanswered_rsvp_nag',
        overrides: { contextEventTypeIds: [ORG_A_EVENT_TYPES.concert] },
      },
    );
    const target = { kind: 'reminder_rule', id: rule.id };
    // The linked member still has unanswered rehearsals but the concert is
    // the only date in the filtered list. The alto hasn't replied to it.
    await runCommand(f.pool, ctx, recordRsvpCommand, {
      orgPersonId: ids[0],
      eventId: ORG_A_EVENTS.winter.concert,
      source: 'self',
      value: 'yes',
    });
    const before = SYNTHETIC_NOW.subtract({ microseconds: 1 });
    expect(await f.replay(target, before.toString())).toMatchObject({
      recipientCount: 2,
    });
    const at = await f.replay(target, SYNTHETIC_NOW.toString());
    expect(at).toMatchObject({ recipientCount: 1, noAddress: 0 });
    expect(at['suppressed']).toEqual({ leave: 0, cap: 0 });
    expect(
      (await f.captured()).find((row) => row['id'] === at.capturedMailIds[0]),
    ).toMatchObject({ intended_recipients: ['alto@example.test'] });
  },
);

dbTest(
  'as-of responses, imported answers, approval cutoff and duplicate audience matches',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { db, rule, replay } = f;
    await asTenant(db, ORG_A, async () => {
      // Two member answers straddle T. The third person's later import is visible at T.
      await db.query(
        "update rsvp set source='self', recorded_at=case when org_person_id=$1 then $2::timestamptz else $3::timestamptz end where org_id=$4 and org_person_id in ($1,$5)",
        [
          ids[0],
          later.toString(),
          instant.subtract({ seconds: 1 }).toString(),
          ORG_A,
          ids[1],
        ],
      );
      await db.query(
        "update org_person set email='tenor@example.test' where org_id=$1 and id=$2",
        [ORG_A, ids[2]],
      );
      await db.query(
        "update leave set starts_on='2026-03-10',ends_on='2026-03-10',status='approved',approver_org_person_id=$1,approved_at=case when id=$2 then $3::timestamptz else $4::timestamptz end where org_id=$5 and id in ($2,$6)",
        [
          ids[3],
          ORG_A_LEAVES.linApproved,
          instant.subtract({ minutes: 1 }).toString(),
          later.toString(),
          ORG_A,
          ORG_A_LEAVES.tenorRequested,
        ],
      );
    });
    const unanswered = {
      kind: 'notResponded',
      target: {
        production: { kind: 'id', id: production.id },
        match: 'any',
        upcoming: true,
      },
    };
    const reminder = await rule(recurring, {
      audience: {
        version: 1,
        root: { kind: 'and', of: [overlap, unanswered] },
      },
    });
    expect(await replay(reminder)).toMatchObject({
      recipientCount: 1,
      noAddress: 0,
    });
    expect(await f.captured()).toMatchObject([
      { intended_recipients: ['linked@example.test'] },
    ]);
    const target = { ...(await rule(relative)), subject: event };
    const result = await replay(target);
    expect(result).toMatchObject({
      recipientCount: 2,
      noAddress: 1,
      suppressed: { leave: 1, cap: 0 },
    });
    const rows = (await f.captured()).filter(
      (row) => row['origin_id'] === target.id,
    );
    expect(rows).toHaveLength(2);
    // The fixed clock gives both UUIDs the same timestamp. Only the response
    // guarantees plan order.
    expect(
      result.capturedMailIds.map((id) => rows.find((row) => row['id'] === id)),
    ).toMatchObject([
      { intended_recipients: ['alto@example.test'] },
      { intended_recipients: ['tenor@example.test'] },
    ]);
  },
);

dbTest(
  'relative replays respect event type and ensemble filters even off cadence',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const concerts = await f.rule({
      ...relative,
      eventTypeIds: [ORG_A_EVENT_TYPES.concert],
    });
    const chamber = await f.rule({
      ...start,
      ensembleId: ORG_A_ENSEMBLES.chamber,
    });
    for (const target of [
      { ...concerts, subject: event },
      { ...chamber, subject: production },
    ]) {
      expect(await f.replay(target)).toMatchObject({
        outcome: 'nothing_to_send',
        capturedMailIds: [],
        noAddress: 0,
        suppressed: { leave: 0, cap: 0 },
      });
    }
    expect(await f.captured()).toEqual([]);
    expect(
      await f.replay({
        ...concerts,
        subject: { type: 'event', id: ORG_A_EVENTS.spring.concert },
      }),
    ).toMatchObject({ recipientCount: 2 });
  },
);

dbTest(
  'cancelled events, cancelled productions and productions without a first event produce no replay mail',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const events = await f.rule(relative);
    const productions = await f.rule(start);
    const ctx = context(ORG_A, SYNTHETIC_NOW);
    const winter = ORG_A_EVENTS.winter;
    await runCommand(f.pool, ctx, transitionProductionCommand, {
      productionId: ORG_A_PRODUCTIONS.winter,
      to: 'cancelled',
    });
    for (const id of Object.values(ORG_A_EVENTS.gig)) {
      await runCommand(f.pool, ctx, setEventStatusCommand, {
        eventId: id,
        status: 'cancelled',
      });
    }
    for (const target of [
      { ...events, subject: { type: 'event', id: ORG_A_EVENTS.gig.first } },
      { ...events, subject: { type: 'event', id: winter.rehearsal1 } },
      {
        ...productions,
        subject: { type: 'production', id: ORG_A_PRODUCTIONS.winter },
      },
      {
        ...productions,
        subject: { type: 'production', id: ORG_A_PRODUCTIONS.gig },
      },
    ]) {
      expect(await f.replay(target)).toMatchObject({
        outcome: 'nothing_to_send',
        recipientCount: 0,
        capturedMailIds: [],
      });
    }
    expect(await f.captured()).toEqual([]);
    expect(await f.events()).toHaveLength(4);
  },
);

dbTest(
  'nothing to send emits once, a writing planner fails read-only with 25006 and leaves no trace',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const target = await f.schedule();
    const { reports } = f.deps;
    const kind = reports.get('rsvp_list');
    if (!kind) throw new Error('Missing synthetic report');
    const lookup = vi.spyOn(reports, 'get');
    lookup.mockReturnValueOnce({
      ...kind,
      plan: () => Promise.resolve({ send: false as const }),
    });
    expect(await f.replay(target)).toMatchObject({
      outcome: 'nothing_to_send',
      capturedMailIds: [],
      recipientCount: 0,
    });
    const payload = {
      targetKind: target.kind,
      targetId: target.id,
      asOf: instant.toString(),
      capturedCount: 0,
    };
    expect(await f.events()).toEqual([
      { payload, actor_id: ADMIN, source: 'admin' },
    ]);
    expect(f.logs.records()).toContainEqual(
      expect.objectContaining({
        ...payload,
        asOf: encodeInstant(instant),
        msg: 'scheduled run replayed',
      }),
    );
    let state;
    lookup.mockReturnValueOnce({
      ...kind,
      async plan(ctx, tx) {
        try {
          await tx.insert(schema.mailAllowlistEntry).values({
            orgId: ctx.orgId,
            id: uuidv7(ctx.clock),
            address: 'planner@example.test',
            createdAt: ctx.clock.now(),
          });
        } catch (error) {
          state = postgresError(error)?.code;
          throw error;
        }
        return { send: false as const };
      },
    });
    const before = await counts(f.db);
    const response = await f.admin('replays', post(target));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      type: problemTypeUri('internal-error'),
    });
    expect(state).toBe('25006');
    expect(await counts(f.db)).toEqual(before);
    expect(await f.captured()).toEqual([]);
  },
);

dbTest(
  'admin only, invariant 16, foreign targets and subjects, closed rejection codes and private validation errors',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { admin, app, rule, schedule } = f;
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const eventRule = await rule(relative);
    const productionRule = await rule(start);
    const weekly = await rule(recurring);
    expect((await member('replays', post(weekly))).status).toBe(403);
    const guarded = await admin(
      'replays',
      post(weekly, instant.toString(), { 'Tactus-As-Of': instant.toString() }),
    );
    expect(guarded.status).toBe(409);
    expect(await guarded.json()).toMatchObject({
      type: problemTypeUri('time-travel-read-only'),
    });
    for (const target of [
      await schedule(true, ORG_B),
      await rule(recurring, {}, ORG_B),
    ])
      expect((await admin('replays', post(target))).status).toBe(404);
    // Even a disallowed or mismatched subject must be visible before the
    // rule can report a validation error.
    for (const target of [eventRule, productionRule, weekly]) {
      for (const subject of [
        { type: 'event', id: ORG_B_EVENTS.spring.rehearsal1 },
        { type: 'production', id: ORG_B_PRODUCTIONS.spring },
        { type: 'event', id: uuidv7(f.clock) },
        { type: 'production', id: uuidv7(f.clock) },
      ]) {
        const response = await admin('replays', post({ ...target, subject }));
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({
          type: problemTypeUri('not-found'),
        });
      }
    }
    for (const [target, code] of [
      [eventRule, 'replay_subject_required'],
      [productionRule, 'replay_subject_required'],
      [{ ...weekly, subject: event }, 'replay_subject_not_allowed'],
      [{ ...eventRule, subject: production }, 'replay_subject_type_mismatch'],
      [{ ...productionRule, subject: event }, 'replay_subject_type_mismatch'],
    ] as const) {
      const res = await admin('replays', post(target));
      expect(res.status).toBe(422);
      const data: unknown = await res.json();
      expect(data).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code,
      });
      expect(JSON.stringify(data)).not.toContain(target.id);
    }
    for (const value of [
      SYNTHETIC_NOW.add({ microseconds: 1 }).toString(),
      '1969-12-31T23:59:59Z',
      '2026-01-01T00:00:00',
      'invalid-private-input',
    ]) {
      const res = await admin('replays', post(weekly, value));
      expect(res.status).toBe(422);
      const data: unknown = await res.json();
      expect(data).toMatchObject({
        type: problemTypeUri('validation-failed'),
        errors: [{ pointer: '/body/asOf' }],
      });
      expect(JSON.stringify(data)).not.toContain(value);
    }
    for (const target of [
      { ...weekly, kind: 'unknown_private_kind' },
      { ...eventRule, subject: { type: 'task', id: eventId } },
    ]) {
      const res = await admin('replays', post(target));
      expect(res.status).toBe(422);
      const data: unknown = await res.json();
      expect(data).toMatchObject({ type: problemTypeUri('validation-failed') });
      expect(JSON.stringify(data)).not.toMatch(/unknown_private_kind|task/);
    }
    expect(await f.events()).toEqual([]);
    expect(await f.captured()).toEqual([]);
  },
);

dbTest(
  'invariants 10 and 21: replay captures and logs omit sensitive columns',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await seedCustomFields(f.db);
    await seedAuditions(f.db);
    const secrets: string[] = [];
    await asTenant(f.db, ORG_A, async () => {
      for (const [table, column] of [
        ['org_person', 'custom'],
        ['production', 'custom'],
        ['event', 'custom'],
        ['audition', 'audition_notes'],
        ['attendance', 'attendance_note'],
        ['leave', 'leave_reason'],
        ['rsvp', 'note'],
      ] as const) {
        const secret = canary(table);
        secrets.push(secret);
        const rows = await f.db.query(
          'update ' +
            table +
            ' set ' +
            column +
            '=$1 where org_id=$2 returning ' +
            column,
          [column === 'custom' ? { emergency_contact: secret } : secret, ORG_A],
        );
        expect(JSON.stringify(rows.rows)).toContain(secret);
      }
    });
    for (const target of [
      await f.schedule(),
      { ...(await f.rule(relative)), subject: event },
      { ...(await f.rule(start)), subject: production },
    ])
      await f.replay(target);
    const rows = await f.captured();
    expect(rows).toHaveLength(5);
    expectNoCanaries(
      [rows, await f.events(), f.logs.text(), f.logs.records()],
      secrets,
    );
    expect(f.logs.text()).not.toContain('linked@example.test');
  },
);
