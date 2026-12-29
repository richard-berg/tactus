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
  requires: Capability | null;
  group: 'main' | 'admin';
  order: number;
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
