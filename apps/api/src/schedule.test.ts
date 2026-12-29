import { z } from '@hono/zod-openapi';
import { Temporal, timeContext } from '@tactus/clock';
import * as commands from '@tactus/commands';
import {
  createProductionCommand,
  createEventCommand,
  grantRoleCommand,
  runCommand,
  setEventStatusCommand,
  updateEventCommand,
} from '@tactus/commands';
import { SYNTHETIC_SENSITIVE_PREFIX, type SeededOrg } from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import { ORG_A, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { orgRequest } from './fixtures/org.ts';
import { VALID_ID } from './fixtures/app.ts';
import { setupReads, withFormerLogin } from '../test/reads.ts';
import { EventsPage } from './routes/schedule.ts';

afterEach(() => {
  vi.useRealTimers();
});

type Fixture = Awaited<ReturnType<typeof setupReads>>;
function context({ clock, admin }: Fixture) {
  return {
    ...timeContext(clock, null),
    actor: { kind: 'person', id: admin },
    orgId: ORG_A,
    requestId: VALID_ID,
    source: 'admin',
  } as const;
}

function read({ request }: Fixture) {
  return async (path: string, asOf?: string): Promise<unknown> => {
    const response = await request(path, {
      headers: asOf ? { 'Tactus-As-Of': asOf } : {},
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
    return JSON.parse(text);
  };
}
const now = SYNTHETIC_NOW.toString();
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

function expectedProduction({ rows }: SeededOrg, id: string) {
  const row = rows.production.find((p) => p.id === id);
  if (!row) throw new Error('Missing production');
  const events = rows.event
    .filter((e) => e.productionId === id)
    .sort(
      (a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt) || byId(a, b),
    );
  const from = events[0]?.startsAt.toString();
  const to = events
    .map((e) => e.endsAt.toString())
    .sort()
    .at(-1);
  const anchorAt =
    events.findLast((e) => e.status !== 'cancelled')?.startsAt.toString() ??
    null;
  const summary = {
    id,
    name: row.name,
    state: row.state,
    seasonId: row.seasonId,
    ensembleId: row.ensembleId,
    span: from && to ? { from, to } : null,
    anchorAt,
    eventCount: events.length,
  };
  return {
    summary,
    events: events.map((e) => {
      const type = rows.eventType.find((t) => t.id === e.eventTypeId);
      if (!type) throw new Error('Missing type');
      const { id, name, color, tracksAttendance } = type;
      return {
        id: e.id,
        title: e.title,
        productionId: e.productionId,
        eventType: { id, name, color, tracksAttendance },
        status: e.status,
        startsAt: e.startsAt.toString(),
        endsAt: e.endsAt.toString(),
        timeZone: e.timeZone,
        allDay: e.allDay,
        startDate: e.startDate?.toString() ?? null,
        endDate: e.endDate?.toString() ?? null,
        callAt: e.callAt?.toString() ?? null,
        location: e.location,
        public: e.public,
        weight: e.weightOverride ?? type.defaultWeight,
      };
    }),
  };
}

dbTest(
  'seasons and production summaries match the seeded org, including the ordered event definitions',
  async ({ freshDb }) => {
    const fixture = await setupReads(freshDb);
    const { a } = fixture;
    const get = read(fixture);
    expect(await get('seasons')).toEqual({
      asOf: now,
      nextCursor: null,
      items: a.rows.season
        .toSorted(byId)
        .map(({ id, name, startsOn, endsOn }) => ({
          id,
          name,
          startsOn: startsOn.toString(),
          endsOn: endsOn.toString(),
        })),
    });
    const season = a.handles.currentSeason;
    expect(await get('productions?seasonId=' + season)).toEqual({
      asOf: now,
      nextCursor: null,
      items: a.rows.production
        .filter((p) => p.seasonId === season)
        .sort(byId)
        .map((p) => expectedProduction(a, p.id).summary),
    });
    const { summary, events } = expectedProduction(
      a,
      a.handles.currentProduction,
    );
    const path = 'productions/' + summary.id;
    const detail = {
      ...summary,
      events,
      canReadRoster: true,
      canReadAttendance: true,
    };
    expect(await get(path)).toEqual({ ...detail, asOf: now });
    const asOf = '2026-10-20T23:00:00Z';
    expect(await get(path, asOf)).toEqual({ ...detail, asOf });
    const next = 'events/' + a.handles.nextRehearsal;
    expect(await get(next, asOf)).toEqual({
      ...z.looseObject({ asOf: z.string() }).parse(await get(next)),
      asOf,
    });
    expect(await get('events/' + a.handles.retreat)).toMatchObject({
      weight: '2.00',
      startDate: null,
      endDate: null,
      allDay: false,
      production: { id: summary.id, name: summary.name },
    });
    expect(await get('events/' + a.handles.cancelledEvent)).toMatchObject({
      status: 'cancelled',
    });
  },
);

dbTest(
  'invariant 52: a production manager sees only the authorized event snapshot across a concurrent move',
  async ({ freshDb }) => {
    const fixture = await withFormerLogin(freshDb);
    const { a, former, formerRequest: manager, pool } = fixture;
    const { currentProduction, pastProduction, pastRehearsal } = a.handles;
    const path = 'events/' + pastRehearsal;
    await runCommand(pool, context(fixture), grantRoleCommand, {
      orgPersonId: former.id,
      role: 'production_manager',
      productionId: currentProduction,
    });
    const before = await read(fixture)(path);
    const create = commands.createPermissions;
    // Commit on a second connection after the real scope check, before
    // getEvent selects the title and joins the production.
    const hook = vi
      .spyOn(commands, 'createPermissions')
      .mockImplementation((db, options) => {
        const permissions = create(db, options);
        return {
          ...permissions,
          async assert(capability, target) {
            await permissions.assert(capability, target);
            if (
              capability === 'schedule:read' &&
              target?.kind === 'event' &&
              target.eventId === pastRehearsal
            ) {
              await runCommand(pool, context(fixture), updateEventCommand, {
                eventId: pastRehearsal,
                productionId: pastProduction,
                title: 'Moved rehearsal',
              });
            }
          },
        };
      });
    try {
      expect(await read({ ...fixture, request: manager })(path)).toEqual(
        before,
      );
    } finally {
      hook.mockRestore();
    }
    expect(await read(fixture)(path)).toMatchObject({
      production: { id: pastProduction },
      title: 'Moved rehearsal',
    });
    expect((await manager(path)).status).toBe(403);
  },
);

dbTest(
  'cancelling the final event moves the anchor without shrinking the span',
  async ({ freshDb }) => {
    const fixture = await setupReads(freshDb);
    const { a, pool } = fixture;
    const { summary, events } = expectedProduction(
      a,
      a.handles.currentProduction,
    );
    const last = events.at(-1);
    const previous = events
      .slice(0, -1)
      .findLast((e) => e.status !== 'cancelled');
    if (!last || !previous) throw new Error('Missing concert');
    await runCommand(pool, context(fixture), setEventStatusCommand, {
      eventId: last.id,
      status: 'cancelled',
    });
    expect(await read(fixture)('productions/' + summary.id)).toMatchObject({
      ...summary,
      anchorAt: previous.startsAt,
    });
  },
);

dbTest(
  'all-day dates, changed time and half-open event overlaps across ID pages',
  async ({ freshDb }) => {
    const fixture = await setupReads(freshDb);
    const { a, pool } = fixture;
    const get = read(fixture);
    const other = a.rows.event.find((e) => !e.productionId);
    if (!other) throw new Error('Missing standalone event');
    const timing = {
      allDay: true,
      startDate: '2026-10-31',
      endDate: '2026-11-01',
      timeZone: 'America/New_York',
    } as const;
    await runCommand(pool, context(fixture), updateEventCommand, {
      eventId: other.id,
      timing,
    });
    expect(await get('events/' + other.id)).toMatchObject({
      ...timing,
      startsAt: '2026-10-31T04:00:00Z',
      endsAt: '2026-11-02T05:00:00Z',
      production: null,
      scheduleChangedAt: now,
    });
    const { events } = expectedProduction(a, a.handles.currentProduction);
    const first = events[0];
    const last = events.at(-1);
    if (!first || !last) throw new Error('Missing boundary events');
    const from = first.endsAt;
    const to = last.startsAt;
    const expected = a.rows.event.filter(
      (e) =>
        e.id !== other.id &&
        Temporal.Instant.compare(e.endsAt, from) > 0 &&
        Temporal.Instant.compare(e.startsAt, to) < 0,
    );
    expect(expected.length).toBeGreaterThan(1);
    for (const standalone of [true, false]) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({
          from,
          to,
          limit: '1',
          standalone: String(standalone),
        });
        if (cursor) query.set('cursor', cursor);
        const page = EventsPage.parse(await get('events?' + query.toString()));
        expect(page.asOf).toBe(now);
        ids.push(...page.items.map((e) => e.id));
        expect(ids.length).toBeLessThanOrEqual(expected.length);
        cursor = page.nextCursor;
      } while (cursor);
      expect(ids).toEqual(
        expected
          .filter((e) => !standalone || !e.productionId)
          .map((e) => e.id)
          .sort(),
      );
    }
    // An event ending at the lower boundary or starting at the upper boundary is excluded.
    const until = 'events?from=' + from + '&to=';
    const justAfter = Temporal.Instant.from(to)
      .add({ nanoseconds: 1 })
      .toString();
    expect(
      EventsPage.parse(await get(until + justAfter)).items.map((e) => e.id),
    ).toContain(last.id);
    const edge =
      'events?standalone=true&from=2026-10-31T04:00:00-04:00&to=2026-11-01T01:00:00Z';
    expect(await get(edge)).toMatchObject({ items: [{ id: other.id }] });
    for (const query of [
      'from=invalid&to=' + to,
      'from=' + from,
      'from=' + to + '&to=' + from,
      'from=' + to + '&to=' + to,
      'from=' +
        from +
        '&to=' +
        Temporal.Instant.from(from)
          .add({ hours: 401 * 24 })
          .toString(),
    ])
      expect((await fixture.request('events?' + query)).status).toBe(422);
  },
);

dbTest(
  'foreign path and query IDs have the unknown-route response and login alone grants no schedule reads',
  async ({ freshDb }) => {
    const { a, b, request, formerRequest } = await withFormerLogin(freshDb);
    const paths = ({ handles: h }: SeededOrg) => [
      'productions?seasonId=' + h.currentSeason,
      'productions/' + h.currentProduction,
      'events/' + h.nextRehearsal,
    ];
    const bodies = [];
    for (const path of [...paths(b), 'missing']) {
      const response = await request(path);
      expect(response.status).toBe(404);
      bodies.push({
        ...z.looseObject({ instance: z.string() }).parse(await response.json()),
        instance: null,
      });
    }
    for (const body of bodies) expect(body).toEqual(bodies.at(-1));
    for (const path of [
      ...paths(a),
      'seasons',
      'events?from=2026-10-23T00:00:00Z&to=2026-11-01T00:00:00Z',
    ])
      expect((await formerRequest(path)).status).toBe(403);
  },
);

dbTest(
  'members can read empty and entirely cancelled productions without a phantom performance',
  async ({ freshDb }) => {
    const fixture = await setupReads(freshDb);
    const { a, app, pool, member } = fixture;
    const reference = a.rows.production[0];
    const type = a.rows.eventType[0];
    if (!reference || !type) throw new Error('Missing production fixtures');
    const { productionId } = await runCommand(
      pool,
      context(fixture),
      createProductionCommand,
      {
        ensembleId: reference.ensembleId,
        seasonId: a.handles.currentSeason,
        state: 'proposed',
        name: 'Season preview',
      },
    );
    const request = await orgRequest(app, { orgId: ORG_A, personId: member });
    const get = read({ ...fixture, request });
    const path = 'productions/' + productionId;
    expect(await get(path)).toMatchObject({
      span: null,
      anchorAt: null,
      eventCount: 0,
      canReadRoster: false,
      canReadAttendance: false,
      events: [],
    });
    const startsAt = '2026-12-10T20:00:00Z';
    const endsAt = '2026-12-10T22:00:00Z';
    const { eventId } = await runCommand(
      pool,
      context(fixture),
      createEventCommand,
      {
        productionId,
        eventTypeId: type.id,
        title: 'Preview',
        timing: { allDay: false, startsAt, endsAt },
        status: 'cancelled',
      },
    );
    expect(await get(path)).toMatchObject({
      span: { from: startsAt, to: endsAt },
      anchorAt: null,
      eventCount: 1,
      events: [{ id: eventId, status: 'cancelled' }],
    });
  },
);
