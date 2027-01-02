import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import { evaluateAttendancePolicy, schema, uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  seedPolicyVersion,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES as values,
  ORG_A_EVENT_TYPES,
  seedDebriefSections,
  POLICY_ENSEMBLE,
  POLICY_EVENTS as events,
  POLICY_PEOPLE as people,
  seedPolicyScenarios,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import { renderTemplate } from '../../../templates/engine.ts';
import { createReportKindRegistry } from '../../registry.ts';
import {
  buildRehearsalDebrief,
  InvalidDebriefEvent,
  rehearsalDebriefReportKind as kind,
} from './index.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const orgId = ORG_A;
const instant = (s: string) => Temporal.Instant.from(s);
function context(at = SYNTHETIC_NOW) {
  return {
    ...timeContext(clock, { instant: at }),
    orgId,
    locale: 'en',
    appUrl: 'https://app.example.test/o/org-a',
    requestId: SYNTHETIC_REQUEST_ID,
    actor: { kind: 'person' as const, id: SYNTHETIC_ACTOR },
  };
}
const registry = createReportKindRegistry([kind]);
const eventId = events.marked.r2;
const id = () => uuidv7(clock);

async function seedWithLadder(freshDb: FreshDb, stepCount?: number) {
  const client = await freshDb.migrator();
  await seedPolicyScenarios(client);
  await asTenant(client, orgId, async () => {
    const db = drizzle({ client });
    const { steps, ...ladder } = ATTENDANCE_POLICY_PRESETS.cantori;
    const ladderId = id();
    await db
      .insert(schema.escalationLadder)
      .values({ ...ladder, id: ladderId, orgId, ensembleId: POLICY_ENSEMBLE });
    await db.insert(schema.escalationStep).values(
      steps.slice(0, stepCount).map((s, i) => ({
        ...s,
        id: id(),
        orgId,
        ladderId,
        position: i + 1,
      })),
    );
    await seedPolicyVersion(
      client,
      orgId,
      POLICY_ENSEMBLE,
      instant('2026-10-01T00:00Z'),
    );
  });
  return client;
}

dbTest(
  'debrief counts expected singers by tree order, separates candidates and overrides and renders both parts',
  async ({ freshDb }) => {
    const client = await seedWithLadder(freshDb);
    await seedDebriefSections(client);
    await asTenant(client, orgId, async () => {
      for (const [orgPersonId, value] of [
        [people.soprano1, values.late],
        [people.soprano2, values.excused],
        [people.soprano3, values.absent],
        [people.maybe1, values.present],
      ] as const) {
        await client.query(
          'update attendance set attendance_value_def_id=$1 where org_id=$2 and event_id=$3 and org_person_id=$4',
          [value, orgId, eventId, orgPersonId],
        );
      }
      await client.query(
        'update attendance_value_def set flag_in_debrief=true where org_id=$1 and id=$2',
        [orgId, values.excused],
      );
      await client.query(
        "update org_person set given_name='Synthetic <b>&' where org_id=$1 and id=$2",
        [orgId, people.soprano3],
      );
    });
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const at = instant('2026-10-16T02:00:00Z');
      const ctx = context(at);
      const report = await buildRehearsalDebrief(tx, ctx, {});
      if (!report) throw new Error('Expected debrief');
      expect(report.event.id).toBe(eventId);
      expect(report.sections.map((s) => s.name)).toEqual([
        'Soprano',
        'Soprano 1',
        'Tenor 1',
        'No section',
      ]);
      expect(report.tonight.rows.map((row) => row.counts)).toMatchObject([
        { absent: 1 },
        { attended: 1, excused: 1, [values.late]: 1, [values.excused]: 1 },
        { absent: 1 },
        { attended: 1 },
      ]);
      expect(report.tonight.totals).toEqual({
        attended: 2,
        absent: 2,
        excused: 1,
        [values.late]: 1,
        [values.excused]: 1,
      });
      expect(report.absences).toMatchObject([
        {
          orgPersonId: people.soprano5,
          kind: 'marked',
          unmarked: true,
          points: '1',
          pointsAfter: '2',
          step: { position: 1 },
        },
        {
          orgPersonId: people.soprano3,
          kind: 'awol',
          unmarked: false,
          points: '1',
          pointsAfter: '2',
          step: { position: 1 },
        },
      ]);
      expect(report.guidance).toMatchObject([
        { position: 1, name: '2nd absence' },
      ]);
      expect(report.hasUnmarked).toBe(true);
      expect(report.flagged).toMatchObject([
        { name: 'Late', people: [{ orgPersonId: people.soprano1 }] },
        { name: 'Excused', people: [{ orgPersonId: people.soprano2 }] },
      ]);
      expect(report.unexpectedMarks).toMatchObject([
        { orgPersonId: people.maybe1, valueName: 'Present' },
      ]);
      expect(report.production).toMatchObject({
        onRosterTotal: 6,
        candidates: [{ orgPersonId: people.maybe1 }],
        atRisk: [],
        rows: [
          { onRoster: 1 },
          { onRoster: 2 },
          { onRoster: 1 },
          { onRoster: 2 },
        ],
      });
      const plan = await kind.plan(
        ctx,
        tx,
        kind.parameters.parse({ atRiskThreshold: '1', countProjected: false }),
        at,
      );
      if (!plan.send) throw new Error('Expected plan');
      expect(plan).toMatchObject({
        subjectRef: { type: 'event', id: eventId },
        inbox: {
          title: 'Rehearsal debrief',
          summary: 'Synthetic policy rehearsal — 2 absent',
        },
      });
      const registered = registry.get(kind.kind);
      if (!registered) throw new Error('Missing kind');
      const rendered = await renderTemplate(registered.compiled, plan.data, {
        locale: 'en',
        timeZone: 'UTC',
      });
      expect(rendered.subject).toBe(
        'Rehearsal debrief: Synthetic policy rehearsal, October 15, 2026',
      );
      expect(rendered.text).toContain('Synthetic <b>&');
      expect(rendered.html).toContain('Synthetic &lt;b&gt;&amp;');
      expect(rendered.html).not.toContain('<b>');
      const tables = rendered.html.match(/<table .*?<\/table>/gs);
      expect(
        tables?.map((table) => [
          table.match(/<tr>/g)?.length,
          table.match(/<th scope="col"/g)?.length,
        ]),
      ).toEqual([
        [6, 6],
        [6, 3],
      ]);
      expect(rendered.text).toMatchSnapshot();
      expect(rendered.html).toMatchSnapshot();
    });
  },
);

