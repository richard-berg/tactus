// Expression group events (#40). Payloads carry IDs and enums only: never the expression.
import { z } from 'zod';
import { GROUP_KINDS } from '../taxonomy.ts';
import { defineEvent } from './define.ts';

/** `group.set_expression` changed a group's expression or kind; `kind` is the new one. */
export const groupExpressionChanged = defineEvent('group.expression_changed', {
  groupId: z.uuid(),
  kind: z.enum(GROUP_KINDS),
});

/** A refresh changed an expression group's materialized members. */
export const audienceMembershipChanged = defineEvent(
  'audience.membership_changed',
  {
    groupId: z.uuid(),
    added: z.array(z.uuid()),
    removed: z.array(z.uuid()),
  },
);

export const audienceEvents = [
  groupExpressionChanged,
  audienceMembershipChanged,
] as const;
