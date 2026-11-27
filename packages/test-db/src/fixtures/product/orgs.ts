// Product fixtures for people and orgs (#30): two synthetic orgs, their settings and people, and
// three persons, one of them the platform operator. Fixed UUIDv7 IDs, `@example.test` emails, and
// 555-01xx phone numbers; no real member data. Written directly as the migrator, because
// @tactus/test-db can't depend on @tactus/commands. Seeding through the command layer is #41's.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { DEFAULT_POLICY_BINDINGS, POLICY_KINDS } from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant, SYNTHETIC_NOW, withNow } from '../index.ts';
import { ORG_A, ORG_B } from '../synthetic-rows.ts';

type PersonRow = typeof schema.person.$inferInsert & { id: string };
type OrgRow = typeof schema.org.$inferInsert & { id: string };
type OrgSettingsRow = typeof schema.orgSettings.$inferInsert;
type OrgPersonRow = typeof schema.orgPerson.$inferInsert & { id: string };

/** A person with a `platform_operator` row. */
export const SYNTHETIC_OPERATOR = '01920000-0000-7000-8000-000000000301';
/** A person linked in both orgs. */
export const PERSON_LINKED = '01920000-0000-7000-8000-000000000302';
/** A person with no OrgPerson. */
export const PERSON_UNLINKED = '01920000-0000-7000-8000-000000000303';

const person = (
  id: string,
  givenName: string,
  familyName: string,
  email: string,
): PersonRow => ({
  id,
  givenName,
  familyName,
  preferredName: null,
  pronouns: null,
  bio: null,
  email,
  phone: null,
  address: null,
  birthday: null,
  timeZone: null,
  locale: null,
  hideDeclinedEvents: false,
});

export const SYNTHETIC_PERSONS: readonly PersonRow[] = [
  person(SYNTHETIC_OPERATOR, 'Synthetic', 'Operator', 'operator@example.test'),
  {
    ...person(PERSON_LINKED, 'Lin', 'Linked', 'linked@example.test'),
    pronouns: 'they/them',
    phone: '555-0101',
    timeZone: 'America/New_York',
  },
  person(PERSON_UNLINKED, 'Una', 'Unlinked', 'unlinked@example.test'),
];

/** Both in `evaluation`, reusing #21's `ORG_A` and `ORG_B` IDs. */
export const SYNTHETIC_ORGS: readonly OrgRow[] = [
  {
    id: ORG_A,
    slug: 'org-a',
    name: 'Synthetic Org A',
    homeRegion: 'us',
    timeZone: 'America/New_York',
    locale: 'en-US',
    status: 'evaluation',
  },
  {
    id: ORG_B,
    slug: 'org-b',
    name: 'Synthetic Org B',
    homeRegion: 'us',
    timeZone: 'Europe/London',
    locale: 'en-GB',
    status: 'evaluation',
  },
];

/** `ORG_A`: rounding `floor` and partial RSVPs on. `ORG_B`: the defaults. */
export const SYNTHETIC_ORG_SETTINGS: readonly OrgSettingsRow[] = [
  {
    orgId: ORG_A,
    id: ORG_A,
    rsvpPartialEnabled: true,
    rsvpVirtualEnabled: false,
    leaveApprovalRequired: true,
    absenceRounding: 'floor',
    helpPositionId: null,
  },
  {
    orgId: ORG_B,
    id: ORG_B,
    rsvpPartialEnabled: false,
    rsvpVirtualEnabled: false,
    leaveApprovalRequired: true,
    absenceRounding: 'none',
    helpPositionId: null,
  },
];

const orgPerson = (
  orgId: string,
  id: string,
  fields: Partial<OrgPersonRow> & { givenName: string },
): OrgPersonRow => ({
  orgId,
  id,
  personId: null,
  familyName: null,
  preferredName: null,
  pronouns: null,
  bio: null,
  email: null,
  phone: null,
  address: null,
  birthday: null,
  sharedFields: [],
  overriddenFields: [],
  custom: {},
  ...fields,
});

