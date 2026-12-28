// People and orgs (domain model §1, #30): value lists and input contracts. @tactus/db imports the
// lists for its check constraints. Every error message here is fixed text that never quotes the
// input, so a rejected email or phone number can't reach a log through a validation error.
import { Temporal } from '@tactus/clock';
import { z } from 'zod';

/** An org's lifecycle (ADR-024). Only `evaluation` → `live` (#58). */
export const ORG_STATUSES = ['evaluation', 'live'] as const;
export type OrgStatus = (typeof ORG_STATUSES)[number];

/** ADR-008: a single US region for now. */
export const HOME_REGIONS = ['us'] as const;
export type HomeRegion = (typeof HOME_REGIONS)[number];

export const ABSENCE_ROUNDING = ['none', 'floor'] as const;
export type AbsenceRounding = (typeof ABSENCE_ROUNDING)[number];

/** Shareable profile fields. 'name' covers the given, family, and preferred name together. */
export const SHARED_PROFILE_FIELDS = [
  'name',
  'pronouns',
  'email',
  'phone',
  'address',
  'birthday',
  'bio',
] as const;
export type SharedProfileField = (typeof SHARED_PROFILE_FIELDS)[number];

/** What `org_person.updated` names: the shareable fields that changed, and `custom` (never its keys). */
export const ORG_PERSON_UPDATED_FIELDS = [
  ...SHARED_PROFILE_FIELDS,
  'custom',
] as const;
export type OrgPersonUpdatedField = (typeof ORG_PERSON_UPDATED_FIELDS)[number];

/** The `org` columns `org.update` may change, as `org.updated` names them. */
export const ORG_UPDATABLE_FIELDS = ['name', 'time_zone', 'locale'] as const;
export type OrgUpdatableField = (typeof ORG_UPDATABLE_FIELDS)[number];

/** The `org_settings` columns, as `org_settings.updated` names them. */
export const ORG_SETTING_FIELDS = [
  'rsvp_partial_enabled',
  'rsvp_virtual_enabled',
  'leave_approval_required',
  'absence_rounding',
  /** The position members' "Get help" reaches (#35). */
  'help_position_id',
  /** The org's leave attendance value, an `excused` one (#117). */
  'leave_attendance_value_id',
] as const;
export type OrgSettingField = (typeof ORG_SETTING_FIELDS)[number];

/** Lower-case letters, digits, and single hyphens; 3–40 characters; starts and ends alphanumeric. */
export const OrgSlug = z
  .string({ error: 'Expected an org slug' })
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, {
    error: 'Invalid org slug',
  })
  .refine((slug) => !slug.includes('--'), { error: 'Invalid org slug' });

/** Temporal also accepts offsets such as `+05:00` as zone IDs; an org's zone must be a named one. */
const OFFSET_LIKE = /^[-+\u2212]/;

function isIanaZone(id: string): boolean {
  if (id.length === 0 || id.length > 64 || OFFSET_LIKE.test(id)) return false;
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(id);
    return true;
  } catch {
    return false;
  }
}

/** An IANA time zone ID that Temporal accepts, such as `America/New_York` or `UTC`; never an offset. */
export const IanaTimeZone = z
  .string({ error: 'Expected a time zone' })
  .refine(isIanaZone, { error: 'Invalid time zone' });

