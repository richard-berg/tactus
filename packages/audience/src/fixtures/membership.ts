import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import {
  CUSTOM_FIELD_TYPES,
  type CustomFieldType,
  type Expr,
} from '@tactus/domain';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  seedOrgs,
} from '@tactus/test-db/fixtures';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';

export const T1 = Temporal.Instant.from('2026-09-01T04:00:00Z');
export const T2 = Temporal.Instant.from('2026-11-01T04:00:00Z');
export const EVAL_NOW = Temporal.Instant.from('2026-11-15T17:00:00Z');
export const mid = (org: string, n: number) =>
  `01920000-0000-7000-8000-${((org === ORG_A ? 0x5000 : 0x6000) + n).toString(16).padStart(12, '0')}`;
export function peopleIds(org: string): string[] {
  const initial = org === ORG_A ? ORG_A_PEOPLE : ORG_B_PEOPLE;
  return [
    ...initial.map((p) => p.id),
    ...Array.from({ length: 12 - initial.length }, (_, i) => mid(org, 200 + i)),
  ];
}
export const fieldId = (org: string, type: CustomFieldType) =>
  mid(org, 100 + CUSTOM_FIELD_TYPES.indexOf(type));
export const storedCustom = (
  org: string,
  i: number,
): Record<string, unknown> => {
  const people = peopleIds(org);
  if (i === 2) return {};
  if (i === 3 || i === 4 || i === 5) {
    return Object.fromEntries(
      CUSTOM_FIELD_TYPES.map((type) => [
        type,
        i === 3 ? null : i === 4 ? '' : [],
      ]),
    );
  }
  if (i === 6)
    return {
      text: 5,
      number: '5',
      date: 5,
      select: 5,
      multi_select: 'active',
      boolean: 'true',
      person_ref: 5,
    };
  return {
    text:
      i === 0
        ? 'Alpha%_Beta'
        : i === 1
          ? 'alpha other'
          : i === 7
            ? 'ALPHA%_BETA'
            : 'other',
    number: i === 0 || i === 7 ? 5 : i === 1 ? 10 : 0,
    date:
      i === 0 || i === 7 ? '2026-10-01' : i === 1 ? '2026-11-01' : '2026-01-01',
    select: i === 0 || i === 7 ? 'active' : 'other',
    multi_select:
      i === 0
        ? ['active', 'other']
        : i === 7
          ? ['active']
          : i === 1
            ? ['other']
            : [],
    boolean: i === 0 || i === 7,
    person_ref: i === 0 || i === 7 ? people[0] : people[1],
  };
};
export const memberExpression = (root: Expr) => ({ version: 1 as const, root });

