import type { Temporal, TimeContext } from '@tactus/clock';
import {
  getOrg,
  effectiveInvitationMode,
  effectiveRosterStatuses,
  productionAnchors,
  productionFirstEvents,
  schema,
  timeTravelFilter,
  type DbExecutor,
} from '@tactus/db';
import { AppOrigin, displayName, type TemplateKind } from '@tactus/domain';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  renderTemplate,
  type CompiledTemplate,
  type RenderedMessage,
} from './engine.ts';

interface LoadArgs {
  kind: TemplateKind;
  orgPersonIds: string[];
  subject?: { type: 'event' | 'production'; id: string };
  contextProduction?: string | null;
  contextEventTypeIds?: string[] | null;
  loadUnanswered?: boolean;
}

const { event, eventType, production, season, rsvp, attendance, orgPerson } =
  schema;

function summary(row: {
  title: string;
  startsAt: Temporal.Instant;
  timeZone: string;
}) {
  return {
    title: row.title,
    starts_at: row.startsAt.toString(),
    time_zone: row.timeZone,
  };
}

async function eventData(
  tx: DbExecutor,
  orgId: string,
  id: string,
  base: string,
) {
  const [row] = await tx
    .select({
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      callAt: event.callAt,
      timeZone: event.timeZone,
      location: event.location,
      status: event.status,
      productionName: production.name,
    })
    .from(event)
    .leftJoin(
      production,
      and(eq(production.orgId, orgId), eq(production.id, event.productionId)),
    )
    .where(and(eq(event.orgId, orgId), eq(event.id, id)));
  if (!row) return;
  return {
    ...summary(row),
    ends_at: row.endsAt.toString(),
    call_at: row.callAt?.toString() ?? '',
    location: row.location ?? '',
    status: row.status,
    url: base + '/events/' + row.id,
    production: { name: row.productionName ?? '' },
  };
}

async function productionData(
  tx: DbExecutor,
  orgId: string,
  id: string,
  base: string,
  orgPersonIds: string[],
  timeTravel: TimeContext['timeTravel'],
) {
  const tenant = sql`${orgId}::uuid`;
  const [row] = await tx
    .select({
      id: production.id,
      name: production.name,
      seasonName: season.name,
      first: sql<
        string | null
      >`(select event_id from ${productionFirstEvents(tenant)} f where f.production_id=${production.id})`,
      anchor: sql<
        string | null
      >`(select event_id from ${productionAnchors(tenant)} a where a.production_id=${production.id})`,
    })
    .from(production)
    .innerJoin(
      season,
      and(eq(season.orgId, orgId), eq(season.id, production.seasonId)),
    )
    .where(and(eq(production.orgId, orgId), eq(production.id, id)));
  if (!row) return;
  const events = await tx
    .select({
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      timeZone: event.timeZone,
    })
    .from(event)
    .where(
      and(
        eq(event.orgId, orgId),
        eq(event.productionId, id),
        ne(event.status, 'cancelled'),
      ),
    )
    .orderBy(event.startsAt, event.id);
  const first = events.find((e) => e.id === row.first);
  const anchor = events.find((e) => e.id === row.anchor);
  // Leave marks shorten only the recipient's list. The first event and
  // performance describe the production, even when that person is away.
  const marks = await tx
    .select({ personId: attendance.orgPersonId, eventId: attendance.eventId })
    .from(attendance)
    .where(
      and(
        eq(attendance.orgId, orgId),
        eq(attendance.source, 'leave'),
        inArray(attendance.orgPersonId, orgPersonIds),
        inArray(
          attendance.eventId,
          events.map((e) => e.id),
        ),
        timeTravelFilter(attendance, timeTravel),
      ),
    );
  const leave = new Map<string, Set<string>>();
  for (const { personId, eventId } of marks) {
    const ids = leave.get(personId) ?? new Set<string>();
    ids.add(eventId);
    leave.set(personId, ids);
  }
  const item = (e: (typeof events)[number]) => ({
    ...summary(e),
    url: base + '/events/' + e.id,
  });
  const common = {
    name: row.name,
    season: { name: row.seasonName },
    url: base + '/productions/' + row.id,
    ...(first && { first_event: summary(first) }),
    ...(anchor && { performance: summary(anchor) }),
    events: events.map(item),
  };
  return (personId: string) => {
    const omitted = leave.get(personId);
    if (!omitted) return common;
    return {
      ...common,
      events: events.filter((e) => !omitted.has(e.id)).map(item),
    };
  };
}

