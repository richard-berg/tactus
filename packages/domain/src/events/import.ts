import { z } from 'zod';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

/** Report only the run and counts. Imported records stay in the snapshot. */
export const importBatchCommitted = defineEvent('import.batch_committed', {
  runId: z.uuid(),
  stage: directoryText(),
  created: z.int(),
  updated: z.int(),
  unchanged: z.int(),
});

export const importMappingRecorded = defineEvent('import.mapping_recorded', {
  runId: z.uuid(),
  pending: z.int(),
  decided: z.int(),
  defaulted: z.int(),
});
export const importEvents = [
  importBatchCommitted,
  importMappingRecorded,
] as const;
