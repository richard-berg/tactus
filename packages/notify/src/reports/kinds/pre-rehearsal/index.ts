import { z } from 'zod';
import { formatMessage } from '../../../templates/engine.ts';
import type {
  ReportKind,
  ReportPermissions,
  ReportSubject,
} from '../../registry.ts';
import { buildPreRehearsalDashboard } from './build.ts';
import { catalog, template, templateData } from './template.ts';
export {
  buildPreRehearsalDashboard,
  InvalidPreRehearsalEvent,
} from './build.ts';

const parameters = z.strictObject({
  eventTypeIds: z.array(z.uuid()).nullable().default(null),
});

export async function canViewPreRehearsal(
  permissions: ReportPermissions,
  subject: ReportSubject,
) {
  return (
    subject?.type === 'event' &&
    permissions.can('attendance:read', { kind: 'event', eventId: subject.id })
  );
}

export const preRehearsalReportKind: ReportKind<z.infer<typeof parameters>> = {
  kind: 'pre_rehearsal',
  parameters,
  parameterReferences: ({ eventTypeIds }) => ({ eventTypeIds }),
  urgency: 'normal',
  catalog,
  template,
  canView: canViewPreRehearsal,
  async plan(ctx, tx, { eventTypeIds }, firesAt) {
    const dashboard = await buildPreRehearsalDashboard(tx, ctx, {
      schedule: { eventTypeIds, firesAt },
    });
    if (!dashboard) return { send: false };
    const { confirmed, not_marked } = dashboard.totals;
    return {
      send: true,
      subjectRef: { type: 'event', id: dashboard.event.id },
      inbox: {
        title: formatMessage('pre.title', ctx.locale, {}),
        summary: formatMessage('pre.summary', ctx.locale, {
          confirmed,
          notMarked: not_marked,
        }),
      },
      data: templateData(dashboard, ctx.appUrl),
    };
  },
};
