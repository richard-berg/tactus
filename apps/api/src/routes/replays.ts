import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { timeContext } from '@tactus/clock';
import {
  CommandNotFound,
  CommandRejected,
  ReplayTarget,
  replayScheduledRunCommand,
  runCommand,
  withReadTransaction,
} from '@tactus/commands';
import { encodeInstant } from '@tactus/db';
import { MailSendError } from '@tactus/mail';
import {
  inertTokenMinter,
  planReminderRun,
  planReportRun,
  recurringOccurrence,
  relativeOccurrence,
  type ReportKindRegistry,
} from '@tactus/notify';
import { commandContext, type AppDeps, type AppEnv } from '../context.ts';
import {
  AS_OF_LIMIT,
  createOrgRoute,
  OrgParams,
  ORG_PATH_PREFIX,
} from '../openapi.ts';
import { requireOrg } from '../org.ts';
import { issueCodeMessage, problem, problemResponses } from '../problems.ts';
import { parseAsOf } from '../time-travel.ts';
import { requireRule } from './reminder-rules.ts';

const targetSchema = z
  .discriminatedUnion('kind', ReplayTarget.options)
  .openapi('ReplayTarget');
const ReplayRequest = z
  .strictObject({
    target: targetSchema,
    asOf: z
      .string()
      .max(AS_OF_LIMIT)
      .describe('RFC 3339 with offset, from 1970 through now.'),
  })
  .openapi('ReplayRequest');
const count = z.int().nonnegative();
const ReplayResult = z
  .object({
    target: targetSchema,
    asOf: z.string(),
    outcome: z.enum(['captured', 'nothing_to_send']),
    capturedMailIds: z.array(z.uuid()),
    recipientCount: count,
    noAddress: count,
    suppressed: z.object({ leave: count, cap: count }),
  })
  .openapi('ReplayResult');

const replayScheduledRun = createOrgRoute({
  method: 'post',
  path: `${ORG_PATH_PREFIX}replays`,
  operationId: 'replayScheduledRun',
  tags: ['evaluation'],
  summary: 'Replay one scheduled run into the captured outbox',
  description:
    'Uses the current definition, including inactive targets. The body instant overrides cadence and offset. Relative reminders require a matching subject. Rejected under Tactus-As-Of.',
  request: {
    params: OrgParams,
    body: {
      required: true,
      content: { 'application/json': { schema: ReplayRequest } },
    },
  },
  responses: {
    200: {
      description: 'Replay result in plan order.',
      content: { 'application/json': { schema: ReplayResult } },
    },
    ...problemResponses,
  },
});

export function registerReplays(
  app: OpenAPIHono<AppEnv>,
  deps: AppDeps,
  registry: ReportKindRegistry,
) {
  app.openapi(replayScheduledRun, async (c) => {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('admin:write');
    const { target, asOf } = c.req.valid('json');
    const parsed = parseAsOf(asOf, ctx.wallClock);
    if (!parsed.ok)
      return problem(c, 'validation-failed', {
        errors: [
          {
            pointer: '/body/asOf',
            code: parsed.code,
            message: issueCodeMessage(parsed.code),
          },
        ],
      });
    const { instant } = parsed;
    const { id: orgId, timeZone } = ctx.org;
    const live = commandContext(ctx, orgId);
    const planCtx = {
      ...live,
      orgId,
      ...timeContext(ctx.wallClock, { instant }),
    };
    const mailDomain = deps.notifyMailDomain;
    if (!mailDomain) throw new MailSendError('config');
    const planner = {
      tokens: inertTokenMinter,
      config: { mailDomain, appOrigin: deps.appOrigin },
    };
    const { planned, suppressed, noAddress } = await withReadTransaction(
      c.var.pool,
      planCtx,
      async (tx) => {
        if (target.kind === 'report_schedule') {
          const schedule = await tx.query.reportSchedule.findFirst({
            where: (s, { and, eq }) =>
              and(eq(s.orgId, orgId), eq(s.id, target.id)),
          });
          if (!schedule) throw new CommandNotFound();
          const planned = await planReportRun(planCtx, tx, schedule, instant, {
            ...planner,
            registry,
          });
          return {
            planned,
            suppressed: { leave: 0, cap: 0 },
            noAddress: planned.filter((item) => !item.mail).length,
          };
        }
        const rule = await requireRule(tx, orgId, target.id);
        const { subject } = target;
        // Resolve visibility before reporting whether the subject fits this rule.
        if (subject) {
          const row =
            subject.type === 'event'
              ? await tx.query.event.findFirst({
                  columns: { id: true },
                  where: (e, { and, eq }) =>
                    and(eq(e.orgId, orgId), eq(e.id, subject.id)),
                })
              : await tx.query.production.findFirst({
                  columns: { id: true },
                  where: (p, { and, eq }) =>
                    and(eq(p.orgId, orgId), eq(p.id, subject.id)),
                });
          if (!row) throw new CommandNotFound();
        }
        const { kind } = rule.trigger;
        if (kind === 'recurring' && subject)
          throw new CommandRejected('replay_subject_not_allowed', {
            status: 422,
          });
        if (kind !== 'recurring' && !subject)
          throw new CommandRejected('replay_subject_required', { status: 422 });
        if (
          subject &&
          subject.type !== (kind === 'event_relative' ? 'event' : 'production')
        )
          throw new CommandRejected('replay_subject_type_mismatch', {
            status: 422,
          });
        const occurrence = subject
          ? relativeOccurrence(instant, {
              type: subject.type,
              id: subject.id.toLowerCase(),
            })
          : recurringOccurrence(instant, timeZone);
        return planReminderRun(planCtx, tx, rule, occurrence, planner);
      },
    );
    const capturedMailIds = await runCommand(
      c.var.pool,
      { ...live, source: 'admin' },
      replayScheduledRunCommand,
      { target, asOf: instant, planned },
      { replayMailer: deps.orgMailer },
    );
    const recipientCount = capturedMailIds.length;
    const canonical = encodeInstant(instant);
    ctx.log.info(
      {
        targetKind: target.kind,
        targetId: target.id,
        asOf: canonical,
        capturedCount: recipientCount,
      },
      'scheduled run replayed',
    );
    return c.json(
      {
        target,
        asOf: canonical,
        outcome: recipientCount
          ? ('captured' as const)
          : ('nothing_to_send' as const),
        capturedMailIds,
        recipientCount,
        noAddress,
        suppressed: { leave: suppressed.leave, cap: suppressed.cap },
      },
      200,
    );
  });
}
