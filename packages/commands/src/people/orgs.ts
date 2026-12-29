// `org.create`, `org.update`, and `org_settings.update` (#30, C7).
import { schema, uuidv7 } from '@tactus/db';
import {
  ABSENCE_ROUNDING,
  DEFAULT_POLICY_BINDINGS,
  HOME_REGIONS,
  IanaTimeZone,
  LocaleTag,
  ORG_SETTING_FIELDS,
  ORG_UPDATABLE_FIELDS,
  OrgSlug,
  POLICY_KINDS,
  type OrgSettingField,
  type OrgUpdatableField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { findAttendanceValueDef } from '../attendance/values.ts';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { isUniqueViolation } from '../pg-error.ts';
import { operatorOnly } from './policies.ts';
import { administerOrg } from '../permissions/directory.ts';
import { tenantOf } from './profile.ts';

const { org, orgSettings, policyBinding, position } = schema;

const nonEmpty = (value: object) =>
  Object.values(value).some((v) => v !== undefined);

const OrgName = z.string().trim().min(1).max(120);

export const CreateOrgInput = z.object({
  /** For seeding (F5): a UUIDv7. A new one otherwise. */
  id: z.uuid({ version: 'v7' }).optional(),
  slug: OrgSlug,
  name: OrgName,
  timeZone: IanaTimeZone,
  locale: LocaleTag,
  homeRegion: z.enum(HOME_REGIONS).default('us'),
});
export type CreateOrgInput = z.infer<typeof CreateOrgInput>;

/** A new org's settings: partial and virtual RSVPs off, leave approval on, no absence rounding. */
export const DEFAULT_ORG_SETTINGS = {
  rsvpPartialEnabled: false,
  rsvpVirtualEnabled: false,
  leaveApprovalRequired: true,
  absenceRounding: 'none',
} as const;

/**
 * Inserts the `org` (in `evaluation`), then, in `forOrg()`, its `org_settings` with the defaults and
 * the policy defaults and `org.created`. Call it from a platform command, outside `forOrg()`. A taken slug throws
 * `CommandRejected('slug_taken')`; a taken ID is a unique violation (`CommandConflictError`).
 */
export async function createOrg(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateOrgInput,
): Promise<{ orgId: string }> {
  const orgId = (input.id ?? uuidv7(ctx.clock)).toLowerCase();
  try {
    await tx.insert(org).values({
      id: orgId,
      slug: input.slug,
      name: input.name,
      homeRegion: input.homeRegion,
      timeZone: input.timeZone,
      locale: input.locale,
      status: 'evaluation',
    });
  } catch (error) {
    if (isUniqueViolation(error, 'org_slug_key')) {
      throw new CommandRejected('slug_taken', { status: 409 });
    }
    throw error;
  }
  await tx.forOrg(orgId, async (inOrg) => {
    await inOrg
      .insert(orgSettings)
      .values({ orgId, id: orgId, ...DEFAULT_ORG_SETTINGS });
    await inOrg.insert(policyBinding).values(
      POLICY_KINDS.map((policy) => ({
        orgId,
        id: uuidv7(ctx.clock),
        policy,
        audience: DEFAULT_POLICY_BINDINGS[policy],
      })),
    );
    await inOrg.emit({ type: 'org.created', orgId });
  });
  return { orgId };
}

export const createOrgCommand = defineCommand({
  type: 'org.create',
  scope: 'platform',
  input: CreateOrgInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createOrg,
});

export const UpdateOrgInput = z
  .object({
    name: OrgName.optional(),
    timeZone: IanaTimeZone.optional(),
    locale: LocaleTag.optional(),
  })
  .refine(nonEmpty);
export type UpdateOrgInput = z.infer<typeof UpdateOrgInput>;

/**
 * Changes the tenant's `org` row, only in the given fields that differ, and emits `org.updated`
 * with their names. If nothing differs it writes and emits nothing.
 */
export async function updateOrg(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateOrgInput,
): Promise<{ changed: OrgUpdatableField[] }> {
  const orgId = tenantOf(ctx);
  const [current] = await tx
    .select({ name: org.name, timeZone: org.timeZone, locale: org.locale })
    .from(org)
    .where(eq(org.id, orgId));
  if (!current) throw new CommandNotFound();
  const columns = {
    name: 'name',
    timeZone: 'time_zone',
    locale: 'locale',
  } as const satisfies Record<keyof typeof current, OrgUpdatableField>;
  const set: Partial<typeof current> = {};
  const names = new Set<OrgUpdatableField>();
  for (const key of Object.keys(columns) as (keyof typeof current)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      set[key] = value;
      names.add(columns[key]);
    }
  }
  const changed = ORG_UPDATABLE_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  await tx.update(org).set(set).where(eq(org.id, orgId));
  await tx.emit({ type: 'org.updated', changed });
  return { changed };
}

