// Only the review schemas are shared with the HTTP app. Mapping and writes
// remain in the worker.
import {
  CreateSeasonInput,
  EnsembleName,
  GroupName,
  HexColor,
  IsoDate,
  MondayRosterItem,
  PositionName,
  SectionAbbreviation,
  SectionName,
} from '@tactus/domain';
import { z } from 'zod';
import { PersonCandidate } from '../identity/model.ts';

// Must recur every year, including years with no February 29.
const start = z.strictObject({
  monthDay: z
    .string()
    .regex(/^\d\d-\d\d$/u)
    .refine((monthDay) => IsoDate.safeParse('2001-' + monthDay).success),
});
export const seasonStart = {
  kind: 'structure.season_start',
  proposal: start,
  value: start,
};
const season = CreateSeasonInput.strict().refine(
  (value) => value.startsOn <= value.endsOn,
  { error: 'Invalid season range' },
);
export const seasonReview = {
  kind: 'structure.season',
  proposal: season,
  value: season,
  valueSet: z.array(season).superRefine((values, ctx) => {
    const sorted = values
      .map((s, i) => ({ ...s, i }))
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn));
    const names = new Map<string, number>();
    for (const [index, current] of sorted.entries()) {
      const previous = sorted[index - 1];
      const sameName = names.get(current.name);
      function reject(i: number) {
        ctx.addIssue({
          code: 'custom',
          message: 'Conflicting seasons',
          path: [i],
        });
      }
      if (sameName !== undefined) {
        reject(sameName);
        reject(current.i);
      }
      names.set(current.name, current.i);
      if (previous && previous.endsOn >= current.startsOn) {
        reject(previous.i);
        reject(current.i);
      }
    }
  }),
};

// Already-linked accounts and continuous rosters can have no match review.
// Restrict this supplemental, read-only item to the same personal fields.
export const emailPreview = {
  kind: 'people.emails',
  proposal: PersonCandidate.pick({ displayName: true, emails: true }),
  value: z.literal('first'),
  readOnly: true,
};
export const peopleKinds = [seasonStart, seasonReview, emailPreview] as const;

const ensembleName = z.strictObject({ name: EnsembleName });
export const ensembleReview = {
  kind: 'structure.ensemble',
  proposal: ensembleName,
  value: ensembleName,
};
const section = z.strictObject({
  action: z.literal('section'),
  parent: SectionName.optional(),
  name: SectionName,
  abbreviation: SectionAbbreviation,
  color: HexColor,
});
export const voicePart = {
  kind: 'structure.voice_part',
  proposal: z.strictObject({
    label: z.string(),
    color: HexColor.nullable(),
    conflictingEdit: section.optional(),
    conflictingParent: SectionName.optional(),
    conflictingParts: z.array(z.string()).optional(),
  }),
  value: z.discriminatedUnion('action', [
    section,
    z.strictObject({ action: z.literal('none') }),
  ]),
};
export const disagreement = {
  kind: 'structure.section_disagreement',
  proposal: z.strictObject({
    displayName: z.string(),
    monday: z.string(),
    choirgenius: z.string(),
    season: z.string(),
  }),
  value: z.enum(['monday', 'choirgenius']),
};

export type SectionChoice = z.infer<typeof section>;
export const structureKinds = [
  ensembleReview,
  voicePart,
  disagreement,
] as const;

export const group = z.strictObject({
  action: z.literal('group'),
  name: GroupName,
});
const position = z.strictObject({
  action: z.literal('position'),
  name: PositionName,
});
const drop = z.strictObject({ action: z.literal('drop') });
const conflictingTarget = z
  .discriminatedUnion('action', [group, position])
  .optional();
export const cgLabel = {
  kind: 'taxonomy.cg_label',
  proposal: z.strictObject({
    name: z.string(),
    invalidName: z.literal(true).optional(),
    conflictingTarget,
  }),
  value: z.discriminatedUnion('action', [group, drop]),
};
export const cgSubgroup = { ...cgLabel, kind: 'taxonomy.cg_subgroup' };
export const flag = {
  kind: 'taxonomy.monday_flag',
  proposal: z.strictObject({
    flag: MondayRosterItem.shape.flags.keyof(),
    conflictingTarget,
  }),
  value: z.discriminatedUnion('action', [group, position, drop]),
};

export const taxonomyKinds = [cgLabel, cgSubgroup, flag] as const;
