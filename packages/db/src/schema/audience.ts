// Materialized membership of expression groups (domain model §5, #40). Derived data: only
// @tactus/audience's refresh writes it, and it answers only "who is in this group now". Access
// decisions never read it.
//
// The check constraint's list is a literal (Drizzle Kit can't inline bound values into a CHECK); it
// mirrors AUDIENCE_REFRESH_STATUSES in @tactus/domain, and packages/test-db/src/taxonomy.test.ts
// compares the two.
import { sql } from 'drizzle-orm';
import { check, integer, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';
import { orgPerson } from './people.ts';
import { personGroup } from './taxonomy.ts';

/** One member of an expression group. Manual groups' members are in `group_membership`. */
export const audienceMember = tenantTable(
  'audience_member',
  {
    groupId: dataClass('directory', uuid('group_id').notNull()),
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.groupId],
      foreignTable: personGroup,
    }).onDelete('cascade'),
    tenantForeignKey(t, {
      columns: [t.orgPersonId],
      foreignTable: orgPerson,
    }).onDelete('cascade'),
    tenantUniqueIndex(t, 'audience_member_key').on(t.groupId, t.orgPersonId),
    tenantIndex(t, 'audience_member_person_idx').on(t.orgPersonId),
  ],
);

/** How an expression group's last refresh went. Written only when membership or status changes. */
export const audienceRefresh = tenantTable(
  'audience_refresh',
  {
    groupId: dataClass('directory', uuid('group_id').notNull()),
    status: dataClass('directory', text('status').notNull()),
    /** An `AudienceError` code when `failed`; never a message or a value. */
    errorCode: dataClass('directory', text('error_code')),
    membersAsOf: dataClass('directory', instant('members_as_of').notNull()),
    memberCount: dataClass('directory', integer('member_count').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.groupId],
      foreignTable: personGroup,
    }).onDelete('cascade'),
    tenantUniqueIndex(t, 'audience_refresh_group_key').on(t.groupId),
    // Mirrors AUDIENCE_REFRESH_STATUSES.
    check(
      'audience_refresh_status_check',
      sql`${t.status} in ('ok', 'failed')`,
    ),
  ],
);
