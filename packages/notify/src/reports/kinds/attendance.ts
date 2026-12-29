import type { DbExecutor } from '@tactus/db';
import type { PreRehearsalDashboard } from '@tactus/domain';
import { formatMessage } from '../../templates/engine.ts';
import type { ReportPermissions, ReportSubject } from '../registry.ts';
import { orderedSections } from '../sections.ts';

export async function canViewAttendanceReport(
  permissions: ReportPermissions,
  subject: ReportSubject,
) {
  return (
    subject?.type === 'event' &&
    permissions.can('attendance:read', { kind: 'event', eventId: subject.id })
  );
}

export async function attendanceSections(
  tx: DbExecutor,
  ctx: { orgId: string; locale?: string },
  ensembleId: string,
) {
  const ordered: PreRehearsalDashboard['sections'] = await orderedSections(
    tx,
    ctx.orgId,
    ensembleId,
  );
  ordered.push({
    sectionId: null,
    name: formatMessage('report.noSection', ctx.locale ?? 'en', {}),
    abbreviation: null,
    color: null,
  });
  return ordered;
}