function canonicalLocale(tag: string): string | undefined {
  if (tag.length === 0 || tag.length > 64) return undefined;
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

/** A BCP 47 tag that `Intl.getCanonicalLocales()` accepts, in canonical form (`EN-us` → `en-US`). */
export const LocaleTag = z
  .string({ error: 'Expected a locale' })
  .refine((tag) => canonicalLocale(tag) !== undefined, {
    error: 'Invalid locale',
  })
  .transform((tag) => canonicalLocale(tag) ?? tag);

const text = (max: number, error: string) =>
  z.string({ error }).trim().max(max, { error });

export const PostalAddress = z.object({
  lines: z
    .array(
      text(200, 'Invalid address line').min(1, {
        error: 'Invalid address line',
      }),
      { error: 'Expected address lines' },
    )
    .min(1, { error: 'Expected 1 to 4 address lines' })
    .max(4, { error: 'Expected 1 to 4 address lines' }),
  locality: text(100, 'Invalid locality').optional(),
  region: text(100, 'Invalid region').optional(),
  postalCode: text(20, 'Invalid postal code').optional(),
  /** ISO 3166-1 alpha-2, upper case. */
  country: z
    .string({ error: 'Expected a country code' })
    .regex(/^[A-Z]{2}$/, { error: 'Invalid country code' }),
});
export type PostalAddress = z.infer<typeof PostalAddress>;

function isPlainDate(value: string): boolean {
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

const profileShape = {
  givenName: text(100, 'Invalid given name').min(1, {
    error: 'Invalid given name',
  }),
  familyName: text(100, 'Invalid family name'),
  preferredName: text(100, 'Invalid preferred name'),
  pronouns: text(40, 'Invalid pronouns'),
  /** Check the trimmed address before case folding can turn Unicode into ASCII. */
  email: z
    .string({ error: 'Invalid email' })
    .trim()
    .max(254, { error: 'Invalid email' })
    .pipe(
      z
        .email({
          error:
            'Enter a valid email address using ASCII characters only. Internationalized email addresses are not supported.',
        })
        .toLowerCase(),
    ),
  /** Digits, spaces, and `+ ( ) - .`, with at least one digit. */
  phone: z
    .string({ error: 'Invalid phone' })
    .trim()
    .max(40, { error: 'Invalid phone' })
    .regex(/^[0-9 +().-]*[0-9][0-9 +().-]*$/, { error: 'Invalid phone' }),
  address: PostalAddress,
  /** An ISO date, `YYYY-MM-DD`. */
  birthday: z.iso
    .date({ error: 'Invalid birthday' })
    .refine(isPlainDate, { error: 'Invalid birthday' }),
  bio: text(2000, 'Invalid bio'),
};

/** A shared profile: a Person's, or an org's copy of it on an OrgPerson. Only `givenName` is required. */
export const ProfileFields = z.object({
  givenName: profileShape.givenName,
  familyName: profileShape.familyName.optional(),
  preferredName: profileShape.preferredName.optional(),
  pronouns: profileShape.pronouns.optional(),
  email: profileShape.email.optional(),
  phone: profileShape.phone.optional(),
  address: profileShape.address.optional(),
  birthday: profileShape.birthday.optional(),
  bio: profileShape.bio.optional(),
});
export type ProfileFields = z.infer<typeof ProfileFields>;

/** Use the profile from the relevant context (person or org person). */
export function displayName(profile: {
  givenName: string;
  preferredName?: string | null | undefined;
  familyName?: string | null | undefined;
}): string {
  const { preferredName, givenName, familyName } = profile;
  if (preferredName?.trim()) return preferredName.trim();
  return [givenName.trim(), familyName?.trim()].filter(Boolean).join(' ');
}

/**
 * A partial update of `ProfileFields`, with at least one field. An optional field may be `null`,
 * which clears it; `givenName` can't be cleared.
 */
export const ProfileFieldsPatch = z
  .object({
    givenName: profileShape.givenName.optional(),
    familyName: profileShape.familyName.nullable().optional(),
    preferredName: profileShape.preferredName.nullable().optional(),
    pronouns: profileShape.pronouns.nullable().optional(),
    email: profileShape.email.nullable().optional(),
    phone: profileShape.phone.nullable().optional(),
    address: profileShape.address.nullable().optional(),
    birthday: profileShape.birthday.nullable().optional(),
    bio: profileShape.bio.nullable().optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    error: 'Expected at least one field',
  });
export type ProfileFieldsPatch = z.infer<typeof ProfileFieldsPatch>;

/** The keys of `ProfileFields`. */
export type ProfileFieldKey = keyof ProfileFields;

/** Which shareable unit each profile field belongs to. */
export const PROFILE_FIELD_UNITS: Readonly<
  Record<ProfileFieldKey, SharedProfileField>
> = {
  givenName: 'name',
  familyName: 'name',
  preferredName: 'name',
  pronouns: 'pronouns',
  email: 'email',
  phone: 'phone',
  address: 'address',
  birthday: 'birthday',
  bio: 'bio',
};
export * from './policies.ts';
