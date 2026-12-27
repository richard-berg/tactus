// People and orgs (domain model §1, #30). See "People and orgs" in packages/db/README.md.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list in @tactus/domain (ORG_STATUSES, HOME_REGIONS, ABSENCE_ROUNDING,
// SHARED_PROFILE_FIELDS); packages/test-db/src/people.test.ts compares the constraints with them.
import type { AudienceExpression, PostalAddress } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  jsonb,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  customColumn,
  customIndex,
  dataClass,
  globalForeignKey,
  globalTable,
  tenantForeignKey,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant, plainDate } from '../temporal.ts';
// Cycles (taxonomy.ts and attendance.ts import org_person from here); safe, because foreign keys are
// built lazily.
import { attendanceValueDef } from './attendance.ts';
import { position } from './taxonomy.ts';

/** Global profile and independently provisioned login identity. */
export const person = globalTable(
  'person',
  {
    givenName: dataClass('directory', text('given_name').notNull()),
    familyName: dataClass('directory', text('family_name')),
    preferredName: dataClass('directory', text('preferred_name')),
    pronouns: dataClass('directory', text('pronouns')),
    bio: dataClass('directory', text('bio')),
    /** Provisioned separately and excluded from profile sharing. */
    loginEmail: dataClass('personal', text('login_email')),
    emailVerified: dataClass(
      'personal',
      boolean('email_verified').notNull().default(false),
    ),
    /** Editable contact address. */
    email: dataClass('personal', text('email')),
    phone: dataClass('personal', text('phone')),
    address: dataClass('personal', jsonb('address').$type<PostalAddress>()),
    birthday: dataClass('personal', plainDate('birthday')),
    /** IANA; NULL means the device's zone. */
    timeZone: dataClass('personal', text('time_zone')),
    /** BCP 47; NULL means the org's. */
    locale: dataClass('personal', text('locale')),
    /** The calendar preference "hide events I declined" (ADR-025). */
    hideDeclinedEvents: dataClass(
      'personal',
      boolean('hide_declined_events').notNull(),
    ),
  },
  (t) => [
    // Preserve person.create's existing constraint-name contract.
    uniqueIndex('person_email_key').on(t.loginEmail),
    check(
      'person_login_email_normalized_check',
      sql`${t.loginEmail} is null or (
        ${t.loginEmail} <> ''
        and ${t.loginEmail} = lower(${t.loginEmail})
        and ${t.loginEmail} !~ '[[:space:]]'
      )`,
    ),
    check(
      'person_email_verified_check',
      sql`not ${t.emailVerified} or ${t.loginEmail} is not null`,
    ),
  ],
);

/** The tenant root (global, C7): platform metadata, routing, and lifecycle. Its `id` is the org ID. */
export const org = globalTable(
  'org',
  {
    /** No command changes it. */
    slug: dataClass('directory', text('slug').notNull()),
    name: dataClass('directory', text('name').notNull()),
    homeRegion: dataClass('directory', text('home_region').notNull()),
    timeZone: dataClass('directory', text('time_zone').notNull()),
    locale: dataClass('directory', text('locale').notNull()),
    status: dataClass('directory', text('status').notNull()),
    /** When the org went live (#58); NULL while it's in `evaluation`. */
    wentLiveAt: dataClass('directory', instant('went_live_at')),
  },
  (t) => [
    uniqueIndex('org_slug_key').on(t.slug),
    // Mirrors HOME_REGIONS.
    check('org_home_region_check', sql`${t.homeRegion} in ('us')`),
    // Mirrors ORG_STATUSES.
    check('org_status_check', sql`${t.status} in ('evaluation', 'live')`),
    // #58: the two columns agree, so an org is live exactly when it has a go-live instant.
    check(
      'org_went_live_check',
      sql`(${t.status} = 'live') = (${t.wentLiveAt} is not null)`,
    ),
  ],
);

/** Org-controlled behavior (tenant, C7): exactly one row per org, whose `id` is the org's. */
export const orgSettings = tenantTable(
  'org_settings',
  {
    rsvpPartialEnabled: dataClass(
      'directory',
      boolean('rsvp_partial_enabled').notNull(),
    ),
    rsvpVirtualEnabled: dataClass(
      'directory',
      boolean('rsvp_virtual_enabled').notNull(),
    ),
    leaveApprovalRequired: dataClass(
      'directory',
      boolean('leave_approval_required').notNull(),
    ),
    absenceRounding: dataClass('directory', text('absence_rounding').notNull()),
    /** The position members' "Get help" reaches (#35), or NULL. */
    helpPositionId: dataClass('directory', uuid('help_position_id')),
    /** The org's leave attendance value (#117), an `excused` one, or NULL. */
    leaveAttendanceValueId: dataClass(
      'directory',
      uuid('leave_attendance_value_id'),
    ),
  },
  (t) => [
    globalForeignKey({ columns: [t.orgId], foreignTable: org }),
    tenantForeignKey(t, {
      columns: [t.helpPositionId],
      foreignTable: position,
    }),
    tenantForeignKey(t, {
      columns: [t.leaveAttendanceValueId],
      foreignTable: attendanceValueDef,
    }),
    check('org_settings_one_per_org_check', sql`${t.id} = ${t.orgId}`),
    // Mirrors ABSENCE_ROUNDING.
    check(
      'org_settings_absence_rounding_check',
      sql`${t.absenceRounding} in ('none', 'floor')`,
    ),
  ],
);

