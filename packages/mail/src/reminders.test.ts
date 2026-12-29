import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import {
  createEnsembleCommand,
  createMessageTemplateCommand,
  defineCommand,
  installReminderPresetCommand,
  createReminderRuleCommand,
  previewMessageTemplate,
  runCommand,
  runReminderRuleCommand,
  deleteReminderRuleCommand,
  setEventStatusCommand,
  transitionProductionCommand,
  updateEnsembleCommand,
  updateEventCommand,
  updateEventTypeCommand,
  updateProductionCommand,
  withReadTransaction,
  type CommandDefinition,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, uuidv7 } from '@tactus/db';
import type { ReminderTrigger } from '@tactus/domain';
import {
  findOccurrences,
  inertTokenMinter,
  planReminderRun,
  relativeOccurrence,
  type Occurrence,
  type ReminderRuleRow,
} from '@tactus/notify';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_ENSEMBLES,
  ORG_A_PEOPLE,
  ORG_B_PEOPLE,
  ORG_A_POSITIONS,
  ORG_A_EVENTS,
  ORG_A_PRODUCTIONS,
  ORG_A_EVENT_TYPES,
  ORG_A_LEAVES,
  ORG_A_APPLICANT,
  ORG_A_AUDITIONS,
  ORG_A_AUDITION_STAGES,
  ORG_A_ROSTER_STATES,
  ORG_A_SEASONS,
  seedAuditions,
  seedLeave,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { expectNoCanaries } from '@tactus/observability/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, and, inArray, sql } from 'drizzle-orm';
import {
  setupNotifications,
  plantReminderCanaries,
} from './fixtures/notifications.ts';
import { setupReports } from './fixtures/reports.ts';

const instant = (s: string) => Temporal.Instant.from(s);
const first = instant('2026-11-10T00:00:00Z');
const tuesday = instant('2026-11-03T12:30:00Z');
const event: ReminderTrigger = {
  kind: 'event_relative',
  offsetMinutes: -1440,
  eventTypeIds: [ORG_A_EVENT_TYPES.rehearsal],
};
const production: ReminderTrigger = {
  kind: 'production_start_relative',
  ensembleId: null,
  offsetMinutes: -14 * 1440,
};
const weekly: ReminderTrigger = {
  kind: 'recurring',
  cadence: { weekdays: [2], time: '07:30' },
  contextProduction: { kind: 'current' },
  contextEventTypeIds: null,
};
const ids = ORG_A_PEOPLE.map((p) => p.id);
const people = { kind: 'people', ids };
const audience = { version: 1, root: { kind: 'or', of: [people, people] } };
const config = {
  appOrigin: 'https://app.example.org',
  mailDomain: 'mail.example.org',
};

