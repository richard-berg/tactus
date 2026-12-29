import type { Capability } from '@tactus/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, test } from 'vitest';
import { Administration } from './Navigation.tsx';
import { messages } from './messages.ts';
import { navItems, visibleNavItems, type NavItem } from './nav.ts';

const cases: Omit<NavItem, 'to' | 'label'>[] = [
  { id: 'a', group: 'admin', requires: 'admin:write', order: 0 },
  { id: 'b', group: 'main', requires: 'people:read', order: 2 },
  { id: 'c', group: 'main', requires: null, order: 1 },
  { id: 'd', group: 'main', requires: null, order: 1 },
  { id: 'e', group: 'admin', requires: 'admin:read', order: -1 },
];
const items = cases.map((item) => ({
  ...item,
  to: '/o/$orgSlug',
  label: messages.overview,
}));

test.each<{ grants: Capability[]; expected: string[] }>([
  { grants: [], expected: ['c', 'd'] },
  { grants: ['people:read'], expected: ['c', 'd', 'b'] },
  { grants: ['admin:read'], expected: ['c', 'd', 'e'] },
  {
    grants: ['admin:write', 'admin:read', 'people:read'],
    expected: ['c', 'd', 'b', 'e', 'a'],
  },
])(
  'navigation groups, stable order and admin heading with $grants',
  ({ grants, expected }) => {
    const visible = visibleNavItems(items, (c) => grants.includes(c));
    expect(visible.map((item) => item.id)).toEqual(expected);
    const admin = visible.filter((item) => item.group === 'admin');
    const html = renderToStaticMarkup(
      <IntlProvider locale="en">
        <Administration items={admin}>links</Administration>
      </IntlProvider>,
    );
    expect(html.includes('Administration')).toBe(
      grants.includes('admin:read') || grants.includes('admin:write'),
    );
  },
);

test('registry has unique kebab-case IDs and only org destinations', () => {
  expect(new Set(navItems.map((item) => item.id)).size).toBe(navItems.length);
  for (const item of navItems) {
    expect(item.id).toMatch(/^[a-z]+(-[a-z0-9]+)*$/);
    expect(item.to).toMatch(/^\/o\/\$orgSlug(?:\/|$)/);
  }
});

test('report navigation keeps event, combined pipeline and org administration grants separate', () => {
  const links = (grants: Capability[], production = false) =>
    visibleNavItems(navItems, (c) => grants.includes(c), production)
      .filter((item) => item.group !== 'main')
      .map((item) => item.id);
  expect(links(['rosters:read'])).toEqual([]);
  expect(links(['auditions:read'])).toEqual([]);
  expect(links([], true)).toEqual(['debrief', 'pre-rehearsal']);
  expect(links(['attendance:read'])).toEqual(['debrief', 'pre-rehearsal']);
  expect(links(['admin:write', 'rosters:read', 'auditions:read'])).toEqual([
    'pipeline',
    'attendance-policy',
    'import',
  ]);
});
