import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_EVENT_TYPES,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_A_SECTIONS,
  seedLeave,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { renderTemplate } from '../../../templates/engine.ts';
import { createReportKindRegistry } from '../../registry.ts';
import { buildPreRehearsalDashboard, preRehearsalReportKind } from './index.ts';

const { winter } = ORG_A_EVENTS;
const eventId = winter.rehearsal2;
const instant = (s: string) => Temporal.Instant.from(s);
const afternoon = instant('2026-11-16T19:00:00Z');
const clock = new FixedClock(afternoon);
function context(at: Temporal.Instant) {
  return {
    ...timeContext(clock, { instant: at }),
    orgId: ORG_A,
    locale: 'en',
    appUrl: 'https://app.example.test/o/org-a',
    requestId: SYNTHETIC_REQUEST_ID,
    actor: { kind: 'person' as const, id: SYNTHETIC_ACTOR },
  };
}
const registry = createReportKindRegistry([preRehearsalReportKind]);

dbTest(
  'pre-rehearsal: one status per expected singer, section tree, name order, and escaped localized mail',
  async ({ freshDb }) => {
    const client = await freshDb.migrator();
    await seedLeave(client);
    await asTenant(client, ORG_A, async () => {
      const db = drizzle({ client });
      const orgId = ORG_A;
      const productionId = ORG_A_PRODUCTIONS.winter;
      const validDuring = { from: SYNTHETIC_NOW, to: null };
      const id = () => uuidv7(clock);
      const lin = ORG_A_PEOPLE[0];
      if (!lin) throw new Error('Missing fixture');
      await db.insert(schema.rsvp).values({
        orgId,
        id: id(),
        eventId,
        orgPersonId: lin.id,
        source: 'import',
        value: 'no',
        recordedAt: SYNTHETIC_NOW,
      });
      for (const [givenName, value, sectionId] of [
        ['Virtual', 'virtual', ORG_A_SECTIONS.soprano],
        ['Yes', 'yes', ORG_A_SECTIONS.s2],
        ['Maybe', 'maybe', ORG_A_SECTIONS.t1],
        ['No <b>&', 'no', ORG_A_SECTIONS.s2],
        ['Before', 'no', ORG_A_SECTIONS.s2],
        ['Blank', null, null],
        ['Candidate', 'no', null],
      ] as const) {
        const orgPersonId = id();
        await db.insert(schema.orgPerson).values({
          orgId,
          id: orgPersonId,
          givenName,
          sharedFields: [],
          overriddenFields: [],
        });
        await db.insert(schema.rosterEntry).values({
          orgId,
          id: id(),
          orgPersonId,
          productionId,
          rosterStateDefId:
            givenName === 'Candidate'
              ? ORG_A_ROSTER_STATES.maybe
              : ORG_A_ROSTER_STATES.yes,
          validDuring,
        });
        if (sectionId)
          await db.insert(schema.sectionAssignment).values({
            orgId,
            id: id(),
            orgPersonId,
            ensembleId: ORG_A_ENSEMBLES.chorus,
            sectionId,
            validDuring,
          });
        if (value)
          await db.insert(schema.rsvp).values({
            orgId,
            id: id(),
            orgPersonId,
            eventId,
            value,
            source: 'self',
            recordedAt: SYNTHETIC_NOW,
          });
      }
    });
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const tx = drizzle({ client: app });
      const ctx = context(afternoon);
      const report = await buildPreRehearsalDashboard(tx, ctx, {});
      expect(report?.event.id).toBe(eventId);
      expect(report?.totals).toEqual({
        confirmed: 3,
        maybe: 1,
        absent: 2,
        excused: 1,
        not_marked: 1,
      });
      expect(report?.sections.map((row) => row.sectionId)).toEqual([
        ORG_A_SECTIONS.soprano,
        ORG_A_SECTIONS.s2,
        ORG_A_SECTIONS.t1,
        null,
      ]);
      expect(report?.lists).toMatchObject({
        absent: [{ displayName: 'Before' }, { displayName: 'No <b>&' }],
        partial: [{ displayName: 'Tenor Synthetic' }],
        virtual: [{ displayName: 'Virtual' }],
        maybe: [{ displayName: 'Maybe' }],
        excused: [{ displayName: 'Lin Linked' }],
        notMarked: [{ displayName: 'Blank' }],
      });
      const kind = registry.get('pre_rehearsal');
      if (!kind) throw new Error('Missing report');
      const planned = await kind.plan(
        ctx,
        tx,
        kind.parameters.parse({ eventTypeIds: [ORG_A_EVENT_TYPES.rehearsal] }),
        afternoon,
      );
      if (!planned.send) throw new Error('Expected a plan');
      expect(planned).toMatchObject({
        subjectRef: { type: 'event', id: eventId },
        inbox: { title: 'Pre-rehearsal', summary: '3 confirmed, 1 not marked' },
      });
      const rendered = await renderTemplate(kind.compiled, planned.data, {
        locale: 'en',
        timeZone: 'UTC',
      });
      expect(rendered.subject).toBe(
        'Expected at Synthetic rehearsal 2, November 16, 2026',
      );
      expect(rendered.text).toMatchInlineSnapshot(`
      "Expected at Synthetic rehearsal 2, November 16, 2026

      Section | Confirmed | Maybe | Absent | Excused | Not marked
      Soprano | 1 | 0 | 0 | 0 | 0
      Soprano 2 | 1 | 0 | 2 | 1 | 0
      Tenor 1 | 1 | 1 | 0 | 0 | 0
      No section | 0 | 0 | 0 | 0 | 1
      Total | 3 | 1 | 2 | 1 | 1

      Absent
      - Before (Soprano 2)
      - No <b>& (Soprano 2)

      Partial
      - Tenor Synthetic (Tenor 1)

      Virtual
      - Virtual (Soprano)

      Maybe
      - Maybe (Tenor 1)

      Excused
      - Lin Linked (Soprano 2)

      Not marked
      - Blank (No section)
      "
    `);
      expect(rendered.html.match(/<tr>/g)).toHaveLength(6);
      expect(rendered.html.match(/<th scope="col"/g)).toHaveLength(6);
      expect(
        rendered.html.match(
          /<a href="https:\/\/app.example.test\/o\/org-a\/people\//g,
        ),
      ).toHaveLength(7);
      expect(rendered.html).toContain('No &lt;b&gt;&amp;');
      expect(rendered.html).not.toContain('<b>');
      expect(rendered.html).not.toContain('@example.test');
      for (const source of [
        kind.template.subject,
        kind.template.text,
        kind.template.html,
      ]) {
        expect(source.replace(/\{[%{].*?[%}]\}|<[^>]+>/gs, '')).not.toMatch(
          /[a-z]/i,
        );
      }
      const prior = await buildPreRehearsalDashboard(
        tx,
        context(instant('2026-10-22T12:00:00Z')),
        { eventId },
      );
      expect(prior?.lists.excused).toEqual([]);
      expect(prior?.lists.absent).toMatchObject([
        { displayName: 'Lin Linked' },
      ]);
      expect(prior?.lists.notMarked).toContainEqual(
        expect.objectContaining({ displayName: 'Tenor Synthetic' }),
      );
    });
  },
);

