// People and orgs events (#30), and account linking and profile sync (#115). Payloads carry IDs and field names only, never profile values.
import { z } from 'zod';
import {
  ORG_PERSON_UPDATED_FIELDS,
  ORG_SETTING_FIELDS,
  ORG_UPDATABLE_FIELDS,
  POLICY_KINDS,
  SHARED_PROFILE_FIELDS,
} from '../people/index.ts';
import { defineEvent } from './define.ts';

export const orgCreated = defineEvent('org.created', { orgId: z.uuid() });
export const policyBindingSet = defineEvent('policy_binding.set', {
  policy: z.enum(POLICY_KINDS),
});
export const policyBindingCleared = defineEvent('policy_binding.cleared', {
  policy: z.enum(POLICY_KINDS),
});

export const orgUpdated = defineEvent('org.updated', {
  changed: z.array(z.enum(ORG_UPDATABLE_FIELDS)),
});

/** #58: the org moved from `evaluation` to `live`, one way only. */
export const orgWentLive = defineEvent('org.went_live', { orgId: z.uuid() });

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

const sharedFields = z.array(z.enum(SHARED_PROFILE_FIELDS));

/** #115: an account was linked to the OrgPerson, sharing these fields. */
export const orgPersonLinked = defineEvent('org_person.linked', {
  orgPersonId: z.uuid(),
  personId: z.uuid(),
  sharedFields,
});

/** #115: the linked person changed what they share with the org. */
export const orgPersonSharingChanged = defineEvent(
  'org_person.sharing_changed',
  {
    orgPersonId: z.uuid(),
    /** Newly shared; copied from the person unless overridden. */
    shared: sharedFields,
    /** No longer shared; the org keeps its last copy. */
    unshared: sharedFields,
  },
);

/** #115: these fields are no longer overridden by the org. */
export const orgPersonOverrideCleared = defineEvent(
  'org_person.override_cleared',
  { orgPersonId: z.uuid(), fields: sharedFields },
);

/** #115: the person's profile edit reached the org's copy of these fields. */
export const orgPersonProfileSynced = defineEvent('org_person.profile_synced', {
  orgPersonId: z.uuid(),
  changed: sharedFields,
});

/** #115: the OrgPerson lost its account; the org's copy stays. */
export const orgPersonUnlinked = defineEvent('org_person.unlinked', {
  orgPersonId: z.uuid(),
  reason: z.enum(['account_deleted']),
});

export const peopleEvents = [
  orgCreated,
  policyBindingSet,
  policyBindingCleared,
  orgUpdated,
  orgWentLive,
  orgSettingsUpdated,
  orgPersonCreated,
  orgPersonUpdated,
  orgPersonLinked,
  orgPersonSharingChanged,
  orgPersonOverrideCleared,
  orgPersonProfileSynced,
  orgPersonUnlinked,
] as const;
