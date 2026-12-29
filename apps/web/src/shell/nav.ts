import { m as imports } from '../features/import/messages.ts';
import {
  attendanceReportAccess,
  pipelineAccess,
  allows,
  type Requirement,
} from '../org/access.ts';
import { reports, policy } from '../reports/messages.ts';
import { schedule } from '../schedule/messages.ts';
import { allowlist, outbox } from '../evaluation/messages.ts';
import { people } from '../people/messages.ts';
import type { Capability } from '@tactus/domain';
import type { MessageDescriptor } from 'react-intl';
import { messages } from './messages.ts';

export interface NavItem {
  id: string;
  to: string;
  label: MessageDescriptor;
  requires: Requirement | null;
  group: 'main' | 'reports' | 'admin';
  order: number;
  descendants?: boolean;
}

export const navItems: readonly NavItem[] = [
  {
    id: 'overview',
    to: '/o/$orgSlug',
    label: messages.overview,
    requires: null,
    group: 'main',
    order: 0,
  },
  {
    id: 'people',
    to: '/o/$orgSlug/people',
    label: people.title,
    requires: 'people:read',
    group: 'main',
    order: 10,
  },
  {
    id: 'schedule',
    to: '/o/$orgSlug/schedule',
    label: schedule.title,
    requires: 'schedule:read',
    group: 'main',
    order: 20,
  },
  {
    id: 'import',
    to: '/o/$orgSlug/admin/import',
    label: imports.title,
    requires: 'admin:write',
    group: 'admin',
    order: 40,
    descendants: true,
  },
  {
    id: 'outbox',
    to: '/o/$orgSlug/admin/evaluation/outbox',
    label: outbox.title,
    requires: 'admin:read',
    group: 'admin',
    order: 10,
  },
  {
    id: 'captured-message',
    to: '/o/$orgSlug/admin/evaluation/outbox/$capturedMailId',
    label: outbox.message,
    requires: 'admin:read',
    group: 'admin',
    order: 11,
  },
  {
    id: 'mail-allowlist',
    to: '/o/$orgSlug/admin/evaluation/allowlist',
    label: allowlist.title,
    requires: 'admin:read',
    group: 'admin',
    order: 20,
  },
  {
    id: 'debrief',
    to: '/o/$orgSlug/reports/debrief',
    label: reports.debrief,
    requires: attendanceReportAccess,
    group: 'reports',
    order: 10,
  },
  {
    id: 'pre-rehearsal',
    to: '/o/$orgSlug/reports/pre-rehearsal',
    label: reports.pre,
    requires: attendanceReportAccess,
    group: 'reports',
    order: 20,
  },
  {
    id: 'pipeline',
    to: '/o/$orgSlug/reports/pipeline',
    label: reports.pipeline,
    requires: pipelineAccess,
    group: 'reports',
    order: 30,
  },
  {
    id: 'attendance-policy',
    to: '/o/$orgSlug/settings/attendance-policy',
    label: policy.title,
    requires: 'admin:write',
    group: 'admin',
    order: 30,
  },
];

const groups = { main: 0, reports: 1, admin: 2 };
export function visibleNavItems(
  items: readonly NavItem[],
  can: (capability: Capability) => boolean,
  productionAttendance = false,
): NavItem[] {
  return items
    .filter(
      (item) =>
        item.requires === null ||
        allows(item.requires, can, productionAttendance),
    )
    .sort((a, b) => groups[a.group] - groups[b.group] || a.order - b.order);
}
