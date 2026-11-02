// Audition events (#36). Payloads carry IDs, stage names as directoryText(), categories, and field
// names; the stage, voice part, and dates are `directory` (decision 3). No payload has a notes field:
// `audition_notes` is `sensitive`, so `audition.changed` may name the column but never carries it.
import { z } from 'zod';
import {
  AUDITION_CATEGORIES,
  AUDITION_FIELDS,
  AUDITION_STAGE_DEF_FIELDS,
} from '../auditions.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const auditionStageDefDefined = defineEvent(
  'audition_stage_def.defined',
  {
    auditionStageDefId: z.uuid(),
    name: directoryText(),
    category: z.enum(AUDITION_CATEGORIES),
  },
);

export const auditionStageDefChanged = defineEvent(
  'audition_stage_def.changed',
  {
    auditionStageDefId: z.uuid(),
    changedFields: z.array(z.enum(AUDITION_STAGE_DEF_FIELDS)),
  },
);

const stage = z.object({
  auditionStageDefId: z.uuid(),
  category: z.enum(AUDITION_CATEGORIES),
});

export const auditionCreated = defineEvent('audition.created', {
  auditionId: z.uuid(),
  orgPersonId: z.uuid(),
  ensembleId: z.uuid(),
  seasonId: z.uuid(),
  sectionId: z.uuid().nullable(),
  stage,
});

export const auditionChanged = defineEvent('audition.changed', {
  auditionId: z.uuid(),
  changedFields: z.array(z.enum(AUDITION_FIELDS)),
});

export const auditionStageChanged = defineEvent('audition.stage_changed', {
  auditionId: z.uuid(),
  orgPersonId: z.uuid(),
  from: stage,
  to: stage,
});

export const auditionEvents = [
  auditionStageDefDefined,
  auditionStageDefChanged,
  auditionCreated,
  auditionChanged,
  auditionStageChanged,
] as const;