/** One linked to `PERSON_LINKED` (sharing `name` and `email`) and three unlinked. */
export const ORG_A_PEOPLE: readonly OrgPersonRow[] = [
  orgPerson(ORG_A, '01920000-0000-7000-8000-0000000004a1', {
    personId: PERSON_LINKED,
    givenName: 'Lin',
    familyName: 'Linked',
    email: 'linked@example.test',
    sharedFields: ['name', 'email'],
  }),
  orgPerson(ORG_A, '01920000-0000-7000-8000-0000000004a2', {
    givenName: 'Alto',
    familyName: 'Synthetic',
    preferredName: 'Al',
    pronouns: 'she/her',
    email: 'alto@example.test',
    phone: '555-0111',
    address: {
      lines: ['1 Example Street'],
      locality: 'New York',
      region: 'NY',
      postalCode: '10001',
      country: 'US',
    },
    birthday: Temporal.PlainDate.from('1990-04-01'),
    bio: 'A synthetic alto.',
  }),
  orgPerson(ORG_A, '01920000-0000-7000-8000-0000000004a3', {
    givenName: 'Tenor',
    familyName: 'Synthetic',
    phone: '555-0112',
    overriddenFields: ['phone'],
  }),
  orgPerson(ORG_A, '01920000-0000-7000-8000-0000000004a4', {
    givenName: 'Bass',
  }),
];

/** One linked to `PERSON_LINKED` and one unlinked. */
export const ORG_B_PEOPLE: readonly OrgPersonRow[] = [
  orgPerson(ORG_B, '01920000-0000-7000-8000-0000000004b1', {
    personId: PERSON_LINKED,
    givenName: 'Lin',
    familyName: 'Linked',
    sharedFields: ['name'],
  }),
  orgPerson(ORG_B, '01920000-0000-7000-8000-0000000004b2', {
    givenName: 'Soprano',
    familyName: 'Synthetic',
    email: 'soprano@example.test',
    phone: '555-0121',
  }),
];

/**
 * Writes the persons, orgs, and the operator's `platform_operator` row with only `tactus.now` set,
 * then each org's `org_settings` and `org_person` rows with that org as the tenant, all at
 * `SYNTHETIC_NOW`. Idempotent within a database: rows that exist are left alone. Finally, each ID
 * in `options.live` is moved from `evaluation` to `live` at `SYNTHETIC_NOW` (#58), so a second call
 * is a no-op. Run it as the migrator.
 */
export async function seedOrgs(
  migrator: Client | PoolClient,
  options: { live?: readonly string[] } = {},
): Promise<void> {
  const db = drizzle({ client: migrator });
  await withNow(migrator, async () => {
    await db
      .insert(schema.person)
      .values([...SYNTHETIC_PERSONS])
      .onConflictDoNothing();
    await db
      .insert(schema.org)
      .values([...SYNTHETIC_ORGS])
      .onConflictDoNothing();
    await db
      .insert(schema.platformOperator)
      .values({
        id: '01920000-0000-7000-8000-000000000311',
        personId: SYNTHETIC_OPERATOR,
        grantedAt: SYNTHETIC_NOW,
      })
      .onConflictDoNothing();
  });
  for (const [orgId, people] of [
    [ORG_A, ORG_A_PEOPLE],
    [ORG_B, ORG_B_PEOPLE],
  ] as const) {
    await asTenant(migrator, orgId, async () => {
      await db
        .insert(schema.orgSettings)
        .values(SYNTHETIC_ORG_SETTINGS.filter((row) => row.orgId === orgId))
        .onConflictDoNothing();
      await db
        .insert(schema.orgPerson)
        .values([...people])
        .onConflictDoNothing();
      await db
        .insert(schema.policyBinding)
        .values(
          POLICY_KINDS.map((policy, i) => ({
            orgId,
            id: `01920000-0000-7000-8000-${(0x7000 + (orgId === ORG_A ? 0 : 0x100) + i).toString(16).padStart(12, '0')}`,
            policy,
            audience: DEFAULT_POLICY_BINDINGS[policy],
          })),
        )
        .onConflictDoNothing();
    });
  }
  for (const orgId of options.live ?? []) {
    await withNow(migrator, () =>
      db
        .update(schema.org)
        .set({ status: 'live', wentLiveAt: SYNTHETIC_NOW })
        .where(
          and(eq(schema.org.id, orgId), eq(schema.org.status, 'evaluation')),
        ),
    );
  }
}