dbTest(
  'debrief uses policy totals, ordered distinct steps, retreat weight, risk scope and overrides',
  async ({ freshDb }) => {
    const client = await seedWithLadder(freshDb);
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const ctx = context();
      const eventId = events.atRisk.r4;
      const report = await buildRehearsalDebrief(tx, ctx, { eventId });
      expect(report?.absences).toMatchObject([
        {
          orgPersonId: people.tenor1,
          pointsAfter: '4',
          step: { position: 3, name: '4th absence', isHighest: false },
        },
      ]);
      expect(report?.hasUnmarked).toBe(false);
      expect(report?.production).toMatchObject({
        rows: [{ onRoster: 5, atRisk: 3 }],
        atRisk: [
          { orgPersonId: people.tenor1, pointsSoFar: '4', pointsTotal: '4' },
          { orgPersonId: people.tenor3, pointsSoFar: '3', pointsTotal: '3' },
          { orgPersonId: people.tenor4, pointsSoFar: '1', pointsTotal: '3' },
        ],
      });
      const override = { atRiskThreshold: '2', atRiskCountsProjected: false };
      const changed = await buildRehearsalDebrief(tx, ctx, {
        eventId,
        override,
      });
      expect(changed?.production.atRisk.map((p) => p.orgPersonId)).toEqual([
        people.tenor1,
        people.tenor2,
        people.tenor3,
      ]);
      const retreat = await buildRehearsalDebrief(tx, ctx, {
        eventId: events.retreat.retreat,
      });
      expect(retreat?.guidance.map((s) => s.position)).toEqual([1, 2]);
      expect(retreat?.absences).toMatchObject([
        { points: '2', pointsAfter: '2' },
        { points: '2', pointsAfter: '3' },
      ]);
    });
    await asTenant(client, orgId, async () => {
      await client.query(
        "update escalation_ladder set scope='season' where org_id=$1 and ensemble_id=$2",
        [orgId, POLICY_ENSEMBLE],
      );
      await seedPolicyVersion(client, orgId, POLICY_ENSEMBLE, SYNTHETIC_NOW);
    });
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const ctx = context();
      const policy = await evaluateAttendancePolicy(tx, ctx, {
        anchorEventId: eventId,
      });
      if (!policy || policy === 'event_not_counted')
        throw new Error('Expected evaluation');
      const report = await buildRehearsalDebrief(tx, ctx, { eventId });
      expect(report?.scope.kind).toBe('season');
      expect(
        report?.production.atRisk.map((p) => p.orgPersonId).sort(),
      ).toEqual(
        policy.people.filter((p) => p.atRisk).map((p) => p.orgPersonId),
      );
    });
  },
);

