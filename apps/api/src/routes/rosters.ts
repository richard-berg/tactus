import { z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Temporal, TimeTravel } from '@tactus/clock';
import { CommandNotFound } from '@tactus/commands';
import {
  countsForAttendance,
  effectiveRosterStatuses,
  effectiveSections,
  policyPhaseSql,
  rosterEntriesAt,
  schema,
  timeTravelFilter,
  type DbExecutor,
} from '@tactus/db';
import {
  ATTENDANCE_CATEGORIES,
  ATTENDANCE_SOURCES,
  displayName,
  isUnmarked,
  OVERRIDE_CATEGORIES,
  ROSTER_CATEGORIES,
  RSVP_VALUES,
} from '@tactus/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { field } from '../fields.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { issueCodeMessage, problem, problemResponses } from '../problems.ts';
import { EventSummary, productionEvents } from './schedule.ts';

const {
  production,
  event,
  eventType,
  orgPerson: person,
  section,
  sectionAssignment,
  productionSectionOverride,
  rosterStateDef: state,
  rosterEntry,
  rosterEventOverride: override,
  attendanceValueDef: value,
  rsvp,
  attendance,
} = schema;
const color = () => z.string().regex(/^#[0-9a-f]{6}$/);
const identity = {
  orgPersonId: field(z.uuid(), person.id),
  displayName: field(
    z.string(),
    person.givenName,
    person.preferredName,
    person.familyName,
  ),
  givenName: field(z.string(), person.givenName),
  familyName: field(z.string().nullable(), person.familyName),
  sectionId: field(
    z.uuid().nullable(),
    sectionAssignment.sectionId,
    productionSectionOverride.sectionId,
  ),
};
export const RosterView = z
  .object({
    asOf: z.iso.datetime(),
    sections: z.array(
      z.object({
        id: field(z.uuid(), section.id),
        name: field(z.string(), section.name),
        abbreviation: field(z.string().nullable(), section.abbreviation),
        color: field(color().nullable(), section.color),
        parentSectionId: field(z.uuid().nullable(), section.parentSectionId),
        order: field(z.int(), section.sortOrder),
      }),
    ),
    stateDefs: z.array(
      z.object({
        id: field(z.uuid(), state.id),
        name: field(z.string(), state.name),
        color: field(color(), state.color),
        order: field(z.int(), state.sortOrder),
        category: field(z.enum(ROSTER_CATEGORIES), state.category),
      }),
    ),
    entries: z.array(
      z.object({
        ...identity,
        sectionSource: field(
          z.enum(['override', 'anchor', 'span']).nullable(),
          sectionAssignment.sectionId,
          productionSectionOverride.sectionId,
        ),
        stateDefId: field(z.uuid().nullable(), rosterEntry.rosterStateDefId),
        eventOverrides: z.array(
          z.object({
            eventId: field(z.uuid(), override.eventId),
            category: field(z.enum(OVERRIDE_CATEGORIES), override.category),
          }),
        ),
      }),
    ),
  })
  .openapi('RosterView');

export const AttendanceGrid = z
  .object({
    asOf: z.iso.datetime(),
    events: z.array(EventSummary),
    valueDefs: z.array(
      z.object({
        id: field(z.uuid(), value.id),
        name: field(z.string(), value.name),
        color: field(color(), value.color),
        order: field(z.int(), value.sortOrder),
        category: field(z.enum(ATTENDANCE_CATEGORIES), value.category),
        credit: field(z.string().nullable(), value.credit),
        flagInDebrief: field(z.boolean(), value.flagInDebrief),
      }),
    ),
    rows: z.array(
      z.object({
        ...identity,
        cells: z.array(
          z.object({
            eventId: field(z.uuid(), event.id),
            rosterCategory: field(
              z.enum(ROSTER_CATEGORIES).nullable(),
              state.category,
              override.category,
            ),
            rsvp: field(z.enum(RSVP_VALUES).nullable(), rsvp.value),
            attendanceValueId: field(
              z.uuid().nullable(),
              attendance.attendanceValueDefId,
            ),
            attendanceSource: field(
              z.enum(ATTENDANCE_SOURCES).nullable(),
              attendance.source,
            ),
            unmarked: field(
              z.boolean(),
              state.category,
              override.category,
              eventType.tracksAttendance,
              event.status,
              event.startsAt,
              event.endsAt,
              production.state,
              production.cancelledAt,
              attendance.attendanceValueDefId,
            ),
          }),
        ),
      }),
    ),
  })
  .openapi('AttendanceGrid');

const request = { params: OrgParams.extend({ productionId: z.uuid() }) };
const getRoster = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}productions/{productionId}/roster`,
  tags: ['rosters'],
  operationId: 'getProductionRoster',
  summary:
    'List active roster entries and event overrides by effective section',
  request,
  responses: {
    200: {
      description: 'Roster and section definitions.',
      content: { 'application/json': { schema: RosterView } },
    },
    ...problemResponses,
  },
});
const getAttendance = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}productions/{productionId}/attendance`,
  tags: ['rosters'],
  operationId: 'getProductionAttendance',
  summary: 'Show attendance and RSVPs by person and event',
  request,
  responses: {
    200: {
      description: 'One cell per event in start time and ID order.',
      content: { 'application/json': { schema: AttendanceGrid } },
    },
    ...problemResponses,
  },
});

