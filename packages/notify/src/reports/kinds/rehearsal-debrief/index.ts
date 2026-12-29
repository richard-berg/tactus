import { AttendancePolicyOverride } from '@tactus/domain';
import { z } from 'zod';
import { formatMessage } from '../../../templates/engine.ts';
import type { ReportKind } from '../../registry.ts';
import { canViewAttendanceReport } from '../attendance.ts';
import { buildDebriefView } from './build.ts';
import { catalog, template, templateData } from './template.ts';
export { buildRehearsalDebrief, InvalidDebriefEvent } from './build.ts';
export { canViewAttendanceReport } from '../attendance.ts';

const parameters = z.strictObject({
  eventTypeIds: z.array(z.uuid()).nullable().default(null),
  lookbackHours: z.int().min(1).max(168).default(24),
  atRiskThreshold: AttendancePolicyOverride.shape.atRiskThreshold,
  countProjected: AttendancePolicyOverride.shape.atRiskCountsProjected,
});

export const rehearsalDebriefReportKind: ReportKind<
  z.infer<typeof parameters>
> = {
  kind: 'rehearsal_debrief',
  parameters,
  parameterReferences: ({ eventTypeIds }) => ({ eventTypeIds }),
  urgency: 'normal',
  catalog,
  template,
  canView: canViewAttendanceReport,
  async plan(
    ctx,
    tx,
    { eventTypeIds, lookbackHours, atRiskThreshold, countProjected },
    firesAt,
  ) {
    const view = await buildDebriefView(tx, ctx, {
      schedule: { eventTypeIds, lookbackHours, firesAt },
      override: {
        ...(atRiskThreshold !== undefined && { atRiskThreshold }),
        ...(countProjected !== undefined && {
          atRiskCountsProjected: countProjected,
        }),
      },
    });
    if (!view) return { send: false };
    const { report, topStep } = view;
    return {
      send: true,
      subjectRef: { type: 'event', id: report.event.id },
      inbox: {
        title: formatMessage('debrief.title', ctx.locale, {}),
        summary: formatMessage('debrief.summary', ctx.locale, {
          title: report.event.title,
          absent: report.tonight.totals.absent ?? 0,
        }),
      },
      data: templateData(report, ctx.appUrl, topStep),
    };
  },
};
