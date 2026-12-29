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

export const evaluationEvents = [
  mailAllowlistEntryAdded,
  mailAllowlistEntryRemoved,
] as const;