dbTest(
  'only the configured highest step is highlighted in the debrief and email',
  async ({ freshDb }) => {
    await seedWithLadder(freshDb, 3);
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const at = instant('2026-10-29T02:00Z');
      const ctx = context(at);
      const report = await buildRehearsalDebrief(tx, ctx, {
        eventId: events.atRisk.r4,
      });
      const highest = { position: 3, isHighest: true };
      expect(report).toMatchObject({
        absences: [{ step: highest }],
        guidance: [highest],
        production: {
          atRisk: [
            { step: highest },
            { step: { position: 2, isHighest: false } },
            { step: null },
          ],
        },
      });
      const plan = await kind.plan(ctx, tx, kind.parameters.parse({}), at);
      if (!plan.send) throw new Error('Expected plan');
      expect(plan.data).toMatchObject({
        absences: [{ top: true }],
        atRisk: [{ top: true }, { top: false }, { top: false }],
      });
    });
  },
);

dbTest(
  'an event outside the rolling window still counts unmarked absences without expanding risk scope',
  async ({ freshDb }) => {
    const client = await seedWithLadder(freshDb);
    await asTenant(client, orgId, async () => {
      await client.query(
        "update escalation_ladder set scope='rolling_window', window_days=14 where org_id=$1 and ensemble_id=$2",
        [orgId, POLICY_ENSEMBLE],
      );
      await seedPolicyVersion(
        client,
        orgId,
        POLICY_ENSEMBLE,
        instant('2026-10-01T00:00Z'),
      );
      await client.query(
        'update attendance_value_def set flag_in_debrief=true where org_id=$1 and id=$2',
        [orgId, values.absent],
      );
    });
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const ctx = context();
      const eventId = events.marked.r1;
      const override = { atRiskThreshold: '1' };
      const report = await buildRehearsalDebrief(tx, ctx, {
        eventId,
        override,
      });
      const notice =
        'Absences without a score under the current attendance policy appear only in the counts.';
      expect(report).toMatchObject({
        scope: { kind: 'rolling_window', windowDays: 14 },
        tonight: {
          rows: [{ counts: { absent: 5 } }],
          totals: { absent: 5, [values.absent]: 4 },
        },
        hasUnmarked: true,
        absenceNotice: notice,
        absences: [],
        guidance: [],
      });
      expect(JSON.stringify(report)).not.toContain('Synthetic Soprano');
      // A delayed run can select a rehearsal that has left the policy window.
      const plan = await kind.plan(
        ctx,
        tx,
        kind.parameters.parse({}),
        instant('2026-10-09T02:00Z'),
      );
      if (!plan.send) throw new Error('Expected plan');
      expect(plan.subjectRef).toEqual({ type: 'event', id: eventId });
      const registered = registry.get(kind.kind);
      if (!registered) throw new Error('Missing kind');
      const rendered = await renderTemplate(registered.compiled, plan.data, {
        locale: 'en',
        timeZone: 'UTC',
      });
      for (const part of [rendered.text, rendered.html]) {
        expect(part).toContain(notice);
        expect(part).not.toContain('Synthetic Soprano');
        expect(part).not.toContain(people.soprano1);
        expect(part).not.toContain('AWOL?');
      }
      const policy = await evaluateAttendancePolicy(tx, ctx, {
        anchorEventId: eventId,
        override,
      });
      if (!policy || policy === 'event_not_counted')
        throw new Error('Expected evaluation');
      expect(policy.events.map((e) => e.eventId)).not.toContain(eventId);
      expect(
        report?.production.atRisk.map((p) => p.orgPersonId).sort(),
      ).toEqual(
        policy.people.filter((p) => p.atRisk).map((p) => p.orgPersonId),
      );
      const ongoing = await buildRehearsalDebrief(tx, ctx, {
        eventId: events.marked.now,
      });
      expect(ongoing).toMatchObject({
        tonight: { totals: { absent: 0 } },
        absenceNotice: null,
        hasUnmarked: false,
      });
    });
  },
);

