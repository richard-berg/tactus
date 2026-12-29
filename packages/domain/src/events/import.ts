import {
  CONNECTION_STATUSES,
  CONNECTOR_KINDS,
  IMPORT_ERROR_CODES,
  IMPORT_RUN_MODES,
  IMPORT_RUN_STATUSES,
  PROFILE_PRESETS,
} from '../import.ts';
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

const source = { sourceId: z.uuid() };
const run = { runId: z.uuid() };
export const importProfileSaved = defineEvent('import.profile_saved', {
  profileId: z.uuid(),
  preset: z.enum(PROFILE_PRESETS),
});
export const importSourceCreated = defineEvent('import.source_created', {
  ...source,
  connector: z.enum(CONNECTOR_KINDS),
});
export const importSourceUpdated = defineEvent('import.source_updated', source);
export const importSourceDeleted = defineEvent('import.source_deleted', source);
export const importSourceCredentialsSet = defineEvent(
  'import.source_credentials_set',
  source,
);
export const importSourceCheckRequested = defineEvent(
  'import.source_check_requested',
  source,
);
export const importSourceChecked = defineEvent('import.source_checked', {
  ...source,
  status: z.enum(CONNECTION_STATUSES),
});
export const importSourceFetched = defineEvent('import.source_fetched', {
  uploadId: z.uuid().optional(),
  ...source,
  ...run,
});
export const importRunStarted = defineEvent('import.run_started', {
  ...run,
  mode: z.enum(IMPORT_RUN_MODES),
  wipe: z.boolean().optional(),
});
export const importOrgWiped = defineEvent('import.org_wiped', {
  ...run,
  purgedTables: z.int(),
  rowsDeleted: z.int(),
  eventsDeleted: z.int(),
  auditDeleted: z.int(),
  anchors: z.int(),
});
export const importDecisionsRecorded = defineEvent(
  'import.decisions_recorded',
  { ...run, count: z.int() },
);
export const importRunStatusChanged = defineEvent('import.run_status_changed', {
  ...run,
  from: z.enum(IMPORT_RUN_STATUSES),
  to: z.enum(IMPORT_RUN_STATUSES),
  errorCode: z.enum(IMPORT_ERROR_CODES).optional(),
});
export const importEvents = [
  importProfileSaved,
  importSourceCreated,
  importSourceUpdated,
  importSourceDeleted,
  importSourceCredentialsSet,
  importSourceCheckRequested,
  importSourceChecked,
  importSourceFetched,
  importRunStarted,
  importOrgWiped,
  importDecisionsRecorded,
  importRunStatusChanged,
  importBatchCommitted,
  importMappingRecorded,
] as const;
