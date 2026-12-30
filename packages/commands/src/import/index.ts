import {
  startImportRunCommand,
  commitImportRunCommand,
  cancelImportRunCommand,
  setImportRunStatusCommand,
  recordImportProgressCommand,
  markImportFetchedCommand,
} from './runs.ts';
import {
  ensureImportProfileCommand,
  createImportSourceCommand,
  updateImportSourceCommand,
  setImportSourceSecretCommand,
  checkImportSourceCommand,
  deleteImportSourceCommand,
  recordImportSourceCheckCommand,
} from './sources.ts';
import {
  recordImportDecisionsCommand,
  resetImportDecisionsCommand,
} from './decisions.ts';
import type { CommandDefinition } from '../define.ts';
import { commitBatchCommand } from './commit-batch.ts';
import { recordMappingCommand } from './record-mapping.ts';
import { wipeForRunCommand } from './wipe-for-run.ts';

export { CommitBatchInput, commitBatchCommand } from './commit-batch.ts';

export type { CommitBatchResult } from './commit-batch.ts';

export {
  MappingReviewItem,
  RecordMappingInput,
  recordMappingCommand,
  validateMappingReviewItem,
} from './record-mapping.ts';

export { MappingGuard } from './mapping-guard.ts';
export { compileImportWriters } from './writer.ts';

export type {
  CompileImportWrite,
  CompiledImportWrite,
  EntityWriter,
  PlannedWrite,
} from './writer.ts';

export const importCommands: readonly CommandDefinition[] = [
  recordImportDecisionsCommand,
  resetImportDecisionsCommand,
  ensureImportProfileCommand,
  createImportSourceCommand,
  updateImportSourceCommand,
  setImportSourceSecretCommand,
  checkImportSourceCommand,
  deleteImportSourceCommand,
  recordImportSourceCheckCommand,
  startImportRunCommand,
  commitImportRunCommand,
  cancelImportRunCommand,
  setImportRunStatusCommand,
  recordImportProgressCommand,
  markImportFetchedCommand,
  recordMappingCommand,
  wipeForRunCommand,
  commitBatchCommand,
];

export { wipeForRunCommand };
export { recordImportDecisionsCommand, resetImportDecisionsCommand };

export {
  ensureImportProfileCommand,
  createImportSourceCommand,
  updateImportSourceCommand,
  setImportSourceSecretCommand,
  checkImportSourceCommand,
  deleteImportSourceCommand,
  recordImportSourceCheckCommand,
};

export {
  startImportRunCommand,
  commitImportRunCommand,
  cancelImportRunCommand,
  setImportRunStatusCommand,
  recordImportProgressCommand,
  markImportFetchedCommand,
};
export { sourceSecretMatches } from './sources.ts';
export type { ImportRegistry } from './registry.ts';

export { importRunRequiresWipe } from './runs.ts';
