// Groups, positions, and role assignments (#35). Each command's logic is also exported as a
// transaction-level operation, `(tx, ctx, input) => output`, so #51's import commit, #41's generator,
// and #121 can call several of them in one command. `recordGroupMembershipHistory()` and
// `recordPositionHolderHistory()` are operations with no command, for imported seasons.
export {
  addGroupMember,
  addGroupMemberCommand,
  createGroup,
  createGroupCommand,
  recordGroupMembershipHistory,
  removeGroupMember,
  removeGroupMemberCommand,
  updateGroup,
  updateGroupCommand,
} from './groups.ts';
export type { RecordGroupMembershipHistoryInput } from './groups.ts';
export {
  addPositionHolder,
  addPositionHolderCommand,
  createPosition,
  createPositionCommand,
  endPositionHolder,
  endPositionHolderCommand,
  recordPositionHolderHistory,
  updatePosition,
  updatePositionCommand,
} from './positions.ts';
export type { RecordPositionHolderHistoryInput } from './positions.ts';
export {
  grantRole,
  grantRoleCommand,
  revokeRole,
  revokeRoleCommand,
} from './roles.ts';

import {
  addGroupMemberCommand,
  createGroupCommand,
  removeGroupMemberCommand,
  updateGroupCommand,
} from './groups.ts';
import {
  addPositionHolderCommand,
  createPositionCommand,
  endPositionHolderCommand,
  updatePositionCommand,
} from './positions.ts';
import { grantRoleCommand, revokeRoleCommand } from './roles.ts';

export const taxonomyCommands = [
  createGroupCommand,
  updateGroupCommand,
  addGroupMemberCommand,
  removeGroupMemberCommand,
  createPositionCommand,
  updatePositionCommand,
  addPositionHolderCommand,
  endPositionHolderCommand,
  grantRoleCommand,
  revokeRoleCommand,
] as const;
