// People and orgs (#30). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, so #41's seeding and #51's import commit can call several of them
// in one command.
export {
  createOrg,
  createOrgCommand,
  CreateOrgInput,
  DEFAULT_ORG_SETTINGS,
  updateOrg,
  updateOrgCommand,
  UpdateOrgInput,
  updateOrgSettings,
  updateOrgSettingsCommand,
  UpdateOrgSettingsInput,
} from './orgs.ts';
export {
  createOrgPerson,
  createOrgPersonCommand,
  CreateOrgPersonInput,
  updateOrgPerson,
  updateOrgPersonCommand,
  UpdateOrgPersonInput,
} from './org-persons.ts';
export { createPerson, createPersonCommand } from './persons.ts';
export { operatorOnly } from './policies.ts';

import {
  createOrgCommand,
  updateOrgCommand,
  updateOrgSettingsCommand,
} from './orgs.ts';
import {
  createOrgPersonCommand,
  updateOrgPersonCommand,
} from './org-persons.ts';
import { createPersonCommand } from './persons.ts';

export const peopleCommands = [
  createPersonCommand,
  createOrgCommand,
  updateOrgCommand,
  updateOrgSettingsCommand,
  createOrgPersonCommand,
  updateOrgPersonCommand,
] as const;
