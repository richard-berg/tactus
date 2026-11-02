// Roster events (#33). Payloads carry IDs, names as directoryText(), categories, field names, and
// instants. `roster_entry.state_changed` is ADR-022's `RosterStateChanged`; the public webhook name
// (`roster_state.changed`, ADR-028) is the webhook task's mapping. The source is the envelope's.
import { z } from 'zod';
import {
  OVERRIDE_CATEGORIES,
  ROSTER_CATEGORIES,
  ROSTER_STATE_DEF_FIELDS,
} from '../rosters.ts';
import { defineEvent } from './define.ts';
import { directoryText } from './payload.ts';

export const rosterStateDefDefined = defineEvent('roster_state_def.defined', {
  rosterStateDefId: z.uuid(),
  name: directoryText(),
  category: z.enum(ROSTER_CATEGORIES),
});

export const rosterStateDefChanged = defineEvent('roster_state_def.changed', {
  rosterStateDefId: z.uuid(),
  changedFields: z.array(z.enum(ROSTER_STATE_DEF_FIELDS)),
});

const rosterState = z.object({
  rosterStateDefId: z.uuid(),
  category: z.enum(ROSTER_CATEGORIES),
});

export const rosterEntryStateChanged = defineEvent(
  'roster_entry.state_changed',
  {
    orgPersonId: z.uuid(),
    productionId: z.uuid(),
    /** The state at `at` before the change, if any. */
    from: rosterState.nullable(),
    /** `null` when the entry was only closed. */
    to: rosterState.nullable(),
    at: z.iso.datetime(),
  },
);

export const rosterEventOverrideChanged = defineEvent(
  'roster_event_override.changed',
  {
    orgPersonId: z.uuid(),
    eventId: z.uuid(),
    productionId: z.uuid(),
    /** `null` when there was no override. */
    from: z.enum(OVERRIDE_CATEGORIES).nullable(),
    /** `null` when the override was removed. */
    to: z.enum(OVERRIDE_CATEGORIES).nullable(),
  },
);

export const productionSectionOverrideChanged = defineEvent(
  'production_section_override.changed',
  {
    orgPersonId: z.uuid(),
    productionId: z.uuid(),
    fromSectionId: z.uuid().nullable(),
    toSectionId: z.uuid().nullable(),
  },
);

export const rosterEvents = [
  rosterStateDefDefined,
  rosterStateDefChanged,
  rosterEntryStateChanged,
  rosterEventOverrideChanged,
  productionSectionOverrideChanged,
] as const;
