// Groups, positions, and role assignments (domain model §5, #35). See "Taxonomy" in
// packages/db/README.md. Group memberships, position holders, and role assignments are time-ranged
// facts (#29); migration `taxonomy_constraints` adds their recipes.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. Each mirrors a list in @tactus/domain (GROUP_KINDS, ORG_ROLES, ORG_WIDE_ROLES);
// packages/test-db/src/taxonomy.test.ts compares the constraints with them.
import { sql } from 'drizzle-orm';
import { check, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUnique,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instantRange } from '../temporal.ts';
import { orgPerson } from './people.ts';
import { production } from './schedule.ts';

/**
 * A group ("Group" in the domain model; `group` is a reserved word). Manual groups have memberships;
 * expression groups have an audience AST, written by #40, and no memberships.
 */
export const personGroup = tenantTable(
  'person_group',
  {
    name: dataClass('directory', text('name').notNull()),
    kind: dataClass('directory', text('kind').notNull()),
    /** The audience AST when `kind = 'expression'` (#40); `directory` by the operator's choice (F2). */
    expression: dataClass('directory', jsonb('expression')),
  },
  (t) => [
    tenantUniqueIndex(t, 'person_group_name_idx').on(t.name),
    // The target of group_membership's 3-column reference, so only manual groups have members.
    tenantUnique(t, 'person_group_kind_key').on(t.id, t.kind),
    // Mirrors GROUP_KINDS.
    check(
      'person_group_kind_check',
      sql`${t.kind} in ('manual', 'expression')`,
    ),
    check(
      'person_group_expression_check',
      sql`(${t.kind} = 'expression') = (${t.expression} is not null)`,
    ),
  ],
);

/** A person's membership in a manual group over time (a time-ranged fact, #29). */
export const groupMembership = tenantTable(
  'group_membership',
  {
    groupId: dataClass('directory', uuid('group_id').notNull()),
    /** Always `'manual'`: with the reference below, memberships can't point at an expression group. */
    groupKind: dataClass(
      'directory',
      text('group_kind').notNull().default('manual'),
    ),
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      name: 'group_membership_group_fkey',
      columns: [t.groupId, t.groupKind],
      foreignTable: personGroup,
      foreignColumns: [personGroup.id, personGroup.kind],
    }),
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantIndex(t, 'group_membership_org_person_idx').on(t.orgPersonId),
    check('group_membership_group_kind_check', sql`${t.groupKind} = 'manual'`),
  ],
);

/** An office held over time, such as "President". Its email alias waits for Phase 1 mail. */
export const position = tenantTable(
  'position',
  {
    name: dataClass('directory', text('name').notNull()),
    /** Free text for grouping, such as "Board". */
    category: dataClass('directory', text('category')),
    /** NULL for no limit. `position.add_holder` enforces it at every instant. */
    maxHolders: dataClass('directory', integer('max_holders')),
  },
  (t) => [
    tenantUniqueIndex(t, 'position_name_idx').on(t.name),
    check('position_max_holders_check', sql`${t.maxHolders} > 0`),
  ],
);

/** A person holding a position over time (a time-ranged fact, #29). */
export const positionHolder = tenantTable(
  'position_holder',
  {
    positionId: dataClass('directory', uuid('position_id').notNull()),
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.positionId], foreignTable: position }),
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantIndex(t, 'position_holder_org_person_idx').on(t.orgPersonId),
  ],
);

/**
 * A built-in role held over time (a time-ranged fact, #29), scoped to a group (manual or expression,
 * X2), a production (`production_manager` only), or the whole org. The source of authorization (#118):
 * only commands write it.
 */
export const roleAssignment = tenantTable(
  'role_assignment',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    role: dataClass('directory', text('role').notNull()),
    /** NULL for org-wide. */
    scopeGroupId: dataClass('directory', uuid('scope_group_id')),
    productionId: dataClass('directory', uuid('production_id')),
    /**
     * The scope as one NOT NULL column for the no-overlap key: the group, the production, or the nil
     * UUID. The checks make the group and the production mutually exclusive.
     */
    scopeKey: dataClass(
      'directory',
      uuid('scope_key')
        .notNull()
        .generatedAlwaysAs(
          sql`coalesce(scope_group_id, production_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
        ),
    ),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, {
      columns: [t.scopeGroupId],
      foreignTable: personGroup,
    }),
    tenantForeignKey(t, {
      columns: [t.productionId],
      foreignTable: production,
    }),
    tenantIndex(t, 'role_assignment_org_person_idx').on(t.orgPersonId),
    tenantIndex(t, 'role_assignment_role_idx').on(t.role),
    // Mirrors ORG_ROLES.
    check(
      'role_assignment_role_check',
      sql`${t.role} in ('org_admin', 'member', 'section_leader', 'production_manager', 'librarian', 'membership_coordinator')`,
    ),
    check(
      'role_assignment_production_check',
      sql`(${t.role} = 'production_manager') = (${t.productionId} is not null)`,
    ),
    // Mirrors ORG_WIDE_ROLES, plus production_manager, which is scoped by its production.
    check(
      'role_assignment_scope_check',
      sql`${t.role} not in ('org_admin', 'member', 'production_manager') or ${t.scopeGroupId} is null`,
    ),
  ],
);
