// Shared profile-field plumbing for `person` and `org_person` rows.
import { Temporal } from '@tactus/clock';
import {
  PROFILE_FIELD_UNITS,
  SHARED_PROFILE_FIELDS,
  type PostalAddress,
  type ProfileFieldKey,
  type ProfileFields,
  type ProfileFieldsPatch,
} from '@tactus/domain';
import { sql } from 'drizzle-orm';
import type { CommandTx } from '../define.ts';
import type { HandlerContext } from '../context.ts';
import { CommandMisuseError } from '../errors.ts';

/** The profile columns as Drizzle rows hold them. */
export interface ProfileColumns {
  givenName: string;
  familyName: string | null;
  preferredName: string | null;
  pronouns: string | null;
  email: string | null;
  phone: string | null;
  address: PostalAddress | null;
  birthday: Temporal.PlainDate | null;
  bio: string | null;
}

/** A validated `ProfileFields` as columns; absent fields are NULL. */
export function profileColumns(fields: ProfileFields): ProfileColumns {
  return {
    givenName: fields.givenName,
    familyName: fields.familyName ?? null,
    preferredName: fields.preferredName ?? null,
    pronouns: fields.pronouns ?? null,
    email: fields.email ?? null,
    phone: fields.phone ?? null,
    address: fields.address ?? null,
    birthday:
      fields.birthday == null ? null : Temporal.PlainDate.from(fields.birthday),
    bio: fields.bio ?? null,
  };
}

function sameAddress(a: PostalAddress | null, b: PostalAddress | null) {
  if (a === null || b === null) return a === b;
  return (
    a.lines.length === b.lines.length &&
    a.lines.every((line, i) => line === b.lines[i]) &&
    (a.locality ?? null) === (b.locality ?? null) &&
    (a.region ?? null) === (b.region ?? null) &&
    (a.postalCode ?? null) === (b.postalCode ?? null) &&
    a.country === b.country
  );
}

// Sync supplies column values, while submitted patches carry ISO birthdays.
export function changedColumns(
  current: ProfileColumns,
  patch: ProfileFieldsPatch | Partial<ProfileColumns>,
): Partial<ProfileColumns> {
  const changes: Partial<ProfileColumns> = {};
  for (const key of Object.keys(PROFILE_FIELD_UNITS) as ProfileFieldKey[]) {
    if (!Object.hasOwn(patch, key)) continue;
    if (key === 'address') {
      const value = patch.address;
      if (value !== undefined && !sameAddress(current.address, value))
        changes.address = value;
    } else if (key === 'birthday') {
      const raw = patch.birthday;
      if (raw === undefined) continue;
      const value =
        typeof raw === 'string' ? Temporal.PlainDate.from(raw) : raw;
      if (
        value === null
          ? current.birthday !== null
          : !current.birthday?.equals(value)
      )
        changes.birthday = value;
    } else if (key === 'givenName') {
      if (
        patch.givenName !== undefined &&
        patch.givenName !== current.givenName
      )
        changes.givenName = patch.givenName;
    } else {
      const value = patch[key];
      if (value !== undefined && value !== current[key]) changes[key] = value;
    }
  }
  return changes;
}

/** Keep shared fields in canonical order and drop duplicates. */
export function orderedUnits(fields: Iterable<string>) {
  const set = new Set(fields);
  return SHARED_PROFILE_FIELDS.filter((field) => set.has(field));
}

/** A name edit counts once even if several parts changed. */
export function changedUnits(set: Partial<ProfileColumns>) {
  return orderedUnits(
    (Object.keys(set) as ProfileFieldKey[]).map(
      (key) => PROFILE_FIELD_UNITS[key],
    ),
  );
}

// Serialize reads of the link, sharing and override state with writes to the org's copy.
// Unlike a row lock this leaves no-op commands without an XID (invariant 41). Use at most
// 256 locks per org in a single seed or import transaction, as for RSVPs.
export async function lockOrgProfile(
  tx: CommandTx,
  orgId: string,
  orgPersonId: string,
) {
  const scope = `tactus.org_profile:${orgId.toLowerCase()}`;
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtext(${scope}::text), hashtext(${orgPersonId.toLowerCase()}::text) & 255)
  `);
}

/** The tenant of an org-scoped operation. */
export function tenantOf(ctx: HandlerContext): string {
  if (ctx.orgId === null) throw new CommandMisuseError('scope_needs_org');
  return ctx.orgId;
}