dbTest(
  'pre-rehearsal: default boundaries, excluded types, and the local send date including just after midnight',
  async ({ freshDb }) => {
    const client = await freshDb.migrator();
    await seedLeave(client);
    const app = await freshDb.app();
    const tx = drizzle({ client: app });
    const plan = (date: string, eventTypeIds: string[] | null = null) => {
      const at = instant(date);
      return preRehearsalReportKind.plan(context(at), tx, { eventTypeIds }, at);
    };
    await asTenant(app, ORG_A, async () => {
      const target = async (at: string) =>
        (await buildPreRehearsalDashboard(tx, context(instant(at)), {}))?.event
          .id;
      expect(await target('2026-11-01T12:00Z')).toBe(winter.rehearsal1);
      expect(await target('2026-11-10T00:00Z')).toBe(winter.rehearsal1);
      expect(await target('2026-11-10T02:29Z')).toBe(winter.rehearsal1);
      expect(await target('2026-11-10T02:30Z')).toBe(eventId);
      expect(await target('2026-11-23T12:00Z')).toBe(winter.rehearsal4);
      expect(await target('2028-01-01T12:00Z')).toBeUndefined();
      expect(await plan('2026-11-15T19:00Z')).toEqual({ send: false });
      expect(
        await plan('2026-11-16T19:00Z', [ORG_A_EVENT_TYPES.concert]),
      ).toEqual({ send: false });
      expect(await plan('2026-11-16T19:00Z', [])).toEqual({ send: false });
    });
    await asTenant(client, ORG_A, () =>
      client.query(
        "update event set starts_at='2026-11-16T23:30Z',time_zone='Europe/Paris' where org_id=$1 and id=$2",
        [ORG_A, eventId],
      ),
    );
    await asTenant(app, ORG_A, async () => {
      expect(await plan('2026-11-16T22:00Z')).toEqual({ send: false });
      expect(await plan('2026-11-16T23:00Z')).toMatchObject({
        send: true,
        subjectRef: { id: eventId },
      });
    });
  },
);

dbTest(
  'pre-rehearsal: yes and partial, no and blank match projected report counts',
  async ({ freshDb }) => {
    const client = await freshDb.migrator();
    await seedLeave(client);
    const concert = winter.concert;
    // The seeded bass said no. The tenor has no response.
    await asTenant(client, ORG_A, async () => {
      const db = drizzle({ client });
      for (const [index, value] of [
        [0, 'yes'],
        [1, 'partial'],
      ] as const) {
        const person = ORG_A_PEOPLE[index];
        if (!person) throw new Error('Missing fixture');
        await db.insert(schema.rsvp).values({
          orgId: ORG_A,
          id: uuidv7(clock),
          orgPersonId: person.id,
          eventId: concert,
          value,
          source: 'self',
          recordedAt: SYNTHETIC_NOW,
        });
      }
    });
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const report = await buildPreRehearsalDashboard(
        drizzle({ client: app }),
        context(afternoon),
        { eventId: concert },
      );
      expect(report?.totals).toEqual({
        confirmed: 2,
        absent: 1,
        not_marked: 1,
        maybe: 0,
        excused: 0,
      });
      expect(report?.lists).toMatchObject({
        absent: [{ displayName: 'Bass' }],
        partial: [{ displayName: 'Al' }],
        notMarked: [{ displayName: 'Tenor Synthetic' }],
      });
    });
  },
);
