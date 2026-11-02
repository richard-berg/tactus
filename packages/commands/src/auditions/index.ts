// Auditions (#36). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, for #51/#56's import commit, #121, and #41.
export {
  createAudition,
  createAuditionCommand,
  setAuditionStage,
  setAuditionStageCommand,
  updateAudition,
  updateAuditionCommand,
} from './auditions.ts';
export {
  createAuditionStageDef,
  createAuditionStageDefCommand,
  updateAuditionStageDef,
  updateAuditionStageDefCommand,
} from './stages.ts';

import {
  createAuditionCommand,
  setAuditionStageCommand,
  updateAuditionCommand,
} from './auditions.ts';
import {
  createAuditionStageDefCommand,
  updateAuditionStageDefCommand,
} from './stages.ts';

export const auditionCommands = [
  createAuditionStageDefCommand,
  updateAuditionStageDefCommand,
  createAuditionCommand,
  updateAuditionCommand,
  setAuditionStageCommand,
] as const;
