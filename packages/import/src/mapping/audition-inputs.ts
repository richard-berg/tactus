import {
  CreateAuditionInput,
  MAX_CUSTOM_TEXT_LENGTH,
  ProfileFields,
} from '@tactus/domain';
import { z } from 'zod';

// JSON can carry NUL and unpaired surrogates. PostgreSQL text and jsonb
// cannot preserve them. Check review answers and selected import values.
export function storableText(value: string | undefined) {
  return value === undefined || (value.isWellFormed() && !value.includes('\0'));
}

// Preview validates the selected values before publishing a plan. Commit
// checks those same values again and resolves the references in its batch.
const referenceFields = {
  orgPersonId: true,
  ensembleId: true,
  seasonId: true,
  auditionStageDefId: true,
  sectionId: true,
} as const;
export const auditionRefs = CreateAuditionInput.pick(referenceFields).strict();
export const auditionInput = CreateAuditionInput.omit(referenceFields)
  .strict()
  .refine(({ auditionNotes }) => storableText(auditionNotes));

const text = z
  .string()
  .min(1)
  .max(MAX_CUSTOM_TEXT_LENGTH)
  .refine(storableText)
  .optional();
export const applicantProfileInput = z.strictObject({
  bio: ProfileFields.shape.bio.refine(storableText),
  custom: z.strictObject({ website: text, heard_about: text }),
});
