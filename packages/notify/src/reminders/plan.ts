import {
  evaluateAudience,
  loadAudienceCatalog,
  resolveProdRef,
} from '@tactus/audience';
import { Temporal, type TimeContext } from '@tactus/clock';
import {
  getOrg,
  onApprovedLeave,
  productionFirstEvents,
  schema,
  type DbExecutor,
} from '@tactus/db';
import { dateRangeToInstants, type NotificationSubject } from '@tactus/domain';
import { AppError } from '@tactus/observability';
import {
  and,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import {
  buildOutboundMail,
  senderIdentity,
  type NotifyConfig,
  type PlannedEmail,
  type TokenMinter,
} from '../notifications/plan.ts';
import { cadenceOccurrences, type TickWindow } from '../scheduling/cadence.ts';
import { hasEmptyList } from '../templates/catalogs/define.ts';
import { CATALOGS } from '../templates/catalogs/index.ts';
import { compileTemplate } from '../templates/engine.ts';
import { loadMergeData, renderForRecipient } from '../templates/loaders.ts';

export type ReminderRuleRow = typeof schema.reminderRule.$inferSelect;
type Context = TimeContext & { orgId: string };
export interface Occurrence {
  firesAt: Temporal.Instant;
  key: string;
  subject: { type: NotificationSubject; id: string } | null;
  // Cron pins the event used for audience, leave and rendering through to commit.
  // A replay selects the effective event when planning at its chosen instant.
  subjectEvent?: {
    id: string;
    productionId: string | null;
    startsAt: string;
    endsAt: string;
  };
}
export interface ReminderPlan {
  planned: PlannedEmail[];
  suppressed: { leave: number; cap: number; empty: number };
  noAddress: number;
}

const {
  event: e,
  production: p,
  ensemble,
  orgPerson,
  notification: n,
  messageTemplate: t,
} = schema;

// Cron discovers subjects by fire window. A replay selects one subject
// directly, but both paths still apply all non-time trigger conditions.
async function eligibleSubjects(
  tx: DbExecutor,
  rule: ReminderRuleRow,
  scope: TickWindow | { subjectId: string },
) {
  const { orgId, trigger } = rule;
  if (trigger.kind === 'recurring') return [];
  const offset = { minutes: trigger.offsetMinutes };
  const tenant = sql`${orgId}::uuid`;
  const eventRule = trigger.kind === 'event_relative';
  const rows = await tx
    .select({
      eventId: e.id,
      productionId: e.productionId,
      from: e.startsAt,
      to: e.endsAt,
    })
    .from(e)
    .leftJoin(p, and(eq(p.orgId, orgId), eq(p.id, e.productionId)))
    .leftJoin(
      ensemble,
      and(eq(ensemble.orgId, orgId), eq(ensemble.id, p.ensembleId)),
    )
    .where(
      and(
        eq(e.orgId, orgId),
        ne(e.status, 'cancelled'),
        or(isNull(e.productionId), ne(p.state, 'cancelled')),
        'subjectId' in scope
          ? eq(eventRule ? e.id : p.id, scope.subjectId)
          : and(
              gt(e.startsAt, scope.after.subtract(offset)),
              lte(e.startsAt, scope.upTo.subtract(offset)),
            ),
        eventRule
          ? trigger.eventTypeIds
            ? inArray(e.eventTypeId, trigger.eventTypeIds)
            : undefined
          : and(
              trigger.ensembleId
                ? eq(p.ensembleId, trigger.ensembleId)
                : eq(ensemble.isDefault, true),
              sql`${e.id} in (select event_id from ${productionFirstEvents(tenant)} first_events)`,
            ),
      ),
    )
    .orderBy(e.startsAt, e.id);
  const type: NotificationSubject = eventRule ? 'event' : 'production';
  return rows.map(({ eventId, productionId, from, to }) => {
    const id = eventRule ? eventId : productionId;
    if (!id) throw new AppError('Missing reminder subject');
    return {
      occurrence: {
        ...relativeOccurrence(from.add(offset), { type, id }),
        subjectEvent: {
          id: eventId,
          productionId,
          startsAt: from.toString(),
          endsAt: to.toString(),
        },
      },
      range: { from, to },
    };
  });
}

export function relativeOccurrence(
  firesAt: Temporal.Instant,
  subject: NonNullable<Occurrence['subject']>,
): Occurrence {
  return { firesAt, key: subject.type + ':' + subject.id, subject };
}

export function recurringOccurrence(
  firesAt: Temporal.Instant,
  timeZone: string,
): Occurrence {
  const date = firesAt.toZonedDateTimeISO(timeZone).toPlainDate();
  return { firesAt, key: 'recurring:' + date.toString(), subject: null };
}

// Raw occurrences include already committed runs. Replay callers decide whether to skip them.
export async function findOccurrences(
  tx: DbExecutor,
  ctx: { orgId: string },
  rule: ReminderRuleRow,
  window: TickWindow,
): Promise<Occurrence[]> {
  if (ctx.orgId !== rule.orgId) throw new AppError('Reminder tenant mismatch');
  if (Temporal.Instant.compare(window.after, window.upTo) >= 0) return [];
  const { trigger } = rule;
  if (trigger.kind !== 'recurring') {
    const rows = await eligibleSubjects(tx, rule, window);
    return rows.map(({ occurrence }) => occurrence);
  }
  const { timeZone } = await getOrg(tx);
  return cadenceOccurrences(trigger.cadence, timeZone, window).map((firesAt) =>
    recurringOccurrence(firesAt, timeZone),
  );
}

export async function cappedReminderRecipients(
  tx: DbExecutor,
  rule: ReminderRuleRow,
  ids: string[],
  at: Temporal.Instant,
  phase: 'plan' | 'commit' = 'plan',
) {
  if (!ids.length) return new Set<string>();
  const rows = await tx
    .select({ id: n.recipientOrgPersonId })
    .from(n)
    .where(
      and(
        eq(n.orgId, rule.orgId),
        eq(n.origin, 'reminder'),
        eq(n.originId, rule.id),
        inArray(n.recipientOrgPersonId, ids),
        gt(n.createdAt, at.subtract({ hours: 24 * rule.capDays })),
        // A command freezes its wall clock before taking the rule lock.
        // A competing winner can already be committed with a later timestamp.
        phase === 'plan' ? lte(n.createdAt, at) : undefined,
      ),
    )
    .groupBy(n.recipientOrgPersonId)
    .having(gte(count(), rule.capCount));
  return new Set(rows.map((r) => r.id));
}

export async function planReminderRun(
  ctx: Context,
  tx: DbExecutor,
  rule: ReminderRuleRow,
  occurrence: Occurrence,
  deps: { tokens: TokenMinter; config: NotifyConfig },
): Promise<ReminderPlan> {
  const { orgId } = ctx;
  const { firesAt, subject } = occurrence;
  const now = ctx.clock.now();
  const org = await getOrg(tx);
  if (org.id !== orgId || rule.orgId !== orgId || !now.equals(firesAt))
    throw new AppError('Reminder context mismatch');
  const result: ReminderPlan = {
    planned: [],
    suppressed: { leave: 0, cap: 0, empty: 0 },
    noAddress: 0,
  };
  const { timeZone } = org;
  const day = firesAt.toZonedDateTimeISO(timeZone).toPlainDate();
  const fireDay = dateRangeToInstants({ startsOn: day, endsOn: day }, timeZone);
  const { trigger } = rule;
  if (
    (trigger.kind === 'recurring' && subject) ||
    (trigger.kind === 'event_relative' && subject?.type !== 'event') ||
    (trigger.kind === 'production_start_relative' &&
      subject?.type !== 'production')
  )
    throw new AppError('Invalid reminder subject');
  const [eligibleSubject] = subject
    ? await eligibleSubjects(tx, rule, { subjectId: subject.id })
    : [];
  // Only a discovered occurrence must still match its scheduled fire time
  // and the exact event that determined it, including a production's first.
  if (
    occurrence.subjectEvent &&
    (!eligibleSubject?.occurrence.firesAt.equals(firesAt) ||
      !isDeepStrictEqual(
        eligibleSubject.occurrence.subjectEvent,
        occurrence.subjectEvent,
      ))
  )
    throw new AppError('Invalid reminder subject');
  const range = eligibleSubject?.range;
  if (subject && !range) return result;
  const productionId = eligibleSubject?.occurrence.subjectEvent.productionId;
  const ids = await evaluateAudience(tx, rule.audience, {
    orgId,
    now,
    ...(productionId && { subject: { productionId } }),
  });
  if (!ids.length) return result;
  const personId = sql`${orgPerson.id}`;
  const fireLeave = onApprovedLeave(personId, fireDay, timeZone, now);
  const people = await tx
    .select({
      id: orgPerson.id,
      email: orgPerson.email,
      onLeave: range
        ? sql<boolean>`${fireLeave} or ${onApprovedLeave(personId, range, timeZone, now)}`
        : fireLeave,
    })
    .from(orgPerson)
    .where(and(eq(orgPerson.orgId, orgId), inArray(orgPerson.id, ids)))
    .orderBy(orgPerson.id);
  const available = people.filter((person) => !person.onLeave);
  result.suppressed.leave = people.length - available.length;
  const capped = await cappedReminderRecipients(
    tx,
    rule,
    available.map((person) => person.id),
    firesAt,
  );
  result.suppressed.cap = capped.size;
  const eligible = available.filter((person) => !capped.has(person.id));
  if (!eligible.length) return result;
  const [template] = await tx
    .select()
    .from(t)
    .where(and(eq(t.orgId, orgId), eq(t.id, rule.templateId)));
  if (!template || template.kind !== trigger.kind)
    throw new AppError('Invalid reminder template');
  const compiled = compileTemplate(template, CATALOGS[template.kind]);
  if (
    'issues' in compiled ||
    compiled.catalog.version !== template.catalogVersion
  )
    throw new AppError('Invalid reminder template');
  const contextProduction =
    trigger.kind === 'recurring' && trigger.contextProduction
      ? resolveProdRef(trigger.contextProduction, {
          catalog: await loadAudienceCatalog(tx, { orgId }),
          now,
        })
      : null;
  const data = await loadMergeData(
    tx,
    {
      ...ctx,
      timeTravel: { instant: firesAt },
      appOrigin: deps.config.appOrigin,
    },
    {
      kind: template.kind,
      orgPersonIds: eligible.map((person) => person.id),
      ...(subject && { subject }),
      contextProduction,
      contextEventTypeIds:
        trigger.kind === 'recurring' ? trigger.contextEventTypeIds : null,
      loadUnanswered: !!compiled.requiredLists?.has(
        'recipient.unanswered_events',
      ),
    },
  );
  const sender = await senderIdentity(tx, ctx, deps.config, rule);
  for (const { id, email } of eligible) {
    const merge = data.get(id);
    if (!merge) throw new AppError('Missing reminder recipient');
    if (compiled.requiredLists && hasEmptyList(compiled.requiredLists, merge)) {
      result.suppressed.empty++;
      continue;
    }
    const rendered = await renderForRecipient(compiled, merge, org);
    if (!email) result.noAddress++;
    result.planned.push({
      orgPersonId: id,
      origin: 'reminder',
      originId: rule.id,
      category: rule.category,
      urgency: rule.urgency,
      subjectRef: subject,
      inbox: {
        title: rendered.subject,
        summary: rendered.text.match(/^.{0,500}/su)?.[0] ?? '',
      },
      mail: email
        ? buildOutboundMail({
            orgId,
            category: rule.category,
            sender,
            to: { address: email },
            rendered,
          })
        : null,
    });
  }
  return result;
}
