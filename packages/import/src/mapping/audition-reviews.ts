import {
  CreateAuditionStageDefInput,
  CustomFieldLabel,
  SeasonName,
} from '@tactus/domain';
import { z } from 'zod';
import { storableText } from './audition-inputs.ts';

const text = z.string().refine(storableText);
const seasonName = SeasonName.refine(storableText);

export const resultLabel = {
  kind: 'auditions.result_label',
  proposal: z.strictObject({
    label: text,
    conflictingName: text.optional(),
  }),
  value: CreateAuditionStageDefInput.omit({ sortOrder: true })
    .strict()
    .refine(({ name }) => storableText(name)),
};

export const groupSeason = {
  kind: 'auditions.group_season',
  proposal: z.strictObject({
    groupTitle: text,
    seasonNames: z.array(seasonName),
    conflictingSeason: seasonName.optional(),
  }),
  value: z.union([
    z.strictObject({ seasonName }),
    z.strictObject({ action: z.literal('skip') }),
  ]),
};

const field = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('field'),
    label: CustomFieldLabel.refine(storableText),
  }),
  z.strictObject({ action: z.literal('drop') }),
]);
const fields = z.strictObject({ website: field, heard_about: field });
export const customFields = {
  kind: 'auditions.custom_fields',
  proposal: fields,
  value: fields,
};

export const auditionReviews = [resultLabel, groupSeason, customFields];
