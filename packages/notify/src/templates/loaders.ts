import type { Temporal, TimeContext } from '@tactus/clock';
import {
  getOrg,
  productionAnchors,
  productionFirstEvents,
  schema,
  timeTravelFilter,
  type DbExecutor,
} from '@tactus/db';
import { AppOrigin, displayName, type TemplateKind } from '@tactus/domain';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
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
}

const { event, production, season, rsvp, orgPerson } = schema;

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
  return {
    name: row.name,
    season: { name: row.seasonName },
    url: base + '/productions/' + row.id,
    ...(first && { first_event: summary(first) }),
    ...(anchor && { performance: summary(anchor) }),
    events: events.map((e) => ({
      ...summary(e),
      url: base + '/events/' + e.id,
    })),
  };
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
  const common: Record<string, unknown> = {
    org: { name: org.name },
    app: { url: base },
    now: ctx.clock.now().toString(),
  };
  let eventId: string | undefined;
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
    const data = await productionData(tx, orgId, id, base);
    if (!data) return result;
    common[kind === 'recurring' ? 'context_production' : 'production'] = data;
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
  for (const person of people)
    result.set(person.id, {
      ...common,
      recipient: {
        first_name: person.preferredName?.trim() || person.givenName.trim(),
        display_name: displayName(person),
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
