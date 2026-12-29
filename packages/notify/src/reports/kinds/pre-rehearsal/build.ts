import type { Temporal, TimeContext } from '@tactus/clock';
import {
  countsForAttendance,
  effectiveRosterStatuses,
  eventSections,
  schema,
  timeTravelFilter,
  type DbExecutor,
} from '@tactus/db';
import {
  displayName,
  PreRehearsalDashboard,
  preRehearsalStatus,
  type RsvpValue,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { formatMessage } from '../../../templates/engine.ts';

const {
  event,
  eventType,
  production,
  section,
  orgPerson,
  rsvp,
  attendance,
  attendanceValueDef,
} = schema;
type Context = TimeContext & { orgId: string; locale?: string };
type Input = {
  eventId?: string | undefined;
  /** Schedules narrow the default search, then check the selected event's local day. */
  schedule?: { eventTypeIds: string[] | null; firesAt: Temporal.Instant };
  /** Check the resolved target in the same snapshot before loading any people. */
  authorize?: (eventId: string) => Promise<void>;
};

export class InvalidPreRehearsalEvent extends AppError<'Invalid rehearsal event'> {
  constructor() {
    super('Invalid rehearsal event');
  }
}

async function resolveEvent(
  tx: DbExecutor,
  orgId: string,
  now: Temporal.Instant,
  { eventId, schedule, authorize }: Input,
) {
  const counted = countsForAttendance(event, eventType, production);
  const [row] = await tx
    .select({
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      timeZone: event.timeZone,
      productionId: production.id,
      productionName: production.name,
      ensembleId: production.ensembleId,
      counted,
    })
    .from(event)
    .innerJoin(
      eventType,
      and(eq(eventType.orgId, orgId), eq(eventType.id, event.eventTypeId)),
    )
    .leftJoin(
      production,
      and(eq(production.orgId, orgId), eq(production.id, event.productionId)),
    )
    .where(
      and(
        eq(event.orgId, orgId),
        eventId !== undefined
          ? eq(event.id, eventId)
          : and(
              isNotNull(event.productionId),
              counted,
              gt(event.endsAt, now),
              schedule?.eventTypeIds
                ? inArray(event.eventTypeId, schedule.eventTypeIds)
                : undefined,
            ),
      ),
    )
    .orderBy(event.startsAt, event.id)
    .limit(1);
  if (!row) return null;
  await authorize?.(row.id);
  if (!row.counted || !row.ensembleId) throw new InvalidPreRehearsalEvent();
  if (schedule) {
    const date = (at: Temporal.Instant) =>
      at.toZonedDateTimeISO(row.timeZone).toPlainDate();
    if (!date(row.startsAt).equals(date(schedule.firesAt))) return null;
  }
  return { ...row, ensembleId: row.ensembleId };
}

async function expectedPeople(tx: DbExecutor, ctx: Context, eventId: string) {
  const { orgId } = ctx;
  const options = { orgId: sql`${orgId}::uuid`, eventId };
  const person = orgPerson;
  return tx
    .select({
      orgPersonId: person.id,
      givenName: person.givenName,
      familyName: person.familyName,
      preferredName: person.preferredName,
      sectionId: sql<string | null>`assigned.section_id`,
      answer: sql<RsvpValue | null>`${rsvp.value}`,
      excused: sql<boolean>`${attendanceValueDef.id} is not null`,
    })
    .from(person)
    .innerJoin(
      sql`${effectiveRosterStatuses(options)} expected`,
      sql`expected.org_person_id = ${person.id} and expected.category = 'on_roster'`,
    )
    .leftJoin(
      sql`${eventSections(options)} assigned`,
      sql`assigned.org_person_id = ${person.id}`,
    )
    .leftJoin(
      rsvp,
      and(
        eq(rsvp.orgId, orgId),
        eq(rsvp.eventId, eventId),
        eq(rsvp.orgPersonId, person.id),
        timeTravelFilter(rsvp, ctx.timeTravel),
      ),
    )
    .leftJoin(
      attendance,
      and(
        eq(attendance.orgId, orgId),
        eq(attendance.eventId, eventId),
        eq(attendance.orgPersonId, person.id),
        timeTravelFilter(attendance, ctx.timeTravel),
      ),
    )
    .leftJoin(
      attendanceValueDef,
      and(
        eq(attendanceValueDef.orgId, orgId),
        eq(attendanceValueDef.id, attendance.attendanceValueDefId),
        eq(attendanceValueDef.category, 'excused'),
      ),
    )
    .where(eq(person.orgId, orgId))
    .orderBy(person.familyName, person.givenName, person.id);
}

async function orderedSections(
  tx: DbExecutor,
  ctx: Context,
  ensembleId: string,
) {
  const definitions = await tx
    .select({
      sectionId: section.id,
      parent: section.parentSectionId,
      name: section.name,
      abbreviation: section.abbreviation,
      color: section.color,
    })
    .from(section)
    .where(
      and(eq(section.orgId, ctx.orgId), eq(section.ensembleId, ensembleId)),
    )
    .orderBy(section.sortOrder, section.id);
  const children = Map.groupBy(definitions, (row) => row.parent);
  const ordered: PreRehearsalDashboard['sections'] = [];
  function visit(parent: string | null) {
    for (const child of children.get(parent) ?? []) {
      ordered.push(child);
      visit(child.sectionId);
    }
  }
  visit(null);
  ordered.push({
    sectionId: null,
    name: formatMessage('report.noSection', ctx.locale ?? 'en', {}),
    abbreviation: null,
    color: null,
  });
  return ordered;
}

function zeroCounts() {
  return { confirmed: 0, maybe: 0, absent: 0, excused: 0, not_marked: 0 };
}

export async function buildPreRehearsalDashboard(
  tx: DbExecutor,
  ctx: Context,
  input: Input,
): Promise<PreRehearsalDashboard | null> {
  const now = ctx.clock.now();
  const target = await resolveEvent(tx, ctx.orgId, now, input);
  if (!target) return null;
  const people = Map.groupBy(
    await expectedPeople(tx, ctx, target.id),
    (person) => person.sectionId,
  );
  const sections = (await orderedSections(tx, ctx, target.ensembleId)).filter(
    (s) => people.has(s.sectionId),
  );
  const totals = zeroCounts();
  const lists: PreRehearsalDashboard['lists'] = {
    absent: [],
    partial: [],
    virtual: [],
    maybe: [],
    excused: [],
    notMarked: [],
  };
  const rows = sections.map(({ sectionId }) => {
    const counts = zeroCounts();
    for (const person of people.get(sectionId) ?? []) {
      const { answer, orgPersonId, excused } = person;
      const status = preRehearsalStatus(answer, excused);
      counts[status]++;
      totals[status]++;
      const ref = { orgPersonId, sectionId, displayName: displayName(person) };
      if (status === 'confirmed') {
        if (answer === 'partial' || answer === 'virtual')
          lists[answer].push(ref);
      } else lists[status === 'not_marked' ? 'notMarked' : status].push(ref);
    }
    return { sectionId, counts };
  });
  return PreRehearsalDashboard.parse({
    asOf: now.toString(),
    event: {
      ...target,
      startsAt: target.startsAt.toString(),
      endsAt: target.endsAt.toString(),
    },
    sections,
    rows,
    totals,
    lists,
  });
}
