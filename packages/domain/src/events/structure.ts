// Structure events (#31). Payloads carry IDs, names as directoryText(), field names, instants, and
// dates.
import { z } from 'zod';
import {
  ENSEMBLE_FIELDS,
  SEASON_FIELDS,
  SECTION_FIELDS,
} from '../structure.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const ensembleDefined = defineEvent('ensemble.defined', {
  ensembleId: z.uuid(),
  name: directoryText(),
  isDefault: z.boolean(),
  /** The default this one replaced, if it did. */
  previousDefaultId: z.uuid().nullable(),
});

export const ensembleChanged = defineEvent('ensemble.changed', {
  ensembleId: z.uuid(),
  changedFields: z.array(z.enum(ENSEMBLE_FIELDS)),
  /** The default this one replaced, if it became the default. */
  previousDefaultId: z.uuid().nullable(),
});

export const sectionDefined = defineEvent('section.defined', {
  sectionId: z.uuid(),
  ensembleId: z.uuid(),
  name: directoryText(),
  parentSectionId: z.uuid().nullable(),
});

export const sectionChanged = defineEvent('section.changed', {
  sectionId: z.uuid(),
  changedFields: z.array(z.enum(SECTION_FIELDS)),
});

export const sectionAssigned = defineEvent('section.assigned', {
  orgPersonId: z.uuid(),
  ensembleId: z.uuid(),
  /** The section at `at` before the change, if any. */
  fromSectionId: z.uuid().nullable(),
  /** `null` when the assignment was only closed. */
  toSectionId: z.uuid().nullable(),
  at: z.iso.datetime(),
});

export const seasonDefined = defineEvent('season.defined', {
  seasonId: z.uuid(),
  name: directoryText(),
  startsOn: z.iso.date(),
  endsOn: z.iso.date(),
});

export const seasonChanged = defineEvent('season.changed', {
  seasonId: z.uuid(),
  changedFields: z.array(z.enum(SEASON_FIELDS)),
});

export const structureEvents = [
  ensembleDefined,
  ensembleChanged,
  sectionDefined,
  sectionChanged,
  sectionAssigned,
  seasonDefined,
  seasonChanged,
] as const;
