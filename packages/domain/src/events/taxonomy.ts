// Group, position, and role events (#35). Payloads carry IDs, names as directoryText(), roles, field
// names, and instants; never a group expression.
import { z } from 'zod';
import {
  GROUP_FIELDS,
  GROUP_KINDS,
  ORG_ROLES,
  POSITION_FIELDS,
} from '../taxonomy.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const groupDefined = defineEvent('group.defined', {
  groupId: z.uuid(),
  name: directoryText(),
  kind: z.enum(GROUP_KINDS),
});

export const groupChanged = defineEvent('group.changed', {
  groupId: z.uuid(),
  changedFields: z.array(z.enum(GROUP_FIELDS)),
});

export const groupMemberAdded = defineEvent('group.member_added', {
  groupId: z.uuid(),
  orgPersonId: z.uuid(),
  at: z.iso.datetime(),
});

export const groupMemberRemoved = defineEvent('group.member_removed', {
  groupId: z.uuid(),
  orgPersonId: z.uuid(),
  at: z.iso.datetime(),
});

export const positionDefined = defineEvent('position.defined', {
  positionId: z.uuid(),
  name: directoryText(),
});

export const positionChanged = defineEvent('position.changed', {
  positionId: z.uuid(),
  changedFields: z.array(z.enum(POSITION_FIELDS)),
});

export const positionHolderStarted = defineEvent('position.holder_started', {
  positionId: z.uuid(),
  orgPersonId: z.uuid(),
  at: z.iso.datetime(),
});

export const positionHolderEnded = defineEvent('position.holder_ended', {
  positionId: z.uuid(),
  orgPersonId: z.uuid(),
  at: z.iso.datetime(),
});

export const roleAssignmentGranted = defineEvent('role_assignment.granted', {
  roleAssignmentId: z.uuid(),
  orgPersonId: z.uuid(),
  role: z.enum(ORG_ROLES),
  scopeGroupId: z.uuid().nullable(),
  productionId: z.uuid().nullable(),
  at: z.iso.datetime(),
});

export const roleAssignmentRevoked = defineEvent('role_assignment.revoked', {
  roleAssignmentId: z.uuid(),
  orgPersonId: z.uuid(),
  role: z.enum(ORG_ROLES),
  at: z.iso.datetime(),
});

export const taxonomyEvents = [
  groupDefined,
  groupChanged,
  groupMemberAdded,
  groupMemberRemoved,
  positionDefined,
  positionChanged,
  positionHolderStarted,
  positionHolderEnded,
  roleAssignmentGranted,
  roleAssignmentRevoked,
] as const;