dbTest(
  'a production cancelled at a rehearsal start keeps earlier debriefs and skips that rehearsal',
  async ({ freshDb }) => {
    const client = await seedWithLadder(freshDb);
    const { r3, r4 } = events.atRisk;
    await asTenant(client, orgId, () =>
      client.query(
        `update production p set state = 'cancelled', cancelled_at = e.starts_at
         from event e where e.org_id = $1 and e.id = $2
         and p.org_id = e.org_id and p.id = e.production_id`,
        [orgId, r4],
      ),
    );
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const firesAt = instant('2026-10-29T02:00Z');
      const ctx = context(firesAt);
      const report = await buildRehearsalDebrief(tx, ctx, {});
      expect(report?.event.id).toBe(r3);
      expect(report?.production.atRisk).toMatchObject([
        { orgPersonId: people.tenor1, pointsTotal: '3' },
        { orgPersonId: people.tenor3, pointsTotal: '3' },
      ]);
      await expect(
        buildRehearsalDebrief(tx, ctx, { eventId: r4 }),
      ).rejects.toBeInstanceOf(InvalidDebriefEvent);
      expect(
        await kind.plan(ctx, tx, kind.parameters.parse({}), firesAt),
      ).toEqual({
        send: false,
      });
    });
  },
);

dbTest(
  'debrief schedules use the latest allowed end within the half-open lookback, with no ladder required',
  async ({ freshDb }) => {
    await seedPolicyScenarios(await freshDb.migrator());
    const app = await freshDb.app();
    await asTenant(app, orgId, async () => {
      const tx = drizzle({ client: app });
      const plan = (s: string, params = {}) =>
        kind.plan(
          context(instant(s)),
          tx,
          kind.parameters.parse(params),
          instant(s),
        );
      expect(
        await plan('2026-10-16T02:00Z', {
          lookbackHours: 48,
          eventTypeIds: [ORG_A_EVENT_TYPES.rehearsal],
        }),
      ).toMatchObject({ send: true, subjectRef: { id: eventId } });
      expect(await plan('2026-10-16T01:59Z')).toMatchObject({
        send: true,
        subjectRef: { id: events.atRisk.r2 },
      });
      expect(await plan('2026-10-17T02:00Z')).toEqual({ send: false });
      expect(
        await plan('2026-10-16T02:00Z', {
          eventTypeIds: [ORG_A_EVENT_TYPES.concert],
        }),
      ).toEqual({ send: false });
      expect(await plan('2026-10-16T02:00Z', { eventTypeIds: [] })).toEqual({
        send: false,
      });
      const report = await buildRehearsalDebrief(tx, context(), {
        eventId: events.atRisk.r4,
      });
      expect(report).toMatchObject({
        guidance: [],
        absences: [{ step: null }],
        production: { atRisk: [], atRiskThreshold: null },
      });
    });
  },
);

// Remove only catalog lookups, the template's non-text literals, and
// expressions without quoted strings. Keep unfamiliar markup visible too.
function hasFixedPhrase(part: string) {
  const remaining = part
    .replace(/\{\{\s*'debrief\.\w+'\s*\|\s*t\b[^'"{}]*\}\}/g, '')
    .replace(
      /\{%\s*assign \w+ = [\w.]+ \| date_local:'date', event\.timeZone\s*%\}/g,
      '',
    )
    .replace(/\{%\s*(?:if|elsif) [\w.]+ != '1?'\s*%\}/g, '')
    .replace(/\{\{[^'"{}]*\}\}|\{%[^'"{}]*%\}/g, '')
    .replace(
      /<\/?(?:a|div|h1|h2|table|tr|thead|th|td|tbody|tfoot|strong|span|p|ul|li)(?: scope="(?:col|row)"| style="[a-z0-9:;#% -]+"| href="\/people\/")*>/g,
      '',
    );
  return /[a-z]/i.test(remaining);
}

test.each([
  '<h2>Hardcoded heading</h2>',
  "{{ 'Hardcoded heading' }}",
  '{% assign heading = "Hardcoded heading" %}{{ heading }}',
  '<p title="Hardcoded heading">{{ p.displayName }}</p>',
])('the localization guard catches %s', (part) => {
  expect(hasFixedPhrase(part)).toBe(true);
});

test('debrief parameters are strict and fixed phrases come from the catalog', () => {
  expect(kind.parameters.parse({})).toEqual({
    eventTypeIds: null,
    lookbackHours: 24,
  });
  for (const params of [
    { lookbackHours: 0 },
    { lookbackHours: 169 },
    { atRiskThreshold: '0' },
    { countProjected: 'true' },
    { other: 1 },
  ])
    expect(kind.parameters.safeParse(params).success).toBe(false);
  for (const part of [
    kind.template.subject,
    kind.template.text,
    kind.template.html,
  ]) {
    expect(hasFixedPhrase(part)).toBe(false);
  }
});
