import {
  CreateAuditionStageDefInput,
  CustomFieldLabel,
  SeasonName,
} from '@tactus/domain';
import { z } from 'zod';

export const resultLabel = {
  kind: 'auditions.result_label',
  proposal: z.strictObject({
    label: z.string(),
    conflictingName: z.string().optional(),
  }),
  value: CreateAuditionStageDefInput.omit({ sortOrder: true }).strict(),
};

export const groupSeason = {
  kind: 'auditions.group_season',
  proposal: z.strictObject({
    groupTitle: z.string(),
    seasonNames: z.array(SeasonName),
    conflictingSeason: SeasonName.optional(),
  }),
  value: z.union([
    z.strictObject({ seasonName: SeasonName }),
    z.strictObject({ action: z.literal('skip') }),
  ]),
};

const field = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('field'), label: CustomFieldLabel }),
  z.strictObject({ action: z.literal('drop') }),
]);
const fields = z.strictObject({ website: field, heard_about: field });
export const customFields = {
  kind: 'auditions.custom_fields',
  proposal: fields,
  value: fields,
};

export const auditionReviews = [resultLabel, groupSeason, customFields];
