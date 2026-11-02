// Shared profile-field plumbing for `person` and `org_person` rows.
import { Temporal } from '@tactus/clock';
import type {
  PostalAddress,
  ProfileFieldKey,
  ProfileFields,
  ProfileFieldsPatch,
} from '@tactus/domain';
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

const date = (value: string | null | undefined) =>
  value == null ? null : Temporal.PlainDate.from(value);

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
    birthday: date(fields.birthday),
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

function same<K extends ProfileFieldKey>(
  key: K,
  a: ProfileColumns[K],
  b: ProfileColumns[K],
): boolean {
  if (key === 'address') {
    return sameAddress(a as PostalAddress | null, b as PostalAddress | null);
  }
  if (key === 'birthday') {
    const [x, y] = [
      a as Temporal.PlainDate | null,
      b as Temporal.PlainDate | null,
    ];
    return x === null || y === null ? x === y : x.equals(y);
  }
  return a === b;
}

/** The columns `patch` actually changes in `current`, and their values. */
export function changedColumns(
  current: ProfileColumns,
  patch: ProfileFieldsPatch,
): Partial<ProfileColumns> {
  const changes: Partial<Record<ProfileFieldKey, unknown>> = {};
  for (const key of Object.keys(patch) as ProfileFieldKey[]) {
    const raw = patch[key];
    if (raw === undefined) continue;
    const value = key === 'birthday' ? date(raw as string | null) : raw;
    if (!same(key, current[key], value as never)) changes[key] = value;
  }
  return changes as Partial<ProfileColumns>;
}

/** The columns of `values` (column-typed, as rows hold them) that differ from `current`. */
export function differingColumns(
  current: ProfileColumns,
  values: Partial<ProfileColumns>,
): Partial<ProfileColumns> {
  const changes: Partial<Record<ProfileFieldKey, unknown>> = {};
  for (const key of Object.keys(values) as ProfileFieldKey[]) {
    const value = values[key];
    if (value === undefined) continue;
    if (!same(key, current[key], value as never)) changes[key] = value;
  }
  return changes as Partial<ProfileColumns>;
}

/** The tenant of an org-scoped operation. */
export function tenantOf(ctx: HandlerContext): string {
  if (ctx.orgId === null) throw new CommandMisuseError('scope_needs_org');
  return ctx.orgId;
}
