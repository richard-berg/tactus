// Every product command. Each area exports its commands from src/<area>/, and they're listed here,
// so the invariant-16 test and the structure test see them all.
import type { CommandDefinition } from './define.ts';
import { peopleCommands } from './people/index.ts';
import { structureCommands } from './structure/index.ts';

export const commands: readonly CommandDefinition[] = [
  ...(peopleCommands as readonly CommandDefinition[]),
  ...(structureCommands as readonly CommandDefinition[]),
];