export async function seedMembership(migrator: Client): Promise<void> {
  await seedOrgs(migrator);
  for (const orgId of [ORG_A, ORG_B]) {
    await asTenant(migrator, orgId, async () => {
      const db = drizzle({ client: migrator });
      const people = peopleIds(orgId);
      const existing =
        orgId === ORG_A ? ORG_A_PEOPLE.length : ORG_B_PEOPLE.length;
      await db.insert(schema.orgPerson).values(
        people.slice(existing).map((id, i) => ({
          orgId,
          id,
          givenName: `Synthetic ${String(i)}`,
          sharedFields: [],
          overriddenFields: [],
        })),
      );
      for (const [i, id] of people.entries()) {
        await db
          .update(schema.orgPerson)
          .set({
            custom: sql`${JSON.stringify(storedCustom(orgId, i))}::jsonb`,
          })
          .where(eq(schema.orgPerson.id, id));
      }
      await db
        .insert(schema.ensemble)
        .values({ orgId, id: mid(orgId, 1), name: 'Chorus', isDefault: true });
      for (const [n, parent, name] of [
        [10, null, 'Soprano'],
        [11, 10, 'S1'],
        [12, 10, 'S2'],
        [13, null, 'Alto'],
        [14, 13, 'A1'],
      ] as const) {
        await db.insert(schema.section).values({
          orgId,
          id: mid(orgId, n),
          ensembleId: mid(orgId, 1),
          name,
          color: '#000000',
          sortOrder: n,
          parentSectionId: parent === null ? null : mid(orgId, parent),
          retiredAt: n === 12 ? EVAL_NOW : null,
        });
      }
      await db.insert(schema.sectionAssignment).values([
        {
          orgId,
          id: mid(orgId, 300),
          orgPersonId: people[0] ?? '',
          ensembleId: mid(orgId, 1),
          sectionId: mid(orgId, 11),
          validDuring: { from: T1, to: T2 },
        },
        {
          orgId,
          id: mid(orgId, 301),
          orgPersonId: people[0] ?? '',
          ensembleId: mid(orgId, 1),
          sectionId: mid(orgId, 14),
          validDuring: { from: T2, to: null },
        },
        {
          orgId,
          id: mid(orgId, 302),
          orgPersonId: people[1] ?? '',
          ensembleId: mid(orgId, 1),
          sectionId: mid(orgId, 12),
          validDuring: { from: T1, to: null },
        },
      ]);
      await db.insert(schema.personGroup).values([
        { orgId, id: mid(orgId, 20), name: 'Manual', kind: 'manual' },
        {
          orgId,
          id: mid(orgId, 21),
          name: 'Expression',
          kind: 'expression',
          expression: memberExpression({
            kind: 'inSection',
            section: mid(orgId, 10),
          }),
        },
        {
          orgId,
          id: mid(orgId, 22),
          name: 'Nested',
          kind: 'expression',
          expression: memberExpression({
            kind: 'inGroup',
            group: mid(orgId, 21),
          }),
        },
        {
          orgId,
          id: mid(orgId, 23),
          name: 'Unreachable invalid expression',
          kind: 'expression',
          expression: { invalid: true },
        },
      ]);
      await db.insert(schema.groupMembership).values([
        {
          orgId,
          id: mid(orgId, 310),
          groupId: mid(orgId, 20),
          orgPersonId: people[0] ?? '',
          validDuring: { from: T1, to: T2 },
        },
        {
          orgId,
          id: mid(orgId, 311),
          groupId: mid(orgId, 20),
          orgPersonId: people[1] ?? '',
          validDuring: { from: T1, to: null },
        },
      ]);
      await db.insert(schema.position).values([
        { orgId, id: mid(orgId, 30), name: 'Leader' },
        { orgId, id: mid(orgId, 31), name: 'Coordinator' },
      ]);
      await db.insert(schema.positionHolder).values([
        {
          orgId,
          id: mid(orgId, 320),
          positionId: mid(orgId, 30),
          orgPersonId: people[0] ?? '',
          validDuring: { from: T1, to: null },
        },
        {
          orgId,
          id: mid(orgId, 321),
          positionId: mid(orgId, 31),
          orgPersonId: people[1] ?? '',
          validDuring: { from: T1, to: T2 },
        },
      ]);
      await db.insert(schema.roleAssignment).values([
        {
          orgId,
          id: mid(orgId, 330),
          role: 'section_leader',
          scopeGroupId: mid(orgId, 20),
          orgPersonId: people[0] ?? '',
          validDuring: { from: T1, to: null },
        },
        {
          orgId,
          id: mid(orgId, 331),
          role: 'section_leader',
          orgPersonId: people[1] ?? '',
          validDuring: { from: T1, to: T2 },
        },
      ]);
      await db.insert(schema.customFieldDef).values(
        CUSTOM_FIELD_TYPES.map((type) => ({
          orgId,
          id: fieldId(orgId, type),
          entity: 'org_person',
          key: type,
          label: type,
          type,
          dataClass: 'directory',
          visibility: 'members',
          memberEditable: false,
          sortOrder: CUSTOM_FIELD_TYPES.indexOf(type),
          options:
            type === 'select' || type === 'multi_select'
              ? [
                  { value: 'active', label: 'Active' },
                  { value: 'other', label: 'Other' },
                ]
              : null,
        })),
      );
    });
  }
}
