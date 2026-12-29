import { Temporal } from '@tactus/clock';
import { z } from 'zod';
import { formatMessage } from '../../../templates/engine.ts';
import type { ReportKind, ReportPermissions } from '../../registry.ts';
import { pipelineHeader, pipelineWithMembers } from './build.ts';
import { catalog, template } from './template.ts';
export { buildPipelineView, UnknownPipelineEnsemble } from './build.ts';

const parameters = z.strictObject({
  sendOn: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('midpoint') }),
        z.strictObject({
          kind: z.literal('days_before_performance'),
          days: z.int().min(1).max(120),
        }),
      ]),
    )
    .min(1)
    .max(4)
    .default([
      { kind: 'midpoint' },
      { kind: 'days_before_performance', days: 14 },
    ]),
  nextInSameSeason: z.boolean().default(false),
  ensembleId: z.uuid().nullable().default(null),
});

export async function canViewPipeline(permissions: ReportPermissions) {
  return (
    (await permissions.can('rosters:read', { kind: 'org' })) &&
    permissions.can('auditions:read', { kind: 'org' })
  );
}

export const pipelineReportKind: ReportKind<z.infer<typeof parameters>> = {
  kind: 'pipeline',
  parameters,
  parameterReferences: ({ ensembleId }) => ({ ensembleId }),
  urgency: 'normal',
  catalog,
  template,
  async canView(permissions, subject) {
    return subject?.type === 'production' && canViewPipeline(permissions);
  },
  async plan(ctx, tx, { ensembleId, nextInSameSeason, sendOn }, firesAt) {
    const header = await pipelineHeader(tx, ctx.orgId, firesAt, ensembleId);
    const { timeZone, current, next } = header;
    if (
      !current?.firstEventStartsAt ||
      !current.performanceStartsAt ||
      !next ||
      (nextInSameSeason && current.seasonId !== next.seasonId)
    )
      return { send: false };
    const local = (at: string) =>
      Temporal.Instant.from(at).toZonedDateTimeISO(timeZone).toPlainDate();
    const first = local(current.firstEventStartsAt);
    const performance = local(current.performanceStartsAt);
    const today = firesAt.toZonedDateTimeISO(timeZone).toPlainDate();
    if (
      !sendOn.some((rule) =>
        today.equals(
          rule.kind === 'midpoint'
            ? first.add({ days: Math.floor(first.until(performance).days / 2) })
            : performance.subtract({ days: rule.days }),
        ),
      )
    )
      return { send: false };
    return {
      send: true,
      subjectRef: { type: 'production', id: next.id },
      inbox: {
        title: formatMessage('pipeline.title', ctx.locale, { next: next.name }),
        summary: formatMessage('pipeline.summary', ctx.locale, {
          current: current.name,
        }),
      },
      data: {
        ...(await pipelineWithMembers(tx, header)),
        app: { url: ctx.appUrl },
      },
    };
  },
};
