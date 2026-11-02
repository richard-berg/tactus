// Rosters (domain model §3, #33): roster state definitions with a fixed category, time-ranged roster
// entries, per-event overrides, and production section overrides. Value lists and the commands' input
// contracts; @tactus/db mirrors the lists in its check constraints. Workflows key off the category,
// never the org's label. Every error message here is fixed text that never quotes the input.
import { z } from 'zod';
import { HexColor, IsoInstant } from './structure.ts';

export const ROSTER_CATEGORIES = [
  'candidate',
  'on_roster',
  'off_roster',
] as const;
export type RosterCategory = (typeof ROSTER_CATEGORIES)[number];

/** A per-event override casts a person on or off; it's never `candidate`. */
export const OVERRIDE_CATEGORIES = ['on_roster', 'off_roster'] as const;
export type OverrideCategory = (typeof OVERRIDE_CATEGORIES)[number];

/** The `roster_state_def` columns `.update` may change, as `.changed` names them. */
export const ROSTER_STATE_DEF_FIELDS = [
  'name',
  'color',
  'sort_order',
  'category',
] as const;
export type RosterStateDefField = (typeof ROSTER_STATE_DEF_FIELDS)[number];

const id = z.uuid({ error: 'Invalid ID' });

export const RosterStateName = z
  .string({ error: 'Invalid name' })
  .trim()
  .min(1, { error: 'Invalid name' })
  .max(60, { error: 'Invalid name' });

const SortOrder = z.int({ error: 'Invalid sort order' }).min(0).max(100_000);

export const CreateRosterStateDefInput = z.object({
  name: RosterStateName,
  color: HexColor,
  /** Defaults to one past the last. */
  sortOrder: SortOrder.optional(),
  category: z.enum(ROSTER_CATEGORIES),
});
export type CreateRosterStateDefInput = z.infer<
  typeof CreateRosterStateDefInput
>;

export const UpdateRosterStateDefInput = z
  .object({
    rosterStateDefId: id,
    name: RosterStateName.optional(),
    color: HexColor.optional(),
    sortOrder: SortOrder.optional(),
    /** Refused once any roster entry uses the state (decision 7). */
    category: z.enum(ROSTER_CATEGORIES).optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'rosterStateDefId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdateRosterStateDefInput = z.infer<
  typeof UpdateRosterStateDefInput
>;

export const SetRosterStateInput = z.object({
  orgPersonId: id,
  productionId: id,
  /** `null` only closes the current entry. */
  rosterStateDefId: id.nullable(),
  /** Defaults to the command's instant. */
  at: IsoInstant.optional(),
});
export type SetRosterStateInput = z.infer<typeof SetRosterStateInput>;

export const SetRosterEventOverrideInput = z.object({
  orgPersonId: id,
  eventId: id,
  /** `null` removes the override. */
  category: z.enum(OVERRIDE_CATEGORIES).nullable(),
});
export type SetRosterEventOverrideInput = z.infer<
  typeof SetRosterEventOverrideInput
>;

export const SetRosterSectionOverrideInput = z.object({
  orgPersonId: id,
  productionId: id,
  /** `null` removes the override. */
  sectionId: id.nullable(),
});
export type SetRosterSectionOverrideInput = z.infer<
  typeof SetRosterSectionOverrideInput
>;
