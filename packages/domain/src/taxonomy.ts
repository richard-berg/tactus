// Groups, positions, and role assignments (domain model §5, #35): value lists, scope rules, and the
// taxonomy commands' input contracts. @tactus/db mirrors the lists in its check constraints. Every
// error message here is fixed text that never quotes the input.
import { z } from 'zod';
import { IsoInstant } from './structure.ts';

/** `manual` groups have memberships; `expression` groups have an audience expression (#40). */
export const GROUP_KINDS = ['manual', 'expression'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

/** `audience_refresh.status` (#40). */
export const AUDIENCE_REFRESH_STATUSES = ['ok', 'failed'] as const;
export type AudienceRefreshStatus = (typeof AUDIENCE_REFRESH_STATUSES)[number];

/**
 * The built-in permission roles (decision 6). `treasurer` joins when the ledger ships (ADR-035).
 * Named `ORG_ROLES` because `@tactus/db` exports the database roles as `ROLES`.
 */
export const ORG_ROLES = [
  'org_admin',
  'member',
  'section_leader',
  'production_manager',
  'librarian',
  'membership_coordinator',
] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/** Roles that are always org-wide: they take no scope group. */
export const ORG_WIDE_ROLES = [
  'org_admin',
  'member',
] as const satisfies readonly OrgRole[];

/** The `person_group` columns `group.update` may change, as `group.changed` names them. */
export const GROUP_FIELDS = ['name'] as const;
export type GroupField = (typeof GROUP_FIELDS)[number];

/** The `position` columns `position.update` may change, as `position.changed` names them. */
export const POSITION_FIELDS = ['name', 'category', 'max_holders'] as const;
export type PositionField = (typeof POSITION_FIELDS)[number];

/**
 * Whether a role's scope follows the rules (decision 8): `org_admin` and `member` are org-wide;
 * `production_manager` needs a production and no group; the others take an optional group and no
 * production. The database checks the same rules.
 */
export function isValidRoleScope(
  role: OrgRole,
  scope: { scopeGroupId: string | null; productionId: string | null },
): boolean {
  if (role === 'production_manager') {
    return scope.productionId !== null && scope.scopeGroupId === null;
  }
  if (scope.productionId !== null) return false;
  return (
    !(ORG_WIDE_ROLES as readonly string[]).includes(role) ||
    scope.scopeGroupId === null
  );
}

const id = z.uuid({ error: 'Invalid ID' });

const name = (error: string) =>
  z.string({ error }).trim().min(1, { error }).max(120, { error });

export const GroupName = name('Invalid group name');
export const PositionName = name('Invalid position name');
export const PositionCategory = name('Invalid category');

const MaxHolders = z
  .int({ error: 'Invalid max holders' })
  .min(1, { error: 'Invalid max holders' })
  .max(10_000, { error: 'Invalid max holders' });

/** When the change takes effect; defaults to the command's instant. */
const At = IsoInstant.optional();

/**
 * An audience expression as a caller sends it: any object. The command validates it, so its issues
 * come back as `invalid_audience` paths and codes.
 */
const ExpressionInput = z.record(z.string(), z.unknown(), {
  error: 'Invalid group expression',
});

/** An `expression` group needs an expression, and a manual one (the default) takes none. */
export const CreateGroupInput = z
  .object({
    name: GroupName,
    kind: z.enum(GROUP_KINDS).optional(),
    expression: ExpressionInput.optional(),
  })
  .refine(
    (input) =>
      (input.kind === 'expression') === (input.expression !== undefined),
    { error: 'Invalid group expression', path: ['expression'] },
  );
export type CreateGroupInput = z.infer<typeof CreateGroupInput>;

/** `expression: null` makes the group manual. */
export const SetGroupExpressionInput = z.object({
  groupId: id,
  expression: ExpressionInput.nullable(),
});
export type SetGroupExpressionInput = z.infer<typeof SetGroupExpressionInput>;

export const UpdateGroupInput = z.object({ groupId: id, name: GroupName });
export type UpdateGroupInput = z.infer<typeof UpdateGroupInput>;

export const GroupMemberInput = z.object({
  groupId: id,
  orgPersonId: id,
  at: At,
});
export type GroupMemberInput = z.infer<typeof GroupMemberInput>;

export const CreatePositionInput = z.object({
  name: PositionName,
  category: PositionCategory.optional(),
  /** Omitted for no limit. */
  maxHolders: MaxHolders.optional(),
});
export type CreatePositionInput = z.infer<typeof CreatePositionInput>;

export const UpdatePositionInput = z
  .object({
    positionId: id,
    name: PositionName.optional(),
    /** `null` clears it. */
    category: PositionCategory.nullable().optional(),
    /** `null` removes the limit. */
    maxHolders: MaxHolders.nullable().optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'positionId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdatePositionInput = z.infer<typeof UpdatePositionInput>;

export const PositionHolderInput = z.object({
  positionId: id,
  orgPersonId: id,
  at: At,
});
export type PositionHolderInput = z.infer<typeof PositionHolderInput>;

export const GrantRoleInput = z.object({
  orgPersonId: id,
  role: z.enum(ORG_ROLES, { error: 'Invalid role' }),
  /** A manual or expression group (X2); omitted for org-wide. */
  scopeGroupId: id.optional(),
  /** `production_manager` only. */
  productionId: id.optional(),
  at: At,
});
export type GrantRoleInput = z.infer<typeof GrantRoleInput>;

export const RevokeRoleInput = z.object({ roleAssignmentId: id, at: At });
export type RevokeRoleInput = z.infer<typeof RevokeRoleInput>;
