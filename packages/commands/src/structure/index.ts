// Structure (#31): ensembles, sections, section assignments, and seasons. Each command's logic is
// also exported as a transaction-level operation, `(tx, ctx, input) => output`, so #51's import
// commit and #41's generator can call several of them in one command.
export {
  assignSection,
  assignSectionCommand,
  recordSectionHistory,
} from './assignments.ts';
export type { RecordSectionHistoryInput } from './assignments.ts';
export {
  createEnsemble,
  createEnsembleCommand,
  updateEnsemble,
  updateEnsembleCommand,
} from './ensembles.ts';
export {
  createSeason,
  createSeasonCommand,
  updateSeason,
  updateSeasonCommand,
} from './seasons.ts';
export {
  createSection,
  createSectionCommand,
  updateSection,
  updateSectionCommand,
} from './sections.ts';

import { assignSectionCommand } from './assignments.ts';
import { createEnsembleCommand, updateEnsembleCommand } from './ensembles.ts';
import { createSeasonCommand, updateSeasonCommand } from './seasons.ts';
import { createSectionCommand, updateSectionCommand } from './sections.ts';

export const structureCommands = [
  createEnsembleCommand,
  updateEnsembleCommand,
  createSectionCommand,
  updateSectionCommand,
  assignSectionCommand,
  createSeasonCommand,
  updateSeasonCommand,
] as const;
