// Auditions (domain model §6, #36): org-named audition stages that map to fixed categories, and one
// audition per person, ensemble, and season. Value lists and the commands' input contracts;
// @tactus/db mirrors the list in a check constraint. `auditionNotes` is `sensitive` (ADR-017), named
// for its column so key redaction catches it. Every error message here is fixed text that never
// quotes the input.
import { z } from 'zod';
import { IsoInstant } from './structure.ts';

export const AUDITION_CATEGORIES = [
  'inquiry',
  'scheduled',
  'auditioned',
  'accepted',
  'waitlisted',
  'declined',
  'withdrawn',
] as const;
export type AuditionCategory = (typeof AUDITION_CATEGORIES)[number];

/** The `audition_stage_def` columns `.update` may change, as `.changed` names them. */
export const AUDITION_STAGE_DEF_FIELDS = [
  'name',
  'sort_order',
  'category',
] as const;
export type AuditionStageDefField = (typeof AUDITION_STAGE_DEF_FIELDS)[number];

/** The `audition` columns `audition.update` may change, as `audition.changed` names them. */
export const AUDITION_FIELDS = [
  'section_id',
  'inquired_at',
  'scheduled_at',
  'audition_notes',
] as const;
export type AuditionField = (typeof AUDITION_FIELDS)[number];

const id = z.uuid({ error: 'Invalid ID' });

export const AuditionStageName = z
  .string({ error: 'Invalid name' })
  .trim()
  .min(1, { error: 'Invalid name' })
  .max(60, { error: 'Invalid name' });

const SortOrder = z.int({ error: 'Invalid sort order' }).min(0).max(100_000);

/** `sensitive`: an admin's private notes on the audition. */
const AuditionNotes = z
  .string({ error: 'Invalid notes' })
  .max(10_000, { error: 'Invalid notes' });

export const CreateAuditionStageDefInput = z.object({
  name: AuditionStageName,
  /** Defaults to one past the last. */
  sortOrder: SortOrder.optional(),
  category: z.enum(AUDITION_CATEGORIES),
});
export type CreateAuditionStageDefInput = z.infer<
  typeof CreateAuditionStageDefInput
>;

export const UpdateAuditionStageDefInput = z
  .object({
    auditionStageDefId: id,
    name: AuditionStageName.optional(),
    sortOrder: SortOrder.optional(),
    /** Refused once any audition uses the stage (decision 4). */
    category: z.enum(AUDITION_CATEGORIES).optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'auditionStageDefId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdateAuditionStageDefInput = z.infer<
  typeof UpdateAuditionStageDefInput
>;

export const CreateAuditionInput = z.object({
  orgPersonId: id,
  ensembleId: id,
  seasonId: id,
  auditionStageDefId: id,
  /** The voice part auditioned for, in the audition's ensemble. */
  sectionId: id.optional(),
  inquiredAt: IsoInstant.optional(),
  scheduledAt: IsoInstant.optional(),
  auditionNotes: AuditionNotes.optional(),
});
export type CreateAuditionInput = z.infer<typeof CreateAuditionInput>;

export const UpdateAuditionInput = z
  .object({
    auditionId: id,
    /** `null` clears it, here and below. */
    sectionId: id.nullable().optional(),
    inquiredAt: IsoInstant.nullable().optional(),
    scheduledAt: IsoInstant.nullable().optional(),
    auditionNotes: AuditionNotes.nullable().optional(),
  })
  .refine(
    (value) =>
      Object.entries(value).some(
        ([key, v]) => key !== 'auditionId' && v !== undefined,
      ),
    { error: 'Expected at least one field' },
  );
export type UpdateAuditionInput = z.infer<typeof UpdateAuditionInput>;

export const SetAuditionStageInput = z.object({
  auditionId: id,
  auditionStageDefId: id,
});
export type SetAuditionStageInput = z.infer<typeof SetAuditionStageInput>;
