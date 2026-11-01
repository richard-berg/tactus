// Productions, event types, and events (#32). Each command's logic is also exported as a
// transaction-level operation, `(tx, ctx, input) => output`, so #51's import commit and #41's
// generator can call several of them in one command.
export {
  createEventType,
  createEventTypeCommand,
  updateEventType,
  updateEventTypeCommand,
} from './event-types.ts';
export {
  createEvent,
  createEventCommand,
  setEventStatus,
  setEventStatusCommand,
  updateEvent,
  updateEventCommand,
} from './events.ts';
export {
  createProduction,
  createProductionCommand,
  transitionProduction,
  transitionProductionCommand,
  updateProduction,
  updateProductionCommand,
} from './productions.ts';

import {
  createEventTypeCommand,
  updateEventTypeCommand,
} from './event-types.ts';
import {
  createEventCommand,
  setEventStatusCommand,
  updateEventCommand,
} from './events.ts';
import {
  createProductionCommand,
  transitionProductionCommand,
  updateProductionCommand,
} from './productions.ts';

export const scheduleCommands = [
  createEventTypeCommand,
  updateEventTypeCommand,
  createProductionCommand,
  updateProductionCommand,
  transitionProductionCommand,
  createEventCommand,
  updateEventCommand,
  setEventStatusCommand,
] as const;
