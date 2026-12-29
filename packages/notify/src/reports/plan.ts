import { evaluateAudience } from '@tactus/audience';
import { Temporal } from '@tactus/clock';
import { activeAt, getOrg, schema, type DbExecutor } from '@tactus/db';
import {
  AppOrigin,
  NotificationInbox,
  type ReportErrorKind,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  buildOutboundMail,
  senderIdentity,
  type NotifyConfig,
  type PlannedEmail,
  type TokenMinter,
} from '../notifications/plan.ts';
import { renderTemplate } from '../templates/engine.ts';
import type {
  PlanContext,
  ReportKindRegistry,
  ReportScheduleRow,
  ReportSubject,
} from './registry.ts';

export class ReportPlanError extends AppError<'Report planning failed'> {
  readonly code: ReportErrorKind;
  constructor(code: ReportErrorKind) {
    super('Report planning failed');
    this.code = code;
  }
}

/** Use the caller's transaction, with one access check at a time on that connection. */
export async function canReceiveReport(
  tx: DbExecutor,
  registry: ReportKindRegistry,
  schedule: ReportScheduleRow,
  subject: ReportSubject,
  orgPersonId: string,
  at: Temporal.Instant,
) {
  async function check() {
    const kind = registry.get(schedule.kind);
    if (!kind) return false;
    const parameters = kind.parameters.safeParse(schedule.parameters);
    if (!parameters.success) return false;
    const permissions = await registry.permissions(tx, {
      orgId: schedule.orgId,
      orgPersonId,
      at,
    });
    if (!permissions) return false;
    const allowed: unknown = await kind.canView(
      permissions,
      subject,
      parameters.data,
    );
    return allowed === true;
  }

  // Isolate this candidate within the planning snapshot or the locked delivery.
  // Releasing a successful check keeps its locks through the send.
  await tx.execute(sql`savepoint report_access`);
  try {
    if (await check()) {
      await tx.execute(sql`release savepoint report_access`);
      return true;
    }
  } catch {
    // A checker can catch a SQL error itself, leaving even RELEASE unable to run.
  }
  // Restore the transaction on every denial so another candidate can be
  // checked or the delivery's exclusion warning can be recorded.
  await tx.execute(sql`rollback to savepoint report_access`);
  await tx.execute(sql`release savepoint report_access`);
  return false;
}

export async function planReportRun(
  ctx: PlanContext,
  tx: DbExecutor,
  schedule: ReportScheduleRow,
  firesAt: Temporal.Instant,
  deps: {
    registry: ReportKindRegistry;
    tokens: TokenMinter;
    config: NotifyConfig;
    onExcluded?: (count: number) => void;
  },
): Promise<PlannedEmail[]> {
  const { orgId } = ctx;
  const now = ctx.clock.now();
  const org = await getOrg(tx);
  if (org.id !== orgId || schedule.orgId !== orgId || !now.equals(firesAt))
    throw new ReportPlanError('plan_error');
  const kind = deps.registry.get(schedule.kind);
  if (!kind) throw new ReportPlanError('unknown_kind');
  const params = kind.parameters.safeParse(schedule.parameters);
  if (!params.success) throw new ReportPlanError('invalid_parameters');
  const appUrl =
    AppOrigin.parse(deps.config.appOrigin) +
    '/o/' +
    encodeURIComponent(org.slug);
  const result = await kind.plan(
    { ...ctx, locale: org.locale, appUrl },
    tx,
    params.data,
    firesAt,
  );
  if (!result.send) return [];
  const ids = new Set<string>();
  const { orgPerson: p, positionHolder: h } = schema;
  for (const recipient of schedule.recipients) {
    if (recipient.kind === 'audience') {
      for (const id of await evaluateAudience(tx, recipient.expression, {
        orgId,
        now,
      }))
        ids.add(id);
    } else {
      const holders = await tx
        .select({ id: h.orgPersonId })
        .from(h)
        .where(
          and(
            eq(h.orgId, orgId),
            eq(h.positionId, recipient.positionId),
            activeAt(h.validDuring, now),
          ),
        );
      for (const { id } of holders) ids.add(id);
    }
  }
  if (!ids.size) return [];
  const people = await tx
    .select({ id: p.id, email: p.email })
    .from(p)
    .where(and(eq(p.orgId, orgId), inArray(p.id, [...ids])))
    .orderBy(p.id);
  const eligible = [];
  const at = ctx.wallClock.now();
  // Savepoints on one transaction must not overlap across candidates.
  for (const person of people) {
    if (
      await canReceiveReport(
        tx,
        deps.registry,
        schedule,
        result.subjectRef,
        person.id,
        at,
      )
    )
      eligible.push(person);
  }
  if (ids.size > eligible.length) deps.onExcluded?.(ids.size - eligible.length);
  if (!eligible.length) return [];
  if (!NotificationInbox.safeParse(result.inbox).success)
    throw new ReportPlanError('plan_error');
  const rendered = await renderTemplate(kind.compiled, result.data, org);
  const sender = await senderIdentity(tx, ctx, deps.config, schedule);
  return eligible.map(({ id, email }) => ({
    orgPersonId: id,
    origin: 'report',
    originId: schedule.id,
    category: 'admin_reports',
    urgency: kind.urgency,
    inbox: result.inbox,
    subjectRef: result.subjectRef,
    mail: email
      ? buildOutboundMail({
          orgId,
          category: 'admin_reports',
          sender,
          to: { address: email },
          rendered,
        })
      : null,
  }));
}
