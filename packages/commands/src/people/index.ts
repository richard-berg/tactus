// People and orgs (#30), and account linking, profile sync, and account deletion (#115). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, so #41's seeding and #51's import commit can call several of them
// in one command.
export {
  goLive,
  goLiveCommand,
  GoLiveInput,
  makeGoLiveCommand,
} from './go-live.ts';
export type { GoLiveOptions } from './go-live.ts';
export { GO_LIVE_GATES } from './go-live-gates.ts';
export type { GoLiveGate } from './go-live-gates.ts';
export { requireEvaluation } from './lifecycle.ts';
export {
  createOrg,
  createOrgCommand,
  CreateOrgInput,
  DEFAULT_ORG_SETTINGS,
  lockLeaveSettings,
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
export { tenantOf } from './profile.ts';
export {
  setPolicyBinding,
  setPolicyBindingCommand,
  SetPolicyBindingInput,
  clearPolicyBinding,
  clearPolicyBindingCommand,
  ClearPolicyBindingInput,
  validatePolicyAudience,
} from './policy-binding.ts';
export {
  clearOverride,
  clearOverrideCommand,
  ClearOverrideInput,
  deletePerson,
  deletePersonCommand,
  DeletePersonInput,
  linkOrgPersonCommand,
  LinkOrgPersonInput,
  linkPerson,
  selfOnly,
  setSharing,
  setSharingCommand,
  SetSharingInput,
  updateProfile,
  updateProfileCommand,
  UpdateProfileInput,
} from './sync.ts';
export type { LinkPersonArgs } from './sync.ts';

import { goLiveCommand } from './go-live.ts';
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
import {
  setPolicyBindingCommand,
  clearPolicyBindingCommand,
} from './policy-binding.ts';
import {
  clearOverrideCommand,
  deletePersonCommand,
  linkOrgPersonCommand,
  setSharingCommand,
  updateProfileCommand,
} from './sync.ts';

export const peopleCommands = [
  createPersonCommand,
  createOrgCommand,
  updateOrgCommand,
  updateOrgSettingsCommand,
  goLiveCommand,
  createOrgPersonCommand,
  updateOrgPersonCommand,
  linkOrgPersonCommand,
  setSharingCommand,
  clearOverrideCommand,
  updateProfileCommand,
  deletePersonCommand,
  setPolicyBindingCommand,
  clearPolicyBindingCommand,
] as const;
