// Every product command. Each area exports its commands from src/<area>/, and they're listed here,
// so the invariant-16 test and the structure test see them all.
import type { CommandDefinition } from './define.ts';
import { attendanceCommands } from './attendance/index.ts';
import { audienceCommands } from './audience/index.ts';
import { auditionCommands } from './auditions/index.ts';
import { customFieldCommands } from './custom-fields/index.ts';
import { evaluationCommands } from './evaluation/index.ts';
import { importCommands } from './import/index.ts';
import { leaveCommands } from './leave/index.ts';
import { notifyCommands } from './notify/index.ts';
import { peopleCommands } from './people/index.ts';
import { rateLimitCommands } from './rate-limit/index.ts';
import { reportCommands } from './reports/index.ts';
import { rosterCommands } from './rosters/index.ts';
import { scheduleCommands } from './schedule/index.ts';
import { structureCommands } from './structure/index.ts';
import { taxonomyCommands } from './taxonomy/index.ts';

export const commands: readonly CommandDefinition[] = [
  ...(peopleCommands as readonly CommandDefinition[]),
  ...(structureCommands as readonly CommandDefinition[]),
  ...(customFieldCommands as readonly CommandDefinition[]),
  ...(scheduleCommands as readonly CommandDefinition[]),
  ...(taxonomyCommands as readonly CommandDefinition[]),
  ...(attendanceCommands as readonly CommandDefinition[]),
  ...rateLimitCommands,
  ...evaluationCommands,
  ...reportCommands,
  ...(rosterCommands as readonly CommandDefinition[]),
  ...(auditionCommands as readonly CommandDefinition[]),
  ...importCommands,
  ...(leaveCommands as readonly CommandDefinition[]),
  ...(notifyCommands as readonly CommandDefinition[]),
  ...(audienceCommands as readonly CommandDefinition[]),
];
