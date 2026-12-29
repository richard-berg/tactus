import { m as imports } from '../features/import/messages.ts';
import { schedule } from '../schedule/messages.ts';
import { people } from '../people/messages.ts';
import type { Capability } from '@tactus/domain';
import type { MessageDescriptor } from 'react-intl';
import { messages } from './messages.ts';

export interface NavItem {
  id: string;
  to: string;
  label: MessageDescriptor;
  requires: Capability | null;
  group: 'main' | 'admin';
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
    order: 10,
    descendants: true,
  },
];

export function visibleNavItems(
  items: readonly NavItem[],
  can: (capability: Capability) => boolean,
): NavItem[] {
  return items
    .filter((item) => item.requires === null || can(item.requires))
    .sort((a, b) =>
      a.group === b.group ? a.order - b.order : a.group === 'main' ? -1 : 1,
    );
}
