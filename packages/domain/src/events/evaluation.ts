import { z } from 'zod';
import { defineEvent } from './define.ts';

export const mailAllowlistEntryAdded = defineEvent(
  'mail_allowlist_entry.added',
  { entryId: z.uuid() },
);
export const mailAllowlistEntryRemoved = defineEvent(
  'mail_allowlist_entry.removed',
  { entryId: z.uuid() },
);

export const scheduledRunReplayed = defineEvent('scheduled_run.replayed', {
  targetKind: z.enum(['report_schedule', 'reminder_rule']),
  targetId: z.uuid(),
  asOf: z.iso.datetime(),
  capturedCount: z.int().nonnegative(),
});

export const evaluationEvents = [
  scheduledRunReplayed,
  mailAllowlistEntryAdded,
  mailAllowlistEntryRemoved,
] as const;