// Mirrors SHARED_PROFILE_FIELDS.
const sharedFieldsSubset = (column: unknown) =>
  sql`${column} <@ array['name', 'pronouns', 'email', 'phone', 'address', 'birthday', 'bio']::text[]`;

/** The org's record of a person (tenant). Every org-scoped relationship references it, never `person`. */
export const orgPerson = tenantTable(
  'org_person',
  {
    /**
     * The linked account, or NULL. Doesn't cascade: a cascade would write other orgs' audit rows
     * without them as the tenant. Account deletion (#115) unlinks org by org.
     */
    personId: dataClass('directory', uuid('person_id')),
    givenName: dataClass('directory', text('given_name').notNull()),
    familyName: dataClass('directory', text('family_name')),
    preferredName: dataClass('directory', text('preferred_name')),
    pronouns: dataClass('directory', text('pronouns')),
    bio: dataClass('directory', text('bio')),
    email: dataClass('personal', text('email')),
    phone: dataClass('personal', text('phone')),
    address: dataClass('personal', jsonb('address').$type<PostalAddress>()),
    birthday: dataClass('personal', plainDate('birthday')),
    /** Which `SHARED_PROFILE_FIELDS` the linked person shares with this org. Empty while unlinked. */
    sharedFields: dataClass(
      'directory',
      text('shared_fields').array().notNull(),
    ),
    /** Fields an admin edited, so the person's later edits don't overwrite them. */
    overriddenFields: dataClass(
      'directory',
      text('overridden_fields').array().notNull(),
    ),
    /** Custom-field values for `entity = 'org_person'` (#116), validated by `validateCustomValues()`. */
    custom: customColumn(),
  },
  (t) => [
    globalForeignKey({ columns: [t.orgId], foreignTable: org }),
    globalForeignKey({ columns: [t.personId], foreignTable: person }),
    // Invariant 44: at most one OrgPerson per (org, person).
    tenantUniqueIndex(t, 'org_person_person_key')
      .on(t.personId)
      .where(sql`${t.personId} is not null`),
    customIndex(t, 'org_person'),
    check('org_person_shared_fields_check', sharedFieldsSubset(t.sharedFields)),
    check(
      'org_person_overridden_fields_check',
      sharedFieldsSubset(t.overriddenFields),
    ),
  ],
);

/**
 * A mirror of every linked OrgPerson (global, C8), so a person's orgs can be found without reading
 * other tenants' rows. Only the `tactus_person_org_link_sync()` trigger on `org_person` writes it.
 */
export const personOrgLink = globalTable(
  'person_org_link',
  {
    personId: dataClass('directory', uuid('person_id').notNull()),
    /** Global tables can't have `org_id`. */
    linkedOrgId: dataClass('directory', uuid('linked_org_id').notNull()),
    /** A tenant row, so no foreign key. */
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
  },
  (t) => [
    globalForeignKey({ columns: [t.personId], foreignTable: person }),
    globalForeignKey({ columns: [t.linkedOrgId], foreignTable: org }),
    uniqueIndex('person_org_link_person_org_key').on(t.personId, t.linkedOrgId),
  ],
);

/** Who may act as the platform operator (global, C9, ADR-029). Only the migrator writes it. */
export const platformOperator = globalTable(
  'platform_operator',
  {
    personId: dataClass('directory', uuid('person_id').notNull()),
    grantedAt: dataClass('directory', instant('granted_at').notNull()),
  },
  (t) => [
    globalForeignKey({ columns: [t.personId], foreignTable: person }),
    uniqueIndex('platform_operator_person_key').on(t.personId),
  ],
);

/** Phase 0 policy audiences (#154); defaults and command guards keep login_access required. */
export const policyBinding = tenantTable(
  'policy_binding',
  {
    policy: dataClass('directory', text('policy').notNull()),
    audience: dataClass(
      'directory',
      jsonb('audience').$type<AudienceExpression>().notNull(),
    ),
  },
  (t) => [
    tenantUniqueIndex(t, 'policy_binding_policy_key').on(t.policy),
    // Mirrors POLICY_KINDS; Drizzle Kit cannot put bound values in a CHECK.
    check(
      'policy_binding_policy_check',
      sql`${t.policy} in ('login_access', 'directory_listing', 'attendance_tracked')`,
    ),
  ],
);
