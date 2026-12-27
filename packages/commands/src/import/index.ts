import type { CommandDefinition } from '../define.ts';
import { commitBatchCommand } from './commit-batch.ts';
import { recordMappingCommand } from './record-mapping.ts';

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
  recordMappingCommand,
  commitBatchCommand,
];