const MAX_EVENTS = 200;
const MAX_ROWS = 1000;

type Scope = {
  orgId: string;
  productionId: string;
  at: Temporal.Instant;
  timeTravel: TimeTravel | null;
};

// Reuse the exact same predicates for membership and the grid. A late mark
// must not disclose even the person's presence in a historical view.
function visible(
  table: typeof rsvp | typeof attendance,
  { orgId, productionId, timeTravel }: Scope,
) {
  return and(
    eq(table.orgId, orgId),
    eq(event.orgId, orgId),
    eq(event.productionId, productionId),
    timeTravelFilter(table, timeTravel),
  );
}

async function participants(db: DbExecutor, scope: Scope, grid: boolean) {
  const { orgId, productionId, at } = scope;
  const tenant = sql`${orgId}::uuid`;
  const additional = grid
    ? sql`
        union select ${rsvp.orgPersonId} from ${rsvp}
          join ${event} on ${event.id} = ${rsvp.eventId}
          where ${visible(rsvp, scope)}
        union select ${attendance.orgPersonId} from ${attendance}
          join ${event} on ${event.id} = ${attendance.eventId}
          where ${visible(attendance, scope)}`
    : sql``;
  const rows = await db
    .select({
      orgPersonId: person.id,
      givenName: person.givenName,
      familyName: person.familyName,
      preferredName: person.preferredName,
      stateDefId: sql<string | null>`members.roster_state_def_id`,
      sectionId: sql<string | null>`parts.section_id`,
      sectionSource: sql<string | null>`parts.source`,
    })
    .from(person)
    .innerJoin(
      sql`(with active as (
        select org_person_id, roster_state_def_id
        from ${rosterEntriesAt(at, tenant)} entries
        where production_id = ${productionId}
      )
      select ids.org_person_id, active.roster_state_def_id from (
        select org_person_id from active
        union select ${override.orgPersonId} from ${override}
          where ${override.orgId} = ${tenant} and ${override.productionId} = ${productionId}
        ${additional}
      ) ids left join active using (org_person_id)) members`,
      sql`members.org_person_id=${person.id}`,
    )
    .leftJoin(
      sql`${effectiveSections({ orgId: tenant, productionId })} parts`,
      sql`parts.org_person_id=${person.id}`,
    )
    .where(eq(person.orgId, orgId))
    .orderBy(person.id)
    .limit(MAX_ROWS + 1);
  return rows.map((row) => ({ ...row, displayName: displayName(row) }));
}

async function roster(
  db: DbExecutor,
  scope: Scope,
  ensembleId: string,
  people: Awaited<ReturnType<typeof participants>>,
) {
  const { orgId, productionId } = scope;
  const sections = await db
    .select({
      id: section.id,
      name: section.name,
      abbreviation: section.abbreviation,
      color: section.color,
      parentSectionId: section.parentSectionId,
      order: section.sortOrder,
    })
    .from(section)
    .where(and(eq(section.orgId, orgId), eq(section.ensembleId, ensembleId)))
    .orderBy(section.sortOrder, section.id);
  const stateDefs = await db
    .select({
      id: state.id,
      name: state.name,
      color: state.color,
      order: state.sortOrder,
      category: state.category,
    })
    .from(state)
    .where(eq(state.orgId, orgId))
    .orderBy(state.sortOrder, state.id);
  const overrides = await db
    .select({
      personId: override.orgPersonId,
      eventId: override.eventId,
      category: override.category,
    })
    .from(override)
    .where(
      and(eq(override.orgId, orgId), eq(override.productionId, productionId)),
    )
    .orderBy(override.eventId);
  const byPerson = Map.groupBy(overrides, (o) => o.personId);
  return {
    asOf: scope.at.toString(),
    sections,
    stateDefs,
    entries: people.map((row) => ({
      ...row,
      eventOverrides: byPerson.get(row.orgPersonId) ?? [],
    })),
  };
}