async function setup(f: Awaited<ReturnType<typeof setupNotifications>>) {
  const { client, pool, ctx } = f;
  const worker = await setupReports(f);
  await seedLeave(client);
  async function create(
    name: string,
    trigger: ReminderTrigger,
    patch: Record<string, unknown> = {},
    body = 'Hello {{ recipient.first_name }}',
  ) {
    const { templateId } = await runCommand(
      pool,
      ctx,
      createMessageTemplateCommand,
      {
        name,
        kind: trigger.kind,
        subject: 'Reminder for {{ recipient.first_name }}',
        body,
      },
    );
    return runCommand(pool, ctx, createReminderRuleCommand, {
      name,
      templateId,
      trigger,
      audience,
      ...patch,
    });
  }
  const readRuns = () =>
    withReadTransaction(pool, ctx, (tx) =>
      tx.select().from(schema.reminderRun).orderBy(schema.reminderRun.firesAt),
    );
  const occurrences = (
    rule: ReminderRuleRow,
    after: Temporal.Instant,
    upTo: Temporal.Instant,
  ) =>
    withReadTransaction(pool, ctx, (tx) =>
      findOccurrences(tx, ctx, rule, { after, upTo }),
    );
  async function scheduledAt(rule: ReminderRuleRow, firesAt: Temporal.Instant) {
    const [occurrence] = await occurrences(
      rule,
      firesAt.subtract({ minutes: 1 }),
      firesAt,
    );
    if (!occurrence) throw new Error('Missing synthetic occurrence');
    return occurrence;
  }
  async function replay(rule: ReminderRuleRow, firesAt: Temporal.Instant) {
    return plan(rule, await scheduledAt(rule, firesAt));
  }
  async function plan(rule: ReminderRuleRow, occurrence: Occurrence) {
    const { firesAt } = occurrence;
    const pinned = {
      ...ctx,
      ...timeContext(new FixedClock(firesAt.add({ hours: 3 })), {
        instant: firesAt,
      }),
    };
    return withReadTransaction(pool, pinned, (tx) =>
      planReminderRun(pinned, tx, rule, occurrence, {
        tokens: inertTokenMinter,
        config,
      }),
    );
  }
  async function tick(
    now: Temporal.Instant,
    concurrent = false,
    beforeCommit?: () => Promise<void>,
  ) {
    const envelopes = await worker.tick(now);
    const envelope = envelopes.find((item) => item.orgId === ctx.orgId);
    const run = () =>
      worker.execute('notify.org_tick', envelope, now, beforeCommit);
    if (concurrent) await Promise.all([run(), run()]);
    else await run();
  }
  async function tickDuringEdit(
    now: Temporal.Instant,
    command: CommandDefinition,
    input: unknown,
    mode: 'ExclusiveLock' | 'ShareLock' = 'ExclusiveLock',
    whileBlocked?: () => Promise<void>,
  ) {
    const planned = Promise.withResolvers<undefined>();
    const written = Promise.withResolvers<undefined>();
    const held = defineCommand({
      ...command,
      async handler(tx, ctx, args) {
        const result = await command.handler(tx, ctx, args);
        written.resolve(undefined);
        // Hold the edit open until Postgres sees the reminder blocked by it.
        const waiting = async () => {
          const { rows } = await tx.execute(sql`
            select mode from pg_locks where locktype = 'advisory' and not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          return rows;
        };
        await expect.poll(waiting, { timeout: 5000 }).toEqual([{ mode }]);
        await whileBlocked?.();
        return result;
      },
    });
    await Promise.all([
      tick(now, false, () => {
        planned.resolve(undefined);
        return written.promise;
      }),
      planned.promise.then(() => runCommand(pool, ctx, held, input)),
    ]);
  }
  return {
    create,
    readRuns,
    plan,
    replay,
    scheduledAt,
    occurrences,
    tick,
    tickDuringEdit,
    capture: worker.capture,
  };
}

dbTest(
  'invariant 22: local fire date and subject intervals, approval cutoff, requested, denied and withdrawn leave',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, replay, occurrences } = await setup(f);
    const e = await create('Event', { ...event, offsetMinutes: -2880 });
    const p = await create('Production', {
      ...production,
      offsetMinutes: -2880,
    });
    const recurring = await create('Weekly', {
      ...weekly,
      cadence: { weekdays: [6], time: '19:00' },
    });
    const firesAt = first.subtract({ hours: 48 }); // Saturday evening in New York
    const leave = async (
      day: string,
      approvedAt = instant('2026-10-31T00:00:00Z'),
    ) =>
      asTenant(f.client, ORG_A, () =>
        f.client.query(
          'update leave set starts_on=$1,ends_on=$1,approved_at=$2 where org_id=$3 and id=$4',
          [day, approvedAt.toString(), ORG_A, ORG_A_LEAVES.linApproved],
        ),
      );
    const check = async (rule: ReminderRuleRow, suppressed: boolean) => {
      const plan = await replay(rule, firesAt);
      expect(plan.suppressed).toEqual({
        leave: Number(suppressed),
        cap: 0,
        empty: 0,
      });
      expect(plan.planned.map((item) => item.orgPersonId)).toEqual(
        suppressed ? ids.slice(1) : ids,
      );
    };
    await check(e, true);
    await check(p, true);
    await check(recurring, false);
    for (const [day, expected] of [
      ['2026-11-06', false],
      ['2026-11-07', true],
      ['2026-11-08', false],
    ] as const) {
      await leave(day);
      for (const rule of [e, p, recurring]) await check(rule, expected);
    }
    await leave('2026-11-07', firesAt.add({ seconds: 1 }));
    await check(e, false);
    await leave('2026-11-07', firesAt);
    await check(e, true);
    const requested = instant('2026-11-21T15:00:00Z');
    const current = { ...e, trigger: { ...event, offsetMinutes: 0 } };
    expect((await replay(current, requested)).suppressed.leave).toBe(0);
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        "update leave set status='denied' where org_id=$1 and id=$2",
        [ORG_A, ORG_A_LEAVES.tenorRequested],
      ),
    );
    expect((await replay(current, requested)).suppressed.leave).toBe(0);
    expect(
      (await replay(current, instant('2026-12-01T00:00:00Z'))).suppressed.leave,
    ).toBe(0);
    expect(await occurrences(p, firesAt, firesAt)).toEqual([]);
    expect(await f.jobs()).toEqual([]);
  },
);

dbTest(
  'invariant 22: both production lists omit only the recipient’s leave marks visible at fire time',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, replay } = await setup(f);
    const firesAt = first.subtract({ hours: 24 }); // Sunday at 19:00 in New York
    const audience = {
      version: 1,
      root: { kind: 'people', ids: ids.slice(0, 2) },
    };
    const recurring = await create(
      'Weekly list',
      { ...weekly, cadence: { weekdays: [7], time: '19:00' } },
      { audience },
      '{% for e in context_production.events %}{{ e.title }};{% endfor %}',
    );
    const lifecycle = await create(
      'Welcome list',
      { ...production, offsetMinutes: -1440 },
      { audience },
      '{% for e in production.events %}{{ e.title }};{% endfor %}',
    );
    // Only the second rehearsal is covered. The first has a real mark.
    const markAt = (at: Temporal.Instant) =>
      asTenant(f.client, ORG_A, async () => {
        const values = [at.toString(), ORG_A, ORG_A_LEAVES.linApproved];
        await f.client.query(
          'update leave set starts_on=ends_on, approved_at=$1 where org_id=$2 and id=$3',
          values,
        );
        await f.client.query(
          'update attendance set recorded_at=$1 where org_id=$2 and leave_id=$3',
          values,
        );
      });
    const all =
      'Synthetic rehearsal 1;Synthetic rehearsal 2;Synthetic retreat;Synthetic workshop weekend;Synthetic rehearsal 4;Synthetic concert;';
    const check = async (lin: string) => {
      for (const rule of [recurring, lifecycle]) {
        expect((await replay(rule, firesAt)).planned).toMatchObject([
          { orgPersonId: ids[0], mail: { text: lin } },
          { orgPersonId: ids[1], mail: { text: all } },
        ]);
      }
    };
    await markAt(firesAt);
    await check(all.replace('Synthetic rehearsal 2;', ''));
    await markAt(firesAt.add({ microseconds: 1 }));
    await check(all);
  },
);

dbTest(
  'recurring preview sees all committed answers live and only answers recorded by the pinned instant in time travel',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    await seedLeave(f.client);
    const [lin, alto] = ORG_A_PEOPLE;
    if (!lin || !alto) throw new Error('Missing recipients');
    await runCommand(f.pool, f.ctx, updateEventCommand, {
      eventId: ORG_A_EVENTS.winter.rehearsal4,
      invitationModeOverride: 'calendar_only',
    });
    // The RSVP, real mark and leave mark were all recorded after this clock reading.
    const at = instant('2026-10-20T12:00:00Z');
    const preview = (orgPersonId: string, pinned: boolean) => {
      const ctx = {
        ...f.ctx,
        ...timeContext(new FixedClock(at), pinned ? { instant: at } : null),
      };
      return withReadTransaction(f.pool, ctx, (tx) =>
        previewMessageTemplate(tx, ctx, {
          orgPersonId,
          contextProductionId: ORG_A_PRODUCTIONS.winter,
          template: {
            kind: 'recurring',
            subject:
              '{% for e in context_production.events %}{{ e.title }};{% endfor %}',
            body: '{% for e in recipient.unanswered_events %}{{ e.title }};{% endfor %}',
          },
        }),
      );
    };
    const live = await preview(lin.id, false);
    expect(live.subject).toContain('Synthetic rehearsal 1;Synthetic retreat');
    expect(live.text).not.toContain('Synthetic rehearsal 2');
    const past = await preview(lin.id, true);
    expect(past.subject).toContain('Synthetic rehearsal 2');
    expect(past.text).toContain('Synthetic rehearsal 2');
    for (const message of [live, past]) {
      expect(message.subject).toContain('Synthetic rehearsal 4');
      expect(message.text).not.toContain('Synthetic rehearsal 4');
    }
    expect((await preview(alto.id, false)).text).not.toContain(
      'Synthetic rehearsal 1',
    );
    expect((await preview(alto.id, true)).text).toContain(
      'Synthetic rehearsal 1',
    );
  },
);

dbTest(
  'invariant 22: a reminder waits for a concurrent extension past midnight into approved leave',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, replay, tick, tickDuringEdit, readRuns } = await setup(f);
    const rule = await create('Overnight', event, {
      audience: { version: 1, root: { kind: 'people', ids: [ids[0]] } },
    });
    const start = instant('2026-11-09T00:00:00Z');
    const midnight = instant('2026-11-09T05:00:00Z'); // Start of the approved leave in New York
    const firesAt = start.subtract({ hours: 24 });
    const endAt = (end: Temporal.Instant) => ({
      eventId: ORG_A_EVENTS.winter.rehearsal1,
      timing: {
        allDay: false,
        startsAt: start.toString(),
        endsAt: end.toString(),
      },
    });
    await runCommand(f.pool, f.ctx, updateEventCommand, endAt(midnight));
    expect((await replay(rule, firesAt)).planned).toHaveLength(1);
    await tickDuringEdit(
      firesAt,
      updateEventCommand,
      endAt(midnight.add({ microseconds: 1 })),
    );
    expect(await readRuns()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);
    expect(await f.jobs()).toEqual([]);
    await tick(firesAt.add({ minutes: 1 }));
    expect(await readRuns()).toMatchObject([
      { outcome: 'nothing_to_send', recipientCount: 0, suppressedLeave: 1 },
    ]);
    expect(await f.jobs()).toEqual([]);
  },
);

dbTest(
  'an event reminder waits for a concurrent production move and replans for the new roster only',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, scheduledAt, plan, tick, tickDuringEdit, readRuns } =
      await setup(f);
    const eventId = ORG_A_EVENTS.winter.rehearsal1;
    const firesAt = first.subtract({ hours: 24 });
    const rule = await create(
      'Production roster',
      event,
      {
        audience: {
          version: 1,
          root: {
            kind: 'roster',
            production: { kind: 'subject' },
            state: { category: 'on_roster' },
          },
        },
      },
      '{{ event.production.name }}',
    );
    // The shared singer is on leave. Winter reaches the alto, Spring the tenor and bass.
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update org_person set email=$1 where org_id=$2 and id=$3',
        ['tenor@example.org', ORG_A, ids[2]],
      ),
    );
    const scheduled = await scheduledAt(rule, firesAt);
    expect((await plan(rule, scheduled)).planned).toMatchObject([
      { orgPersonId: ids[1], mail: { text: 'Synthetic Winter Concert' } },
    ]);

    await tickDuringEdit(
      firesAt,
      updateEventCommand,
      { eventId, productionId: ORG_A_PRODUCTIONS.spring },
      'ShareLock',
    );
    expect(await readRuns()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);
    expect(await f.jobs()).toEqual([]);

    await expect(plan(rule, scheduled)).rejects.toThrow(
      'Invalid reminder subject',
    );
    const later = firesAt.add({ minutes: 1 });
    const replay = relativeOccurrence(later, { type: 'event', id: eventId });
    expect((await plan(rule, replay)).planned).toMatchObject([
      { orgPersonId: ids[2], mail: { text: 'Synthetic Spring Concert' } },
      { orgPersonId: ids[3], mail: null },
    ]);
    await tick(later);
    expect(await readRuns()).toMatchObject([
      { occurrenceKey: 'event:' + eventId, recipientCount: 2, noAddress: 1 },
    ]);
    expect((await f.read()).notifications).toMatchObject([
      {
        recipientOrgPersonId: ids[2],
        email: { text: 'Synthetic Spring Concert' },
      },
      { recipientOrgPersonId: ids[3], email: null },
    ]);
    expect(await f.jobs()).toHaveLength(1);
  },
);

dbTest(
  'a production reminder waits for cancellation and an off-cadence replay uses the same-time replacement',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, scheduledAt, plan, tick, tickDuringEdit, readRuns } =
      await setup(f);
    const rule = await create(
      'First rehearsal',
      { ...production, offsetMinutes: -1440 },
      { audience: { version: 1, root: { kind: 'people', ids: [ids[1]] } } },
      '{{ production.first_event.title }}',
    );
    const firesAt = first.subtract({ hours: 24 });
    const winter = ORG_A_EVENTS.winter;
    await runCommand(f.pool, f.ctx, updateEventCommand, {
      eventId: winter.rehearsal2,
      timing: {
        allDay: false,
        startsAt: first.toString(),
        endsAt: first.add({ minutes: 150 }).toString(),
      },
    });
    const scheduled = await scheduledAt(rule, firesAt);
    expect((await plan(rule, scheduled)).planned[0]?.mail?.text).toBe(
      'Synthetic rehearsal 1',
    );
    const later = firesAt.add({ minutes: 1 });
    await expect(plan(rule, { ...scheduled, firesAt: later })).rejects.toThrow(
      'Invalid reminder subject',
    );
    await tickDuringEdit(firesAt, setEventStatusCommand, {
      eventId: winter.rehearsal1,
      status: 'cancelled',
    });
    expect(await readRuns()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);
    expect(await f.jobs()).toEqual([]);
    await expect(plan(rule, scheduled)).rejects.toThrow(
      'Invalid reminder subject',
    );
    const replay = relativeOccurrence(later, {
      type: 'production',
      id: ORG_A_PRODUCTIONS.winter,
    });
    expect((await plan(rule, replay)).planned[0]?.mail?.text).toBe(
      'Synthetic rehearsal 2',
    );
    await tick(later);
    expect((await f.read()).notifications).toMatchObject([
      { email: { text: 'Synthetic rehearsal 2' } },
    ]);
  },
);

dbTest(
  'an event reminder waits for production cancellation and leaves no run or delivery',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, replay, tickDuringEdit, readRuns } = await setup(f);
    const rule = await create('Cancellation', event);
    const firesAt = first.subtract({ hours: 24 });
    expect((await replay(rule, firesAt)).planned.length).toBeGreaterThan(0);
    await tickDuringEdit(firesAt, transitionProductionCommand, {
      productionId: ORG_A_PRODUCTIONS.winter.toUpperCase(),
      to: 'cancelled',
    });
    expect(await readRuns()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);
    expect(await f.jobs()).toEqual([]);
  },
);

dbTest(
  'a production reminder waits when a different event becomes first',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tickDuringEdit, readRuns } = await setup(f);
    await create('Earlier rehearsal', { ...production, offsetMinutes: -1440 });
    await tickDuringEdit(first.subtract({ hours: 24 }), setEventStatusCommand, {
      eventId: ORG_A_EVENTS.winter.cancelledRehearsal,
      status: 'scheduled',
    });
    expect(await readRuns()).toEqual([]);
    expect((await f.read()).notifications).toEqual([]);
    expect(await f.jobs()).toEqual([]);
  },
);

dbTest(
  'a pending default ensemble switch blocks the default welcome while an explicit ensemble rule still commits',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, replay, tickDuringEdit, readRuns } = await setup(f);
    const firesAt = first.subtract({ hours: 24 });
    const patch = {
      audience: { version: 1, root: { kind: 'people', ids: [ids[1]] } },
    };
    // The worker commits the explicit rule first, while the switch is uncommitted.
    const explicit = await create(
      'Chorus welcome',
      {
        ...production,
        ensembleId: ORG_A_ENSEMBLES.chorus,
        offsetMinutes: -1441,
      },
      patch,
    );
    const welcome = await create(
      'Default welcome',
      { ...production, offsetMinutes: -1440 },
      patch,
    );
    expect((await replay(welcome, firesAt)).planned).toHaveLength(1);
    const onlyExplicit = async () => {
      expect(await readRuns()).toMatchObject([
        { ruleId: explicit.id, outcome: 'sent' },
      ]);
    };
    await tickDuringEdit(
      firesAt,
      updateEnsembleCommand,
      { ensembleId: ORG_A_ENSEMBLES.chamber, isDefault: true },
      'ShareLock',
      onlyExplicit,
    );
    await onlyExplicit();
    expect((await f.read()).notifications).toMatchObject([
      { originId: explicit.id },
    ]);
    expect(await f.jobs()).toHaveLength(1);
  },
);

dbTest(
  'creating a new default ensemble invalidates a pending skip for the old default',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tickDuringEdit, capture } = await setup(f);
    await create('Missed welcome', { ...production, offsetMinutes: -1440 });
    await tickDuringEdit(
      first.subtract({ hours: 22 }),
      createEnsembleCommand,
      { name: 'New ensemble', isDefault: true },
      'ShareLock',
    );
    const skips = await withReadTransaction(f.pool, f.ctx, (tx) =>
      tx
        .select()
        .from(schema.reminderSkip)
        .where(eq(schema.reminderSkip.orgId, ORG_A)),
    );
    expect(skips).toEqual([]);
    expect(capture.text()).not.toContain('stale reminders skipped');
  },
);

dbTest(
  'the inbox keeps the first 500 Unicode code points and the email keeps the entire reminder',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick } = await setup(f);
    const summary = '𝄞'.repeat(498) + '\n🎶';
    const body = summary + ' more';
    await create(
      'Long reminder',
      weekly,
      { audience: { version: 1, root: { kind: 'people', ids: [ids[0]] } } },
      body,
    );
    await tick(tuesday);
    expect((await f.read()).notifications).toMatchObject([
      { payload: { summary }, email: { text: body } },
    ]);
  },
);

dbTest(
  'invariant 22: occurrence keys, default ensemble, cancelled subjects, type filters, absolute offsets and local Tuesdays across DST',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, occurrences } = await setup(f);
    const e = await create('Event', event),
      p = await create('Production', production),
      r = await create('Weekly', weekly);
    const from = instant('2026-10-20T00:00:00Z');
    const through = instant('2026-12-31T00:00:00Z');
    const events = await occurrences(e, from, through);
    const winter = ORG_A_EVENTS.winter;
    expect(events.map((o) => o.key)).toEqual(
      [
        winter.rehearsal1,
        winter.rehearsal2,
        winter.retreat,
        winter.rehearsal4,
      ].map((id) => 'event:' + id),
    );
    expect(events[0]?.firesAt.toString()).toBe('2026-11-09T00:00:00Z');
    expect(await occurrences(p, from, through)).toMatchObject([
      {
        key: 'production:' + ORG_A_PRODUCTIONS.winter,
        firesAt: first.subtract({ hours: 336 }),
      },
    ]);
    expect(
      await occurrences(
        {
          ...p,
          trigger: { ...production, ensembleId: ORG_A_ENSEMBLES.chamber },
        },
        from,
        through,
      ),
    ).toEqual([]);
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        "update production set state='cancelled',cancelled_at=$1 where org_id=$2 and id=$3",
        [first.toString(), ORG_A, ORG_A_PRODUCTIONS.winter],
      ),
    );
    expect(await occurrences(p, from, through)).toEqual([]);
    expect(await occurrences(e, from, through)).toEqual([]);
    expect(
      (await occurrences(r, instant('2026-10-27T00:00:00Z'), tuesday)).map(
        (o) => [o.key, o.firesAt.toString()],
      ),
    ).toEqual([
      ['recurring:2026-10-27', '2026-10-27T11:30:00Z'],
      ['recurring:2026-11-03', '2026-11-03T12:30:00Z'],
    ]);
  },
);

dbTest(
  'invariant 22: simultaneous ticks, merged audiences, pinned RSVP cutoff, personal rendering, position reply and gate',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, readRuns, tick, replay } = await setup(f);
    await asTenant(f.client, ORG_A, async () => {
      await f.client.query(
        'update rsvp set recorded_at=case when org_person_id=$1 then $2::timestamptz else $3::timestamptz end where org_id=$4 and event_id=$5',
        [
          ids[0],
          tuesday.subtract({ minutes: 30 }).toString(),
          tuesday.add({ minutes: 1 }).toString(),
          ORG_A,
          ORG_A_EVENTS.winter.rehearsal1,
        ],
      );
      await f.client.query(
        'update org_person set email=case when id=$1 then $2 when id=$3 then $4 else null end where org_id=$5',
        [ids[1], 'alto@example.org', ids[3], 'bass@example.org', ORG_A],
      );
    });
    await f.allow('alto@example.org');
    const rule = await create(
      'Weekly',
      weekly,
      {
        capDays: 6,
        replyToPositionId: ORG_A_POSITIONS.sectionCoordinator,
        audience: {
          version: 1,
          root: {
            kind: 'and',
            of: [
              audience.root,
              {
                kind: 'notResponded',
                target: { event: ORG_A_EVENTS.winter.rehearsal1 },
              },
            ],
          },
        },
      },
      'Hello {{ recipient.first_name }} {{ context_production.name }}',
    );
    const now = tuesday.add({ minutes: 1 });
    await tick(now, true);
    const runs = await readRuns();
    expect(runs).toMatchObject([
      {
        outcome: 'sent',
        recipientCount: 3,
        noAddress: 1,
        occurrenceKey: 'recurring:2026-11-03',
      },
    ]);
    const { notifications } = await f.read();
    expect(notifications.map((n) => n.recipientOrgPersonId)).toEqual(
      ids.slice(1),
    );
    expect(notifications[0]?.email).toMatchObject({
      subject: 'Reminder for Al',
      text: 'Hello Al Synthetic Winter Concert',
      replyTo: [{ address: 'bass@example.org' }],
      to: [{ address: 'alto@example.org' }],
    });
    expect(notifications[1]?.email).toBeNull();
    expect(notifications[2]?.email?.subject).toBe('Reminder for Bass');
    const jobs = await f.jobs();
    expect(jobs).toHaveLength(2);
    for (const job of jobs) await f.attempt(job);
    expect(f.provider.sent).toHaveLength(1);
    expect(await f.captured()).toMatchObject([
      { intendedRecipients: ['bass@example.org'] },
    ]);
    // Notifications committed at 07:31 aren't visible at 07:30.
    expect((await replay(rule, tuesday)).planned).toHaveLength(3);
    await tick(now.add({ hours: 168 }));
    expect((await readRuns())[1]).toMatchObject({
      recipientCount: 2,
      suppressedCap: 0,
      suppressedLeave: 0,
    });
  },
);

dbTest(
  'invariant 22: delayed same-day ticks serialize per-rule caps, rescheduling never repeats a run, stale subjects warn once',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, readRuns, capture } = await setup(f);
    const target = { version: 1, root: { kind: 'people', ids: [ids[1]] } };
    const one = await create('One', event, { audience: target, capDays: 6 });
    const two = await create('Two', event, { audience: target, capCount: 2 });
    const now = first.subtract({ hours: 24 }).add({ minutes: 1 });
    const move = (id: string, at: Temporal.Instant) =>
      asTenant(f.client, ORG_A, () =>
        f.client.query(
          'update event set starts_at=$1,ends_at=$2 where org_id=$3 and id=$4',
          [at.toString(), at.add({ hours: 2 }).toString(), ORG_A, id],
        ),
      );
    const winter = ORG_A_EVENTS.winter;
    await move(winter.rehearsal2, first.subtract({ minutes: 10 }));
    await move(winter.retreat, first.subtract({ minutes: 20 }));
    await move(winter.rehearsal4, first.subtract({ hours: 2 }));
    await tick(now, true);
    const runs = await readRuns();
    expect(runs).toHaveLength(6);
    expect(
      runs.filter((r) => r.ruleId === one.id).map((r) => r.suppressedCap),
    ).toEqual([0, 1, 1]);
    expect(
      runs.filter((r) => r.ruleId === two.id).map((r) => r.suppressedCap),
    ).toEqual([0, 0, 1]);
    expect((await f.read()).notifications).toHaveLength(3);
    await move(winter.rehearsal1, first.add({ hours: 2 }));
    await tick(now.add({ hours: 2 }));
    expect(await readRuns()).toEqual(runs);
    expect(capture.text().match(/stale reminders skipped/g)).toHaveLength(2);
  },
);

dbTest(
  'invariant 22: fire-day leave is counted and delivery respects the live gate',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb, ORG_B);
    const { create, tick, readRuns } = await setup(f);
    const person = ORG_B_PEOPLE[0]?.id;
    await asTenant(f.client, ORG_B, () =>
      f.client.query(
        'update org_person set email=$1 where org_id=$2 and id=$3',
        ['linked@example.org', ORG_B, person],
      ),
    );
    await create(
      'Weekly',
      { ...weekly, cadence: { weekdays: [2], time: '12:30' } },
      { audience: { version: 1, root: { kind: 'people', ids: [person] } } },
    );
    await tick(tuesday);
    const [job] = await f.jobs();
    if (!job) throw new Error('Missing reminder delivery');
    await f.attempt(job);
    expect((await f.read()).deliveries).toMatchObject([
      { errorKind: 'live_not_ready' },
    ]);
    expect(f.provider.sent).toEqual([]);
    await tick(tuesday.add({ hours: 168 }));
    expect((await readRuns())[1]).toMatchObject({
      outcome: 'nothing_to_send',
      suppressedLeave: 1,
      recipientCount: 0,
    });
  },
);

dbTest(
  'invariant 22: a new event reaches the next tick, late inserts warn once and leave covering just the event is counted',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, readRuns, capture } = await setup(f);
    const firesAt = first.subtract({ hours: 48 });
    const trigger = {
      ...event,
      offsetMinutes: -2880,
      eventTypeIds: [ORG_A_EVENT_TYPES.board],
    };
    const rule = await create('New events', trigger);
    const add = (start: Temporal.Instant, createdAt: Temporal.Instant) => {
      const id = uuidv7(new FixedClock(createdAt));
      return asTenant(
        f.client,
        ORG_A,
        async () => {
          await f.client.query(
            "insert into event(org_id,id,title,event_type_id,status,time_zone,starts_at,ends_at) values($1,$2,'Synthetic meeting',$3,'scheduled','America/New_York',$4,$5)",
            [
              ORG_A,
              id,
              ORG_A_EVENT_TYPES.board,
              start.toString(),
              start.add({ hours: 1 }).toString(),
            ],
          );
          return id;
        },
        createdAt,
      );
    };
    await tick(firesAt.subtract({ minutes: 31 }));
    const due = await add(first, firesAt.subtract({ minutes: 30 }));
    const missed = await add(first.subtract({ hours: 2 }), firesAt);
    await tick(firesAt.add({ minutes: 1 }));
    await tick(firesAt.add({ minutes: 2 }));
    expect(await readRuns()).toMatchObject([
      { subjectId: due, suppressedLeave: 1, recipientCount: 3 },
    ]);
    expect(capture.text().match(/stale reminders skipped/g)).toHaveLength(1);
    expect(capture.records()).toContainEqual(
      expect.objectContaining({ skipped: 1 }),
    );
    // An even earlier occurrence appears after the first skip decision.
    await add(
      first.subtract({ hours: 2, minutes: 29 }),
      firesAt.add({ minutes: 3 }),
    );
    await tick(firesAt.add({ minutes: 4 }), true);
    await tick(firesAt.add({ minutes: 5 }));
    expect(capture.text().match(/stale reminders skipped/g)).toHaveLength(2);
    expect(await readRuns()).toHaveLength(1);
    // A skipped subject can still run when moved to a future time.
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update event set starts_at=$1,ends_at=$2 where org_id=$3 and id=$4',
        [
          first.add({ minutes: 10 }).toString(),
          first.add({ hours: 1 }).toString(),
          ORG_A,
          missed,
        ],
      ),
    );
    await tick(firesAt.add({ minutes: 10 }));
    expect((await readRuns()).map((r) => r.subjectId)).toEqual([due, missed]);
    await runCommand(f.pool, f.ctx, deleteReminderRuleCommand, {
      ruleId: rule.id,
    });
  },
);

dbTest(
  'a planning error completes one failed run without deliveries and does not block other rules',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, readRuns, capture } = await setup(f);
    const broken = await create('Broken', weekly);
    await create('Inactive', weekly, { active: false });
    await create('Healthy', weekly);
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update message_template set catalog_version=999 where org_id=$1 and id=$2',
        [ORG_A, broken.templateId],
      ),
    );
    await tick(tuesday, true);
    const runs = await readRuns();
    expect(runs).toHaveLength(2);
    expect(runs.find((r) => r.ruleId === broken.id)).toMatchObject({
      outcome: 'failed',
      errorKind: 'plan_error',
      recipientCount: 0,
    });
    expect(runs.find((r) => r.ruleId !== broken.id)?.outcome).toBe('sent');
    expect(
      (await f.read()).notifications.some((r) => r.originId === broken.id),
    ).toBe(false);
    expect(capture.text().match(/reminder planning failed/g)).toHaveLength(1);
  },
);

dbTest(
  'NUL and lone surrogates fail during planning and a later rule still sends on the same tick',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, tick, readRuns } = await setup(f);
    const broken = [];
    for (const [time, body] of [
      ['07:28', '{{ "\\u0000" }}'],
      ['07:29', '{{ "\\ud800" }}'],
    ] as const) {
      const rule = await create(
        time,
        { ...weekly, cadence: { weekdays: [2], time } },
        {},
        body,
      );
      broken.push({
        ruleId: rule.id,
        outcome: 'failed',
        errorKind: 'plan_error',
        recipientCount: 0,
      });
    }
    const healthy = await create('Healthy', weekly);
    await tick(tuesday);
    expect(await readRuns()).toMatchObject([
      ...broken,
      { ruleId: healthy.id, outcome: 'sent' },
    ]);
    const { notifications, deliveries } = await f.read();
    expect(deliveries.length).toBeGreaterThan(0);
    expect(new Set(notifications.map((row) => row.originId))).toEqual(
      new Set([healthy.id]),
    );
  },
);

dbTest(
  'invariant 22: a delayed commit sees the winning notification even when its own clock froze earlier',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { create, occurrences, replay, readRuns } = await setup(f);
    const rule = await create('Reversed command clocks', event, {
      audience: { version: 1, root: { kind: 'people', ids: [ids[1]] } },
    });
    const t = first.subtract({ hours: 24 });
    await asTenant(f.client, ORG_A, () =>
      f.client.query(
        'update event set starts_at=$1,ends_at=$2 where org_id=$3 and id=$4',
        [
          first.subtract({ minutes: 1 }).toString(),
          first.add({ hours: 1 }).toString(),
          ORG_A,
          ORG_A_EVENTS.winter.rehearsal2,
        ],
      ),
    );
    const due = await occurrences(rule, t.subtract({ minutes: 2 }), t);
    expect(due).toHaveLength(2);
    // Both plans predate the first commit. Run the later timestamped command
    // first, simulating acquisition of the rule lock in reverse arrival order.
    const [delayed, winner] = await Promise.all(
      due.map(async (occurrence) => ({
        ruleId: rule.id,
        revision: rule.revision,
        occurrence: { ...occurrence, firesAt: occurrence.firesAt.toString() },
        plan: await replay(rule, occurrence.firesAt),
      })),
    );
    const commit = (at: Temporal.Instant, input: unknown) =>
      runCommand(
        f.pool,
        {
          ...f.ctx,
          ...timeContext(new FixedClock(at), null),
          actor: systemActor('job.notify.org_tick'),
        },
        runReminderRuleCommand,
        input,
      );
    expect(await commit(t.add({ milliseconds: 1 }), winner)).toBe(true);
    expect(await commit(t, delayed)).toBe(true);
    expect(await readRuns()).toMatchObject([
      { recipientCount: 0, suppressedCap: 1 },
      { recipientCount: 1, suppressedCap: 0 },
    ]);
    expect((await f.read()).notifications).toHaveLength(1);
    expect(await f.jobs()).toHaveLength(1);
    expect((await replay(rule, t)).planned).toHaveLength(1);
  },
);

dbTest(
  'invariant 22: the RSVP nag excludes calendar-only dates using event, production and type precedence',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { tick, replay } = await setup(f);
    const { winter } = ORG_A_EVENTS;
    const { rule } = await runCommand(
      f.pool,
      f.ctx,
      installReminderPresetCommand,
      {
        preset: 'unanswered_rsvp_nag',
      },
    );
    const checkLinks = async (eventIds: string[]) => {
      const { planned } = await replay(rule, tuesday);
      expect(planned.map((item) => item.orgPersonId)).toEqual(ids.slice(0, 2));
      for (const item of planned)
        expect(item.mail?.html?.match(/href="[^"]+"/gu)).toEqual(
          eventIds.map(
            (id) => 'href="https://app.example.org/o/org-a/events/' + id + '"',
          ),
        );
    };
    await runCommand(f.pool, f.ctx, updateEventTypeCommand, {
      eventTypeId: ORG_A_EVENT_TYPES.social,
      defaultInvitationMode: 'calendar_only',
    });
    await runCommand(f.pool, f.ctx, updateEventCommand, {
      eventId: winter.rehearsal4,
      invitationModeOverride: 'calendar_only',
    });
    await checkLinks([winter.retreat, winter.concert]);

    // The production reopens the workshop. Rehearsal 4 keeps its own override.
    const productionId = ORG_A_PRODUCTIONS.winter;
    await runCommand(f.pool, f.ctx, updateProductionCommand, {
      productionId,
      invitationModeOverride: 'rsvp',
    });
    await checkLinks([winter.retreat, winter.allDay, winter.concert]);

    await runCommand(f.pool, f.ctx, updateProductionCommand, {
      productionId,
      invitationModeOverride: 'calendar_only',
    });
    await runCommand(f.pool, f.ctx, updateEventCommand, {
      eventId: winter.concert,
      invitationModeOverride: 'may_apply',
    });
    await checkLinks([winter.concert]);
    await tick(tuesday);
    const { notifications } = await f.read();
    expect(notifications).toHaveLength(2);
    for (const row of notifications) {
      expect(row.email?.text).toContain('Synthetic concert');
      expect(row.email?.text).not.toContain('Synthetic retreat');
    }
  },
);

dbTest(
  'invariant 22: a calendar-only rehearsal list counts each eligible singer as suppressed and sends nothing',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { tick, replay, readRuns } = await setup(f);
    // The unanswered concert keeps both singers in the production-wide audience.
    // The template asks only for rehearsals, all calendar-only.
    const rehearsal = ORG_A_EVENT_TYPES.rehearsal;
    await runCommand(f.pool, f.ctx, updateEventTypeCommand, {
      eventTypeId: rehearsal,
      defaultInvitationMode: 'calendar_only',
    });
    const { rule } = await runCommand(
      f.pool,
      f.ctx,
      installReminderPresetCommand,
      {
        preset: 'unanswered_rsvp_nag',
        overrides: { contextEventTypeIds: [rehearsal] },
      },
    );
    expect(await replay(rule, tuesday)).toMatchObject({
      planned: [],
      suppressed: { empty: 2, leave: 0, cap: 0 },
    });
    await tick(tuesday);
    expect(await readRuns()).toMatchObject([
      { outcome: 'nothing_to_send', recipientCount: 0, suppressedEmpty: 2 },
    ]);
    expect(await f.read()).toMatchObject({ notifications: [], deliveries: [] });
    expect(await f.jobs()).toEqual([]);
  },
);

dbTest(
  'invariants 10 and 22: Tuesday nag lists only unanswered rehearsals at 07:30, excluding leave marks and the Partial singer’s off date',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { tick, replay, readRuns, capture } = await setup(f);
    const { winter } = ORG_A_EVENTS;
    const [lin, partial] = ORG_A_PEOPLE;
    if (!lin || !partial) throw new Error('Missing synthetic members');
    const at = tuesday.add({ minutes: 1 });
    await seedAuditions(f.client);
    await asTenant(f.client, ORG_A, async () => {
      const db = drizzle({ client: f.client });
      const { event, rsvp } = schema;
      await db
        .update(event)
        .set({
          title: '[x](javascript:bad)',
          timeZone: 'Europe/London',
        })
        .where(and(eq(event.orgId, ORG_A), eq(event.id, winter.rehearsal4)));
      // Lin's first rehearsal has a real mark and the second has a leave mark.
      // The Partial singer has replied to every rehearsal except the second, when cast off.
      await db.insert(rsvp).values(
        [
          { orgPersonId: lin.id, eventId: winter.retreat, recordedAt: at },
          {
            orgPersonId: partial.id,
            eventId: winter.retreat,
            recordedAt: tuesday,
          },
          {
            orgPersonId: partial.id,
            eventId: winter.rehearsal4,
            recordedAt: tuesday,
          },
        ].map((answer) => ({
          ...answer,
          orgId: ORG_A,
          id: uuidv7(f.ctx.clock),
          value: 'yes',
          source: 'self',
        })),
      );
    });
    const planted = await plantReminderCanaries(f.client);
    const { rule } = await runCommand(
      f.pool,
      f.ctx,
      installReminderPresetCommand,
      {
        preset: 'unanswered_rsvp_nag',
        overrides: { contextEventTypeIds: [ORG_A_EVENT_TYPES.rehearsal] },
      },
    );
    const plan = await replay(rule, tuesday);
    expect(plan.suppressed.empty).toBe(1);
    expect(plan.planned.map((item) => item.orgPersonId)).toEqual([lin.id]);
    const mail = plan.planned[0]?.mail;
    expect(mail?.subject).toBe('Lin, please answer your RSVPs');
    expect(mail?.html?.match(/href="[^"]+"/gu)).toEqual(
      [winter.retreat, winter.rehearsal4].map(
        (id) => 'href="https://app.example.org/o/org-a/events/' + id + '"',
      ),
    );
    expect(mail?.html).toContain('Saturday, November 21, 2026');
    expect(mail?.html).toContain(
      '[x](javascript:bad) (Tuesday, December 1, 2026)',
    );
    expect(mail?.html).toContain('December 4, 2026');
    await tick(at);
    expect(await readRuns()).toMatchObject([
      { recipientCount: 1, suppressedEmpty: 1 },
    ]);
    for (const job of await f.jobs()) await f.attempt(job);
    expect(await f.captured()).toMatchObject([{ subject: mail?.subject }]);
    expectNoCanaries(
      [
        await f.read(),
        await f.captured(),
        f.provider.sent,
        capture.text(),
        f.logs.text(),
        f.workerLogs.text(),
      ],
      planted,
    );
  },
);

dbTest(
  'invariants 10 and 22: welcomes follow the production across rollover, skip cancelled predecessors and keep inbox delivery without an address',
  async ({ freshDb }) => {
    const f = await setupNotifications(freshDb);
    const { tick, replay, readRuns, capture, create } = await setup(f);
    await seedAuditions(f.client);
    const { winter, gig } = ORG_A_PRODUCTIONS;
    const [, , uncommitted, returning] = ORG_A_PEOPLE;
    if (!uncommitted || !returning)
      throw new Error('Missing synthetic members');
    const joining = ORG_A_APPLICANT;
    await asTenant(f.client, ORG_A, async () => {
      const db = drizzle({ client: f.client });
      const { production, event, rosterEntry, audition, orgPerson } = schema;
      // Earlier season production and a cancelled production between Winter and the gig.
      const previous = uuidv7(f.ctx.clock);
      for (const [id, date, state] of [
        [previous, '2026-10-01T00:00:00Z', 'completed'],
        [uuidv7(f.ctx.clock), '2026-12-20T00:00:00Z', 'cancelled'],
      ] as const) {
        await db.insert(production).values({
          orgId: ORG_A,
          id,
          name: 'Synthetic production',
          state,
          ensembleId: ORG_A_ENSEMBLES.chorus,
          seasonId: ORG_A_SEASONS['2026-27'],
          cancelledAt: state === 'cancelled' ? f.ctx.clock.now() : null,
        });
        await db.insert(event).values({
          orgId: ORG_A,
          id: uuidv7(f.ctx.clock),
          productionId: id,
          eventTypeId: ORG_A_EVENT_TYPES.concert,
          timeZone: 'UTC',
          title: 'Synthetic performance',
          status: 'scheduled',
          startsAt: instant(date),
          endsAt: instant(date).add({ hours: 2 }),
        });
      }
      await db
        .update(audition)
        .set({
          auditionStageDefId: ORG_A_AUDITION_STAGES.accepted,
        })
        .where(
          and(
            eq(audition.orgId, ORG_A),
            inArray(audition.id, [
              ORG_A_AUDITIONS.applicantChorus,
              ORG_A_AUDITIONS.tenorChorus,
            ]),
          ),
        );
      await db
        .update(orgPerson)
        .set({ email: 'joining@example.org' })
        .where(and(eq(orgPerson.orgId, ORG_A), eq(orgPerson.id, joining.id)));
      await db
        .delete(rosterEntry)
        .where(
          and(
            eq(rosterEntry.orgId, ORG_A),
            eq(rosterEntry.productionId, winter),
            eq(rosterEntry.orgPersonId, uncommitted.id),
          ),
        );
      await db.insert(rosterEntry).values(
        [
          { productionId: previous, orgPersonId: returning.id },
          { productionId: gig, orgPersonId: returning.id },
          { productionId: gig, orgPersonId: joining.id },
        ].map((entry) => ({
          ...entry,
          orgId: ORG_A,
          id: uuidv7(f.ctx.clock),
          rosterStateDefId: ORG_A_ROSTER_STATES.yes,
          validDuring: { from: instant('2026-09-01T00:00:00Z'), to: null },
        })),
      );
    });
    const planted = await plantReminderCanaries(f.client);
    const { rule: welcome } = await runCommand(
      f.pool,
      f.ctx,
      installReminderPresetCommand,
      { preset: 'welcome_new' },
    );
    const { rule: back } = await runCommand(
      f.pool,
      f.ctx,
      installReminderPresetCommand,
      { preset: 'welcome_returner' },
    );
    const start = instant('2027-01-16T00:00:00Z');
    const firesAt = start.subtract({ hours: 14 * 24 });
    for (const days of [56, 14]) {
      // Before and after the December performance, with identical subject-relative audiences.
      const when = start.subtract({ hours: days * 24 });
      const trigger = { ...production, offsetMinutes: -days * 1440 };
      const newMembers = await replay({ ...welcome, trigger }, when);
      const returners = await replay({ ...back, trigger }, when);
      expect(newMembers.planned.map((p) => p.orgPersonId)).toEqual([
        joining.id,
      ]);
      expect(newMembers.planned[0]?.mail?.html).toContain(
        'Friday, January 15, 2027',
      );
      expect(newMembers.planned[0]?.mail?.html).toContain('January 17, 2027');
      expect(returners.planned).toMatchObject([
        { orgPersonId: returning.id, mail: null },
      ]);
      expect(returners.noAddress).toBe(1);
    }
    const byEvent = await create(
      'Event welcome',
      { ...event, offsetMinutes: -1440, eventTypeIds: null },
      { audience: welcome.audience, active: false },
    );
    expect(
      (await replay(byEvent, start.subtract({ hours: 24 }))).planned.map(
        (p) => p.orgPersonId,
      ),
    ).toEqual([joining.id]);
    expect(await f.jobs()).toEqual([]);
    await f.allow('joining@example.org');
    await tick(firesAt.add({ minutes: 1 }));
    expect(await readRuns()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: welcome.id,
          recipientCount: 1,
          noAddress: 0,
        }),
        expect.objectContaining({
          ruleId: back.id,
          recipientCount: 1,
          noAddress: 1,
        }),
      ]),
    );
    const { notifications } = await f.read();
    expect(notifications).toMatchObject([
      { recipientOrgPersonId: returning.id, email: null },
      { recipientOrgPersonId: joining.id },
    ]);
    expect(await f.jobs()).toHaveLength(1);
    for (const job of await f.jobs()) await f.attempt(job);
    expect(f.provider.sent).toMatchObject([
      { mail: { subject: 'Welcome to Synthetic Org A, Applicant!' } },
    ]);
    expectNoCanaries(
      [
        await f.read(),
        await f.captured(),
        f.provider.sent,
        capture.text(),
        f.logs.text(),
        f.workerLogs.text(),
      ],
      planted,
    );
  },
);
