// Rosters (#33). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, for #51's import commit, #121, and #41. `recordRosterHistory()` is an
// operation with no command. The lookups run the @tactus/db builders for one person.
export {
  recordRosterHistory,
  setRosterState,
  setRosterStateCommand,
} from './entries.ts';
export type { RecordRosterHistoryInput } from './entries.ts';
export { getEffectiveRosterStatus, getEffectiveSection } from './lookups.ts';
export type { EffectiveRosterStatus, EffectiveSection } from './lookups.ts';
export {
  setRosterEventOverride,
  setRosterEventOverrideCommand,
  setRosterSectionOverride,
  setRosterSectionOverrideCommand,
} from './overrides.ts';
export {
  createRosterStateDef,
  createRosterStateDefCommand,
  updateRosterStateDef,
  updateRosterStateDefCommand,
} from './states.ts';

import { setRosterStateCommand } from './entries.ts';
import {
  setRosterEventOverrideCommand,
  setRosterSectionOverrideCommand,
} from './overrides.ts';
import {
  createRosterStateDefCommand,
  updateRosterStateDefCommand,
} from './states.ts';

export const rosterCommands = [
  createRosterStateDefCommand,
  updateRosterStateDefCommand,
  setRosterStateCommand,
  setRosterEventOverrideCommand,
  setRosterSectionOverrideCommand,
] as const;
