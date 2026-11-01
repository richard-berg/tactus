// People and orgs events (#30). Payloads carry IDs and field names only, never profile values.
import { z } from 'zod';
import {
  ORG_PERSON_UPDATED_FIELDS,
  ORG_SETTING_FIELDS,
  ORG_UPDATABLE_FIELDS,
} from '../people/index.ts';
import { defineEvent } from './define.ts';

export const orgCreated = defineEvent('org.created', { orgId: z.uuid() });

export const orgUpdated = defineEvent('org.updated', {
  changed: z.array(z.enum(ORG_UPDATABLE_FIELDS)),
});

export const orgSettingsUpdated = defineEvent('org_settings.updated', {
  changed: z.array(z.enum(ORG_SETTING_FIELDS)),
});

export const orgPersonCreated = defineEvent('org_person.created', {
  orgPersonId: z.uuid(),
});

export const orgPersonUpdated = defineEvent('org_person.updated', {
  orgPersonId: z.uuid(),
  /** `custom` when any custom value changed, never which keys or values. */
  changed: z.array(z.enum(ORG_PERSON_UPDATED_FIELDS)),
});

export const peopleEvents = [
  orgCreated,
  orgUpdated,
  orgSettingsUpdated,
  orgPersonCreated,
  orgPersonUpdated,
] as const;
