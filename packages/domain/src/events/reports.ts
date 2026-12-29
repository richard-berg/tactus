import { z } from 'zod';
import { PIPELINE_PRESET_KEYS } from '../reports/pipeline.ts';
import { defineEvent } from './define.ts';

export const pipelinePresetsInstalled = defineEvent(
  'pipeline.presets_installed',
  {
    keys: z.array(z.enum(PIPELINE_PRESET_KEYS)),
    groupIds: z.array(z.uuid()),
  },
);
export const pipelineSectionsChanged = defineEvent(
  'pipeline.sections_changed',
  { groupIds: z.array(z.uuid()) },
);
export const reportEvents = [
  pipelinePresetsInstalled,
  pipelineSectionsChanged,
] as const;
