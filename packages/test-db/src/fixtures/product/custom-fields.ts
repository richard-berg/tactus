// Product fixtures for custom fields (#116): `ORG_A`'s field definitions on `org_person`, one of each
// kind the tests need, and values on two of #30's synthetic people. Fixed UUIDv7 IDs and synthetic
// values only. Written directly as the migrator, inside `asTenant()`, because @tactus/test-db can't
// depend on @tactus/commands; #41's generator seeds through the command layer.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant } from '../index.ts';
import { ORG_A } from '../synthetic-rows.ts';
import { ORG_A_PEOPLE, seedOrgs } from './orgs.ts';

type CustomFieldDefRow = typeof schema.customFieldDef.$inferSelect;

/** When `retired_flag` was retired. */
export const RETIRED_FLAG_RETIRED_AT = Temporal.Instant.from(
  '2026-06-01T04:00:00Z',
);

const id = (suffix: string) => `01920000-0000-7000-8000-000000000${suffix}`;

export const ORG_A_CUSTOM_FIELDS = {
  /** `select`, `directory`, members-visible and member-editable; options `high`, `low`, and retired `mid`. */
  voiceRange: id('801'),
  /** `text`, `sensitive`, `admins`. */
  emergencyContact: id('802'),
  /** `person_ref`, `directory`. */
  buddy: id('803'),
  /** `date`, `personal`. */
  joinedOn: id('804'),
  /** `boolean`, `directory`, retired at `RETIRED_FLAG_RETIRED_AT`. */
  retiredFlag: id('805'),
} as const;

const def = (
  fieldId: string,
  fields: Pick<CustomFieldDefRow, 'key' | 'label' | 'type' | 'sortOrder'> &
    Partial<CustomFieldDefRow>,
): CustomFieldDefRow => ({
  orgId: ORG_A,
  id: fieldId,
  entity: 'org_person',
  dataClass: 'directory',
  visibility: 'members',
  memberEditable: false,
  options: null,
  retiredAt: null,
  ...fields,
});

export const SYNTHETIC_CUSTOM_FIELDS: readonly CustomFieldDefRow[] = [
  def(ORG_A_CUSTOM_FIELDS.voiceRange, {
    key: 'voice_range',
    label: 'Voice range',
    type: 'select',
    memberEditable: true,
    options: [
      { value: 'high', label: 'High' },
      { value: 'low', label: 'Low' },
      { value: 'mid', label: 'Middle', retired: true },
    ],
    sortOrder: 1,
  }),
  def(ORG_A_CUSTOM_FIELDS.emergencyContact, {
    key: 'emergency_contact',
    label: 'Emergency contact',
    type: 'text',
    dataClass: 'sensitive',
    visibility: 'admins',
    sortOrder: 2,
  }),
  def(ORG_A_CUSTOM_FIELDS.buddy, {
    key: 'buddy',
    label: 'Buddy',
    type: 'person_ref',
    sortOrder: 3,
  }),
  def(ORG_A_CUSTOM_FIELDS.joinedOn, {
    key: 'joined_on',
    label: 'Joined on',
    type: 'date',
    dataClass: 'personal',
    sortOrder: 4,
  }),
  def(ORG_A_CUSTOM_FIELDS.retiredFlag, {
    key: 'retired_flag',
    label: 'Retired flag',
    type: 'boolean',
    sortOrder: 5,
    retiredAt: RETIRED_FLAG_RETIRED_AT,
  }),
];

const [LIN, ALTO] = ORG_A_PEOPLE.map((p) => p.id) as [string, string];

/** The values `seedCustomFields()` sets, by OrgPerson ID. Every other OrgPerson has `{}`. */
export const ORG_A_CUSTOM_VALUES: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
  [LIN]: { buddy: ALTO, voice_range: 'high' },
  [ALTO]: {
    emergency_contact: 'Synthetic Contact, 555-0199',
    joined_on: '2020-09-01',
    retired_flag: true,
    voice_range: 'low',
  },
};

/**
 * Runs `seedOrgs()`, then writes `ORG_A`'s field definitions and sets the values in
 * `ORG_A_CUSTOM_VALUES`, with `ORG_A` as the tenant, at `SYNTHETIC_NOW`. Idempotent within a database:
 * definitions that exist are left alone, and the values are set again. Run it as the migrator.
 */
export async function seedCustomFields(
  migrator: Client | PoolClient,
): Promise<void> {
  await seedOrgs(migrator);
  const db = drizzle({ client: migrator });
  await asTenant(migrator, ORG_A, async () => {
    await db
      .insert(schema.customFieldDef)
      .values([...SYNTHETIC_CUSTOM_FIELDS])
      .onConflictDoNothing();
    for (const [orgPersonId, custom] of Object.entries(ORG_A_CUSTOM_VALUES)) {
      await db
        .update(schema.orgPerson)
        .set({
          custom: { ...custom } as typeof schema.orgPerson.$inferInsert.custom,
        })
        .where(
          and(
            eq(schema.orgPerson.orgId, ORG_A),
            eq(schema.orgPerson.id, orgPersonId),
          ),
        );
    }
  });
}