async function grid(
  db: DbExecutor,
  scope: Scope,
  people: Awaited<ReturnType<typeof participants>>,
) {
  const { orgId, productionId, at } = scope;
  const events = await productionEvents(
    db,
    orgId,
    productionId,
    MAX_EVENTS + 1,
  );
  if (events.length > MAX_EVENTS) return null;
  const valueDefs = await db
    .select({
      id: value.id,
      name: value.name,
      color: value.color,
      order: value.sortOrder,
      category: value.category,
      credit: value.credit,
      flagInDebrief: value.flagInDebrief,
    })
    .from(value)
    .where(eq(value.orgId, orgId))
    .orderBy(value.sortOrder, value.id);
  // The displayed category follows the snapshot. Only the roster at the
  // event's start determines who was expected, as in policyFacts().
  const productionScope = { orgId: sql`${orgId}::uuid`, productionId };
  const snapshot = effectiveRosterStatuses({ ...productionScope, at });
  const { rows: rosterRows } = await db.execute<{
    personId: string;
    eventId: string;
    category: string;
  }>(sql`select org_person_id as "personId", event_id as "eventId", category
     from ${snapshot} statuses`);
  const atStart = effectiveRosterStatuses(productionScope);
  const personId = sql<string>`statuses.org_person_id`;
  const counts = countsForAttendance(event, eventType, production);
  const phase = policyPhaseSql(
    sql`${event.startsAt}`,
    sql`${event.endsAt}`,
    at,
  );
  const expectedRows = await db
    .select({
      personId,
      eventId: event.id,
      countedPast: sql<boolean>`${counts} and ${phase} = 'past'`,
    })
    .from(event)
    .innerJoin(
      production,
      and(eq(production.orgId, orgId), eq(production.id, event.productionId)),
    )
    .innerJoin(
      eventType,
      and(eq(eventType.orgId, orgId), eq(eventType.id, event.eventTypeId)),
    )
    .innerJoin(sql`${atStart} statuses`, sql`statuses.event_id = ${event.id}`)
    .where(
      and(
        eq(event.orgId, orgId),
        eq(event.productionId, productionId),
        sql`statuses.category = 'on_roster'`,
        // Past rosters may include people outside this bounded grid.
        inArray(
          personId,
          people.map((p) => p.orgPersonId),
        ),
      ),
    );
  const replies = await db
    .select({
      personId: rsvp.orgPersonId,
      eventId: rsvp.eventId,
      value: rsvp.value,
    })
    .from(rsvp)
    .innerJoin(event, eq(event.id, rsvp.eventId))
    .where(visible(rsvp, scope));
  const marks = await db
    .select({
      personId: attendance.orgPersonId,
      eventId: attendance.eventId,
      valueId: attendance.attendanceValueDefId,
      source: attendance.source,
    })
    .from(attendance)
    .innerJoin(event, eq(event.id, attendance.eventId))
    .where(visible(attendance, scope));
  function index<T extends { personId: string; eventId: string }>(items: T[]) {
    return new Map(items.map((item) => [item.personId + item.eventId, item]));
  }
  const categories = index(rosterRows),
    expected = index(expectedRows),
    responses = index(replies),
    values = index(marks);
  const rows = people.map((person) => ({
    ...person,
    cells: events.map(({ id: eventId }) => {
      const key = person.orgPersonId + eventId;
      const expectation = expected.get(key);
      const mark = values.get(key);
      return {
        eventId,
        rosterCategory: categories.get(key)?.category ?? null,
        rsvp: responses.get(key)?.value ?? null,
        attendanceValueId: mark?.valueId ?? null,
        attendanceSource: mark?.source ?? null,
        unmarked: isUnmarked({
          expected: expectation !== undefined,
          past: expectation?.countedPast ?? false,
          marked: !!mark,
        }),
      };
    }),
  }));
  return { asOf: at.toString(), events, valueDefs, rows };
}

async function load(
  db: DbExecutor,
  scope: Scope,
  kind: 'roster' | 'attendance',
) {
  const { orgId, productionId } = scope;
  const [found] = await db
    .select({
      ensembleId: production.ensembleId,
      eventCount: sql<number>`(select count(*)::int from ${event} e where e.org_id = ${orgId} and e.production_id = ${productionId})`,
    })
    .from(production)
    .where(and(eq(production.orgId, orgId), eq(production.id, productionId)));
  if (!found) throw new CommandNotFound();
  if (found.eventCount > MAX_EVENTS) return null;
  const people = await participants(db, scope, kind === 'attendance');
  if (people.length > MAX_ROWS) return null;
  return kind === 'attendance'
    ? grid(db, scope, people)
    : roster(db, scope, found.ensembleId, people);
}

export function registerRosters(app: OpenAPIHono<AppEnv>) {
  const tooBig = {
    errors: [
      {
        pointer: '/path/productionId',
        code: 'too_big',
        message: issueCodeMessage('too_big'),
      },
    ],
  };
  app.openapi(getRoster, async (c) => {
    const { org, clock, timeTravel } = requireOrg(c);
    const { productionId } = c.req.valid('param');
    const result = await orgRead(
      c,
      'rosters:read',
      (db) =>
        load(
          db,
          { orgId: org.id, productionId, at: clock.now(), timeTravel },
          'roster',
        ),
      { kind: 'production', productionId },
    );
    if (!result) return problem(c, 'validation-failed', tooBig);
    return c.json(RosterView.parse(result), 200);
  });
  app.openapi(getAttendance, async (c) => {
    const { org, clock, timeTravel } = requireOrg(c);
    const { productionId } = c.req.valid('param');
    const result = await orgRead(
      c,
      'attendance:read',
      (db) =>
        load(
          db,
          { orgId: org.id, productionId, at: clock.now(), timeTravel },
          'attendance',
        ),
      { kind: 'production', productionId },
    );
    if (!result) return problem(c, 'validation-failed', tooBig);
    return c.json(AttendanceGrid.parse(result), 200);
  });
}
