import { effectiveRosterStatuses, schema, timeTravelFilter } from '@tactus/db';
import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ReportKind } from './reports/registry.ts';
import { defineCatalog } from './templates/catalogs/index.ts';

const { event: e, rsvp: r, orgPerson: p } = schema;
const body =
  '{% for row in rows %}{{ row.person }} {{ row.answer }}\n{% else %}No RSVPs to list.{% endfor %}';
const parameters = z.strictObject({
  includeMissing: z.boolean().default(true),
});

/** Synthetic kind for schedule and replay tests. Never in the product registry. */
export const rsvpListReportKind: ReportKind<z.infer<typeof parameters>> = {
  kind: 'rsvp_list',
  parameters,
  urgency: 'normal',
  catalog: defineCatalog('event_relative', 1, [
    {
      path: 'when',
      type: 'instant',
      description: 'Start',
      dataClass: 'directory',
      sources: [{ table: e, column: e.startsAt.name }],
    },
    {
      path: 'rows',
      type: 'list',
      description: 'Expected people',
      dataClass: 'directory',
      sources: [],
      item: [
        {
          path: 'person',
          type: 'string',
          description: 'Name',
          dataClass: 'directory',
          sources: [{ table: p, column: p.givenName.name }],
        },
        {
          path: 'answer',
          type: 'string',
          description: 'Answer',
          dataClass: 'directory',
          sources: [{ table: r, column: r.value.name }],
        },
      ],
    },
  ]),
  template: {
    subject: "RSVPs {{ when | date_local:'time' }}",
    text: body,
    html: '<pre>' + body + '</pre>',
  },
  async canView(permissions, subject) {
    return (
      subject?.type === 'event' &&
      (await permissions.can('attendance:read', {
        kind: 'event',
        eventId: subject.id,
      }))
    );
  },
  async plan(ctx, tx, params) {
    const { orgId } = ctx;
    const [event] = await tx
      .select({ id: e.id, start: e.startsAt })
      .from(e)
      .where(
        and(
          eq(e.orgId, orgId),
          ne(e.status, 'cancelled'),
          gt(e.startsAt, ctx.clock.now()),
        ),
      )
      .orderBy(e.startsAt, e.id)
      .limit(1);
    if (!event) return { send: false };
    const roster = effectiveRosterStatuses({
      orgId: sql`${orgId}::uuid`,
      eventId: event.id,
    });
    const people = await tx
      .select({ person: p.givenName, answer: r.value })
      .from(p)
      .leftJoin(
        r,
        and(
          eq(r.orgId, orgId),
          eq(r.orgPersonId, p.id),
          eq(r.eventId, event.id),
          timeTravelFilter(r, ctx.timeTravel),
        ),
      )
      .where(
        and(
          eq(p.orgId, orgId),
          sql`${p.id} in (select org_person_id from ${roster} expected where category='on_roster')`,
        ),
      )
      .orderBy(p.id);
    const rows = people
      .filter((row) => params.includeMissing || row.answer !== null)
      .map((row) => ({ ...row, answer: row.answer ?? 'pending' }));
    return {
      send: true,
      subjectRef: { type: 'event', id: event.id },
      inbox: { title: 'RSVPs', summary: 'Next event' },
      data: { when: event.start.toString(), rows },
    };
  },
};
