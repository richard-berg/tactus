import { Temporal } from '@tactus/clock';
import {
  CUSTOM_FIELD_TYPES,
  type AudienceExpression,
  type Expr,
} from '@tactus/domain';
import type { AudienceCatalog } from '../types.ts';

export const id = (n: number) =>
  `01920000-0000-7000-8000-${(0x4000 + n).toString(16).padStart(12, '0')}`;
export const instant = (s: string) => Temporal.Instant.from(s);
export const date = (s: string) => Temporal.PlainDate.from(s);
export const expression = (root: Expr): AudienceExpression => ({
  version: 1,
  root,
});
export const section: Expr = { kind: 'inSection', section: id(10) };
export const productionRef = { kind: 'current' } as const;
export const lastYear = { kind: 'last', n: 1, unit: 'year' } as const;

const seasons = [2025, 2026, 2027, 2028].map((year, i) => ({
  id: id(100 + i),
  startsOn: date(`${String(year)}-09-01`),
  endsOn: date(`${String(year + 1)}-08-31`),
}));
const production = (
  n: number,
  start: string,
  state: AudienceCatalog['productions'][number]['state'],
  ensembleId = id(1),
) => ({
  id: id(n),
  ensembleId,
  seasonId: id(101),
  state,
  span: {
    from: instant(start).subtract({ hours: 10 }),
    to: instant(start).add({ hours: 3 }),
  },
  anchor: {
    eventId: id(n + 1000),
    start: instant(start),
    end: instant(start).add({ hours: 2 }),
  },
});

export const catalog: AudienceCatalog = {
  orgId: id(0),
  timeZone: 'America/New_York',
  absenceRounding: 'floor',
  defaultEnsembleId: id(1),
  ensembles: [{ id: id(1) }, { id: id(2) }],
  sections: [
    { id: id(10), ensembleId: id(1), parentId: null },
    { id: id(11), ensembleId: id(1), parentId: id(10) },
    { id: id(12), ensembleId: id(1), parentId: id(11) },
  ],
  groups: [
    { id: id(20), kind: 'manual', expression: null },
    { id: id(21), kind: 'expression', expression: expression(section) },
    {
      id: id(22),
      kind: 'expression',
      expression: expression({ kind: 'inGroup', group: id(21) }),
    },
    {
      id: id(23),
      kind: 'expression',
      expression: expression({
        kind: 'and',
        of: [
          { kind: 'inGroup', group: id(22) },
          { kind: 'inGroup', group: id(22) },
        ],
      }),
    },
    {
      id: id(24),
      kind: 'expression',
      expression: expression({
        kind: 'and',
        of: [
          section,
          {
            kind: 'roster',
            production: productionRef,
            state: { category: 'on_roster' },
          },
          { kind: 'rsvp', target: { event: id(1200) }, values: ['yes'] },
        ],
      }),
    },
  ],
  positions: [{ id: id(30) }],
  rosterStateDefs: [
    { id: id(40), category: 'on_roster' },
    { id: id(41), category: 'on_roster' },
    { id: id(42), category: 'candidate' },
    { id: id(43), category: 'off_roster' },
  ],
  attendanceValueDefs: [
    { id: id(50), category: 'present' },
    { id: id(51), category: 'partial' },
    { id: id(52), category: 'partial' },
    { id: id(53), category: 'absent' },
    { id: id(54), category: 'excused' },
    { id: id(55), category: 'excused' },
  ],
  customFields: [
    ...CUSTOM_FIELD_TYPES.map((type, i) => ({
      id: id(60 + i),
      entity: 'org_person',
      key: type,
      type,
      dataClass: 'personal' as const,
      options:
        type === 'select' || type === 'multi_select'
          ? [
              { value: 'active', retired: false },
              { value: 'old', retired: true },
            ]
          : null,
      retired: false,
    })),
    {
      id: id(70),
      entity: 'org_person',
      key: 'secret',
      type: 'text',
      dataClass: 'sensitive',
      options: null,
      retired: false,
    },
    {
      id: id(71),
      entity: 'org_person',
      key: 'retired',
      type: 'text',
      dataClass: 'directory',
      options: null,
      retired: true,
    },
    {
      id: id(72),
      entity: 'production',
      key: 'other',
      type: 'text',
      dataClass: 'directory',
      options: null,
      retired: false,
    },
  ],
  seasons,
  productions: [
    production(200, '2026-10-01T22:00:00Z', 'completed'),
    production(201, '2026-11-01T22:00:00Z', 'confirmed'),
    production(202, '2026-11-02T22:00:00Z', 'polling'),
    production(203, '2026-11-02T22:00:00Z', 'proposed'),
    production(204, '2026-12-01T22:00:00Z', 'cancelled'),
    {
      ...production(205, '2027-01-01T22:00:00Z', 'confirmed'),
      anchor: null,
      span: null,
    },
    production(206, '2026-11-01T20:00:00Z', 'confirmed', id(2)),
    production(207, '2026-11-10T22:00:00Z', 'confirmed'),
  ],
  events: [200, 201, 202, 203, 204, 205, 206, 207].map((n) => ({
    id: id(n + 1000),
  })),
};

export const cyclicCatalog: AudienceCatalog = {
  ...catalog,
  groups: [
    {
      id: id(21),
      kind: 'expression',
      expression: expression({ kind: 'inGroup', group: id(22) }),
    },
    {
      id: id(22),
      kind: 'expression',
      expression: expression({ kind: 'inGroup', group: id(21) }),
    },
  ],
};