async function unansweredEvents(
  tx: DbExecutor,
  orgId: string,
  now: Temporal.Instant,
  timeTravel: TimeContext['timeTravel'],
  base: string,
  { contextProduction, contextEventTypeIds, orgPersonIds }: LoadArgs,
) {
  const lists = new Map<
    string,
    (ReturnType<typeof summary> & { url: string })[]
  >();
  if (!contextProduction) return lists;
  const statuses = effectiveRosterStatuses({
    orgId: sql`${orgId}::uuid`,
    productionId: contextProduction,
  });
  const personId = sql<string>`roster.org_person_id`;
  const rows = await tx
    .select({
      personId,
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      timeZone: event.timeZone,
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
    .innerJoin(
      sql`${statuses} roster`,
      sql`roster.event_id = ${event.id} and roster.category = 'on_roster'`,
    )
    .leftJoin(
      rsvp,
      and(
        eq(rsvp.orgId, orgId),
        eq(rsvp.eventId, event.id),
        eq(rsvp.orgPersonId, personId),
        timeTravelFilter(rsvp, timeTravel),
      ),
    )
    .leftJoin(
      attendance,
      and(
        eq(attendance.orgId, orgId),
        eq(attendance.eventId, event.id),
        eq(attendance.orgPersonId, personId),
        timeTravelFilter(attendance, timeTravel),
      ),
    )
    .where(
      and(
        eq(event.orgId, orgId),
        eq(event.productionId, contextProduction),
        ne(event.status, 'cancelled'),
        ne(
          effectiveInvitationMode(event, production, eventType),
          'calendar_only',
        ),
        gt(event.startsAt, now),
        contextEventTypeIds
          ? inArray(event.eventTypeId, contextEventTypeIds)
          : undefined,
        inArray(personId, orgPersonIds),
        isNull(rsvp.id),
        isNull(attendance.id),
      ),
    )
    .orderBy(event.startsAt, event.id);
  for (const row of rows) {
    const list = lists.get(row.personId) ?? [];
    list.push({ ...summary(row), url: base + '/events/' + row.id });
    lists.set(row.personId, list);
  }
  return lists;
}

/** Share subject data within this batch only. Caller supplies the tenant-bound read transaction. */
export async function loadMergeData(
  tx: DbExecutor,
  ctx: TimeContext & { orgId: string; appOrigin?: string },
  args: LoadArgs,
): Promise<Map<string, unknown>> {
  const result = new Map<string, unknown>();
  const orgId = ctx.orgId.toLowerCase();
  const { kind, orgPersonIds, subject, contextProduction } = args;
  if (!orgPersonIds.length) return result;
  const org = await getOrg(tx);
  if (org.id !== orgId) return result;
  const origin = AppOrigin.safeParse(
    ctx.appOrigin ?? process.env.TACTUS_APP_ORIGIN,
  );
  if (!origin.success) throw new Error('Invalid app origin');
  const base = origin.data + '/o/' + encodeURIComponent(org.slug);
  const now = ctx.clock.now();
  const common: Record<string, unknown> = {
    org: { name: org.name },
    app: { url: base },
    now: now.toString(),
  };
  let eventId: string | undefined;
  let productionFor: Awaited<ReturnType<typeof productionData>>;
  if (kind === 'event_relative') {
    if (subject?.type !== 'event') return result;
    eventId = subject.id;
    const data = await eventData(tx, orgId, eventId, base);
    if (!data) return result;
    common.event = data;
  } else if (kind === 'production_start_relative' || contextProduction) {
    const id =
      kind === 'recurring'
        ? contextProduction
        : subject?.type === 'production'
          ? subject.id
          : undefined;
    if (!id) return result;
    productionFor = await productionData(
      tx,
      orgId,
      id,
      base,
      orgPersonIds,
      ctx.timeTravel,
    );
    if (!productionFor) return result;
  }
  const people = await tx
    .select({
      id: orgPerson.id,
      givenName: orgPerson.givenName,
      familyName: orgPerson.familyName,
      preferredName: orgPerson.preferredName,
    })
    .from(orgPerson)
    .where(
      and(eq(orgPerson.orgId, orgId), inArray(orgPerson.id, orgPersonIds)),
    );
  const answers = new Map<string, string>();
  if (eventId) {
    const rows = await tx
      .select({ id: rsvp.orgPersonId, value: rsvp.value })
      .from(rsvp)
      .where(
        and(
          eq(rsvp.orgId, orgId),
          eq(rsvp.eventId, eventId),
          inArray(rsvp.orgPersonId, orgPersonIds),
          timeTravelFilter(rsvp, ctx.timeTravel),
        ),
      );
    for (const row of rows) answers.set(row.id, row.value);
  }
  const unanswered =
    kind === 'recurring' && args.loadUnanswered !== false
      ? await unansweredEvents(tx, orgId, now, ctx.timeTravel, base, args)
      : null;
  for (const person of people)
    result.set(person.id, {
      ...common,
      ...(productionFor && {
        [kind === 'recurring' ? 'context_production' : 'production']:
          productionFor(person.id),
      }),
      recipient: {
        first_name: person.preferredName?.trim() || person.givenName.trim(),
        display_name: displayName(person),
        ...(unanswered && {
          unanswered_events: unanswered.get(person.id) ?? [],
        }),
        ...(eventId && { rsvp: answers.get(person.id) ?? '' }),
      },
    });
  return result;
}

export function renderForRecipient(
  compiled: CompiledTemplate,
  data: unknown,
  org: { locale: string; timeZone: string },
): Promise<RenderedMessage> {
  return renderTemplate(compiled, data, org);
}