export const updateOrgCommand = defineCommand({
  type: 'org.update',
  scope: 'org',
  input: UpdateOrgInput,
  authorize: administerOrg,
  handler: updateOrg,
});

export const UpdateOrgSettingsInput = z
  .object({
    rsvpPartialEnabled: z.boolean().optional(),
    rsvpVirtualEnabled: z.boolean().optional(),
    leaveApprovalRequired: z.boolean().optional(),
    absenceRounding: z.enum(ABSENCE_ROUNDING).optional(),
    /** The position members' "Get help" reaches (#35); `null` clears it. */
    helpPositionId: z.uuid().nullable().optional(),
    /** The leave attendance value (#117), which must be `excused`; `null` clears it. */
    leaveAttendanceValueId: z.uuid().nullable().optional(),
  })
  .refine(nonEmpty);
export type UpdateOrgSettingsInput = z.infer<typeof UpdateOrgSettingsInput>;

const SETTING_COLUMNS = {
  rsvpPartialEnabled: 'rsvp_partial_enabled',
  rsvpVirtualEnabled: 'rsvp_virtual_enabled',
  leaveApprovalRequired: 'leave_approval_required',
  absenceRounding: 'absence_rounding',
  helpPositionId: 'help_position_id',
  leaveAttendanceValueId: 'leave_attendance_value_id',
} as const satisfies Record<keyof UpdateOrgSettingsInput, OrgSettingField>;

/** Serialize leave selection and import checks even when leave is unset.
 * Event rescheduling must still be able to read the configured value FOR SHARE. */
export async function lockLeaveSettings(tx: CommandTx, orgId: string) {
  const key = `tactus.leave_settings:${orgId.toLowerCase()}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
}

/**
 * Changes the tenant's `org_settings`, only in the given settings that differ, and emits
 * `org_settings.updated` with their names. If nothing differs it writes and emits nothing. A help
 * position the tenant can't see is `CommandNotFound`.
 */
export async function updateOrgSettings(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateOrgSettingsInput,
): Promise<{ changed: OrgSettingField[] }> {
  const orgId = tenantOf(ctx);
  if (input.leaveAttendanceValueId !== undefined)
    await lockLeaveSettings(tx, orgId);
  const [current] = await tx
    .select({
      rsvpPartialEnabled: orgSettings.rsvpPartialEnabled,
      rsvpVirtualEnabled: orgSettings.rsvpVirtualEnabled,
      leaveApprovalRequired: orgSettings.leaveApprovalRequired,
      absenceRounding: orgSettings.absenceRounding,
      helpPositionId: orgSettings.helpPositionId,
      leaveAttendanceValueId: orgSettings.leaveAttendanceValueId,
    })
    .from(orgSettings)
    .where(and(eq(orgSettings.orgId, orgId), eq(orgSettings.id, orgId)));
  if (!current) throw new CommandNotFound();
  const set: Partial<UpdateOrgSettingsInput> = {};
  const names = new Set<OrgSettingField>();
  for (const key of Object.keys(SETTING_COLUMNS) as (keyof typeof current)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      Object.assign(set, { [key]: value });
      names.add(SETTING_COLUMNS[key]);
    }
  }
  const changed = ORG_SETTING_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (set.helpPositionId != null) {
    const [found] = await tx
      .select({ id: position.id })
      .from(position)
      .where(
        and(eq(position.orgId, orgId), eq(position.id, set.helpPositionId)),
      );
    if (!found) throw new CommandNotFound();
  }
  if (set.leaveAttendanceValueId != null) {
    const value = await findAttendanceValueDef(
      tx,
      orgId,
      set.leaveAttendanceValueId,
      'share',
    );
    if (value.category !== 'excused') {
      throw new CommandRejected('leave_value_not_excused', { status: 422 });
    }
  }
  await tx
    .update(orgSettings)
    .set(set)
    .where(and(eq(orgSettings.orgId, orgId), eq(orgSettings.id, orgId)));
  await tx.emit({ type: 'org_settings.updated', changed });
  return { changed };
}

export const updateOrgSettingsCommand = defineCommand({
  type: 'org_settings.update',
  scope: 'org',
  input: UpdateOrgSettingsInput,
  system: ['seed.synthetic'],
  authorize: administerOrg,
  handler: updateOrgSettings,
});
