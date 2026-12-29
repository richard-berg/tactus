import { FixedClock, type TimeContext, type Temporal } from '@tactus/clock';
import {
  countsForAttendance,
  effectiveRosterStatuses,
  effectiveWeight,
  evaluateAttendancePolicy,
  eventSections,
  policyPhaseSql,
  productionSpans,
  rosterEntriesAt,
  schema,
  timeTravelFilter,
  type DbExecutor,
} from '@tactus/db';
import {
  displayName,
  isUnmarked,
  RehearsalDebrief,
  type PersonRef,
  type PolicyEvaluation,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { formatMessage } from '../../../templates/engine.ts';
import { attendanceSections } from '../attendance.ts';

const {
  event,
  eventType,
  production,
  orgPerson,
  attendance,
  attendanceValueDef: value,
} = schema;
type Context = TimeContext & { orgId: string; locale?: string };
type Input = {
  eventId?: string | undefined;
  authorize?: (eventId: string) => Promise<void>;
  override?: Parameters<typeof evaluateAttendancePolicy>[2]['override'];
  schedule?: {
    eventTypeIds: string[] | null;
    lookbackHours: number;
    firesAt: Temporal.Instant;
  };
};

export class InvalidDebriefEvent extends AppError<'Invalid debrief event'> {
  constructor() {
    super('Invalid debrief event');
  }
}

async function resolveEvent(
  tx: DbExecutor,
  orgId: string,
  now: Temporal.Instant,
  { eventId, schedule }: Input,
) {
  const spans = productionSpans(sql`${orgId}::uuid`);
  const phase = policyPhaseSql(
    sql`${event.startsAt}`,
    sql`${event.endsAt}`,
    now,
  );
  const [row] = await tx
    .select({
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      past: sql<boolean>`${phase} = 'past'`,
      timeZone: event.timeZone,
      weight: effectiveWeight(event, eventType),
      productionId: production.id,
      productionName: production.name,
      ensembleId: production.ensembleId,
      spanStart: sql`spans.starts_at`.mapWith(event.startsAt),
      spanEnd: sql`spans.ends_at`.mapWith(event.endsAt),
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
    .leftJoin(sql`${spans} spans`, sql`spans.production_id = ${production.id}`)
    .where(
      and(
        eq(event.orgId, orgId),
        eventId !== undefined
          ? eq(event.id, eventId)
          : and(
              isNotNull(event.productionId),
              countsForAttendance(event, eventType, production),
              lte(event.endsAt, schedule?.firesAt ?? now),
              schedule &&
                gt(
                  event.endsAt,
                  schedule.firesAt.subtract({ hours: schedule.lookbackHours }),
                ),
              schedule?.eventTypeIds
                ? inArray(event.eventTypeId, schedule.eventTypeIds)
                : undefined,
            ),
      ),
    )
    .orderBy(desc(event.endsAt), desc(event.id))
    .limit(1);
  return row;
}

// For a production event eventSections delegates to effectiveSections, so both
// parts use the same assignments. Only tonight applies event roster overrides.
async function readPeople(
  tx: DbExecutor,
  ctx: Context,
  now: Temporal.Instant,
  eventId: string,
  productionId: string,
  riskIds: string[],
) {
  const { orgId } = ctx;
  const options = { orgId: sql`${orgId}::uuid`, eventId };
  return tx
    .select({
      orgPersonId: orgPerson.id,
      givenName: orgPerson.givenName,
      familyName: orgPerson.familyName,
      preferredName: orgPerson.preferredName,
      sectionId: sql<string | null>`assigned.section_id`,
      expected: sql<boolean>`expected.org_person_id is not null`,
      roster: sql<string | null>`roster.category`,
      markId: value.id,
      valueName: value.name,
      category: value.category,
    })
    .from(orgPerson)
    .leftJoin(
      sql`${effectiveRosterStatuses(options)} expected`,
      sql`expected.org_person_id = ${orgPerson.id} and expected.category = 'on_roster'`,
    )
    .leftJoin(
      sql`${rosterEntriesAt(now, options.orgId)} roster`,
      sql`roster.org_person_id = ${orgPerson.id} and roster.production_id = ${productionId}::uuid`,
    )
    .leftJoin(
      sql`${eventSections(options)} assigned`,
      sql`assigned.org_person_id = ${orgPerson.id}`,
    )
    .leftJoin(
      attendance,
      and(
        eq(attendance.orgId, orgId),
        eq(attendance.orgPersonId, orgPerson.id),
        eq(attendance.eventId, eventId),
        timeTravelFilter(attendance, ctx.timeTravel),
      ),
    )
    .leftJoin(
      value,
      and(
        eq(value.orgId, orgId),
        eq(value.id, attendance.attendanceValueDefId),
      ),
    )
    .where(
      and(
        eq(orgPerson.orgId, orgId),
        or(
          sql`expected.org_person_id is not null or roster.category in ('candidate','on_roster')`,
          isNotNull(attendance.id),
          inArray(orgPerson.id, riskIds),
        ),
      ),
    )
    .orderBy(orgPerson.familyName, orgPerson.givenName, orgPerson.id);
}

type People = Awaited<ReturnType<typeof readPeople>>;
type Flagged = RehearsalDebrief['flagged'];

function summarize(
  people: People,
  sections: RehearsalDebrief['sections'],
  flagged: Flagged,
  policy: PolicyEvaluation,
  { id: eventId, past }: { id: string; past: boolean },
  locale: string,
) {
  const columns: RehearsalDebrief['tonight']['columns'] = (
    ['attended', 'absent', 'excused'] as const
  ).map((kind) => ({
    kind,
    key: kind,
    attendanceValueDefId: null,
    label: formatMessage(`debrief.${kind}`, locale, {}),
  }));
  for (const { attendanceValueDefId, name } of flagged)
    columns.push({
      key: attendanceValueDefId,
      kind: 'flagged',
      attendanceValueDefId,
      label: name,
    });
  const emptyCounts = () =>
    Object.fromEntries(columns.map(({ key }) => [key, 0]));
  const totals = emptyCounts();
  const rows: RehearsalDebrief['tonight']['rows'] = [];
  const productionRows: RehearsalDebrief['production']['rows'] = [];
  let onRosterTotal = 0;
  let hasUnmarked = false;
  let hasUnscoredAbsences = false;
  const candidates: PersonRef[] = [];
  const atRisk: RehearsalDebrief['production']['atRisk'] = [];
  const unexpectedMarks: RehearsalDebrief['unexpectedMarks'] = [];
  const absences: RehearsalDebrief['absences'] = [];
  const steps = (policy.ladder?.steps ?? []).map(({ name, guidance }, i) => ({
    position: i + 1,
    name,
    guidance,
  }));
  const step = (position: number | null) =>
    position ? steps[position - 1] : null;
  const reached = new Set<number>();
  const byPerson = new Map(policy.people.map((p) => [p.orgPersonId, p]));
  const groups = Map.groupBy(people, (p) => p.sectionId);
  const flags = new Map(flagged.map((f) => [f.attendanceValueDefId, f]));
  for (const { sectionId } of sections) {
    const counts = emptyCounts();
    const count = (key: string) => {
      counts[key] = (counts[key] ?? 0) + 1;
      totals[key] = (totals[key] ?? 0) + 1;
    };
    const productionRow = { sectionId, onRoster: 0, atRisk: 0 };
    let hasExpected = false;
    for (const person of groups.get(sectionId) ?? []) {
      const { orgPersonId, roster, expected, markId, valueName, category } =
        person;
      const ref = { orgPersonId, sectionId, displayName: displayName(person) };
      const scored = byPerson.get(orgPersonId);
      if (roster === 'candidate') candidates.push(ref);
      if (roster === 'on_roster') {
        onRosterTotal++;
        productionRow.onRoster++;
      }
      if (scored?.atRisk) {
        productionRow.atRisk++;
        atRisk.push({
          ...ref,
          pointsTotal: scored.pointsTotal,
          pointsSoFar: scored.pointsSoFar,
          flaggedCount: scored.flagged.reduce((n, f) => n + f.count, 0),
          step: step(scored.stepPosition) ?? null,
        });
      }
      const missing = isUnmarked({ expected, past, marked: markId !== null });
      const absent = category === 'absent' || missing;
      const absence = scored?.absences.find((a) => a.eventId === eventId);
      // Outside the rolling window or before the event, a visible absence
      // can lack a policy score. Keep its counts and omit its name even
      // when the attendance value also has a flagged list.
      const countsOnly = expected && absent && !absence;
      const flag = markId && flags.get(markId);
      if (flag && !countsOnly) flag.people.push(ref);
      if (!expected) {
        if (valueName !== null) unexpectedMarks.push({ ...ref, valueName });
        continue;
      }
      hasExpected = true;
      if (flag) count(flag.attendanceValueDefId);
      if (missing) hasUnmarked = true;
      if (countsOnly) hasUnscoredAbsences = true;
      if (absence) {
        const { kind, unmarked, points, pointsAfter, stepPosition } = absence;
        if (stepPosition) reached.add(stepPosition);
        absences.push({
          ...ref,
          kind,
          unmarked,
          points,
          pointsAfter,
          step: step(stepPosition) ?? null,
        });
      }
      if (category === 'present' || category === 'partial') count('attended');
      else if (category === 'excused') count('excused');
      else if (absent) count('absent');
    }
    if (hasExpected) rows.push({ sectionId, counts });
    if (productionRow.onRoster || productionRow.atRisk)
      productionRows.push(productionRow);
  }
  return {
    tonight: { columns, rows, totals },
    absenceNotice: hasUnscoredAbsences
      ? formatMessage('debrief.unscoredAbsences', locale, {})
      : null,
    absences,
    guidance: steps.filter((s) => reached.has(s.position)),
    hasUnmarked,
    flagged,
    unexpectedMarks,
    production: {
      rows: productionRows,
      onRosterTotal,
      candidates,
      atRisk,
      atRiskThreshold: policy.atRisk.threshold,
      atRiskCountsProjected: policy.atRisk.countsProjected,
    },
  };
}

export async function buildDebriefView(
  tx: DbExecutor,
  ctx: Context,
  input: Input,
) {
  const now = ctx.clock.now();
  const target = await resolveEvent(tx, ctx.orgId, now, input);
  if (!target) return null;
  await input.authorize?.(target.id);
  const policy = await evaluateAttendancePolicy(
    tx,
    { ...ctx, clock: new FixedClock(now) },
    {
      anchorEventId: target.id,
      ...(input.override && { override: input.override }),
    },
  );
  if (!policy) return null;
  const { productionId, ensembleId, spanStart, spanEnd } = target;
  if (policy === 'event_not_counted' || !productionId || !ensembleId)
    throw new InvalidDebriefEvent();
  const people = await readPeople(
    tx,
    ctx,
    now,
    target.id,
    productionId,
    policy.people.filter((p) => p.atRisk).map((p) => p.orgPersonId),
  );
  const used = new Set(people.map((p) => p.sectionId));
  const sections = (await attendanceSections(tx, ctx, ensembleId)).filter((s) =>
    used.has(s.sectionId),
  );
  const defs = await tx
    .select({ attendanceValueDefId: value.id, name: value.name })
    .from(value)
    .where(and(eq(value.orgId, ctx.orgId), eq(value.flagInDebrief, true)))
    .orderBy(value.sortOrder, value.id);
  const summary = summarize(
    people,
    sections,
    defs.map((d) => ({ ...d, people: [] })),
    policy,
    target,
    ctx.locale ?? 'en',
  );
  const report = RehearsalDebrief.parse({
    asOf: now.toString(),
    event: {
      ...target,
      startsAt: target.startsAt.toString(),
      endsAt: target.endsAt.toString(),
    },
    scope: policy.scope,
    sections,
    ...summary,
    production: {
      ...summary.production,
      spanStart: spanStart.toString(),
      spanEnd: spanEnd.toString(),
    },
  });
  return { report, topStep: policy.ladder?.steps.length ?? 0 };
}

export async function buildRehearsalDebrief(
  tx: DbExecutor,
  ctx: Context,
  input: Input,
): Promise<RehearsalDebrief | null> {
  return (await buildDebriefView(tx, ctx, input))?.report ?? null;
}
