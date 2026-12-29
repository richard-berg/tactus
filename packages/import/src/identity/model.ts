import {
  ExternalKey,
  ImportIdentityPreview,
  ImportUnmatched,
  IsoDate,
  ProfileFields,
} from '@tactus/domain';
import { z } from 'zod';
import { importIdentityKey } from '@tactus/domain/import-wizard';
import { ImportError } from '../framework/import-error.ts';

export const PersonCandidate = ImportIdentityPreview.extend({
  key: ExternalKey,
  exclusiveGroup: z.string().optional(),
  continuityGroup: z.string().optional(),
  givenName: z.string().optional(),
  familyName: z.string().optional(),
  precedence: z.number().int(),
  /** Contact precedence can differ from the preferred source for names. */
  emailPrecedence: z.int().optional(),
  /** On equal contact precedence, prefer a more recent dated row. */
  contactDate: IsoDate.optional(),
});
export type PersonCandidate = z.infer<typeof PersonCandidate>;

export interface IdentityCluster {
  clusterId: string;
  primaryKey: ExternalKey;
  keys: ExternalKey[];
  displayName: string;
  /** Name on the preferred contact row when it differs from the identity. */
  contactName?: string;
  /** Profile-valid addresses in contact order, deduplicated after validation. */
  emails: string[];
  /** Some addresses are absent from all identity proposals. */
  needsEmailPreview?: true;
  existingEntityId?: string;
  skipped: boolean;
}

export interface IdentityResult {
  clusters: IdentityCluster[];
  clusterOf(key: ExternalKey): IdentityCluster | undefined;
}

export function identityKey(key: ExternalKey): string {
  try {
    return importIdentityKey(key);
  } catch {
    throw new ImportError('unexpected_response');
  }
}

export function normalizeEmail(raw: string): string | null {
  const address = raw.normalize('NFKC').trim().toLowerCase();
  return /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(address) ? address : null;
}

/** Match keys may fold Unicode into ASCII. Only the source spelling can
 * establish that an address is usable as a profile contact. */
export function profileEmail(raw: string) {
  return ProfileFields.shape.email.safeParse(raw).data;
}

export function normalizeName(
  raw: string,
): { full: string; partial: string } | null {
  const tokens = raw
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  while (/^(?:mr|mrs|ms|mx|dr|rev)$/u.test(tokens[0] ?? '')) tokens.shift();
  while (/^(?:jr|sr|ii|iii|iv)$/u.test(tokens.at(-1) ?? '')) tokens.pop();
  if (!tokens.length) return null;
  const full = tokens.join(' ');
  return {
    full,
    partial: tokens.length > 2 ? [tokens[0], tokens.at(-1)].join(' ') : full,
  };
}

// Keep connector records, names used only for sorting, and other fields
// out of the preview. Context is the provider's short source label.
const side = ImportIdentityPreview;
const pair = z.strictObject({ left: side, right: side });
const choice = z.enum(['same', 'different']);

export const emailMatch = {
  kind: 'identity.email_match',
  proposal: pair,
  value: choice,
};
export const sharedEmail = {
  kind: 'identity.shared_email',
  proposal: pair,
  value: choice,
};
export const link = {
  kind: 'identity.link',
  proposal: pair.extend({
    reason: z.enum([
      'name',
      'partial_name',
      'name_email_mismatch',
      'existing_entities',
    ]),
  }),
  value: choice,
  valueFor(_fallback: unknown, proposal: unknown) {
    return z
      .object({ reason: z.literal('existing_entities') })
      .safeParse(proposal).success
      ? z.literal('different')
      : choice;
  },
};
const partitionValue = z.array(z.array(ExternalKey).min(1)).min(1);

/** Both a submitted choice and a replay must use each current member once. */
export function partitionMembers<T>(
  members: readonly T[],
  keyOf: (member: T) => ExternalKey,
  answer: ExternalKey[][],
): T[][] {
  const remaining = new Map(
    members.map((member) => [identityKey(keyOf(member)), member]),
  );
  if (remaining.size !== members.length)
    throw new ImportError('unexpected_response');
  const result = answer.map((part) =>
    part.map((key) => {
      const id = identityKey(key);
      const member = remaining.get(id);
      if (member === undefined) throw new ImportError('unexpected_response');
      remaining.delete(id);
      return member;
    }),
  );
  if (remaining.size) throw new ImportError('unexpected_response');
  return result;
}

export const partition = {
  kind: 'identity.partition',
  proposal: z.strictObject({
    members: z.array(side),
    // Defaults group keys by proposed person and may change the order.
    memberKeys: z.array(ExternalKey).optional(),
    /** Zero-based member positions, without exposing internal entity IDs. */
    linked: z.array(z.array(z.int().nonnegative()).min(2)).optional(),
  }),
  value: partitionValue,
  sourceIds(value: z.output<typeof partitionValue>) {
    return value.flatMap((part) => part.map((key) => key.sourceId));
  },
  valueFor(defaultValue: unknown) {
    const expected = partitionValue.safeParse(defaultValue);
    return partitionValue.refine((answer) => {
      if (!expected.success) return false;
      try {
        partitionMembers(expected.data.flat(), (key) => key, answer);
        return true;
      } catch {
        return false;
      }
    });
  },
};
export const unmatched = {
  ...ImportUnmatched,
  sourceIds(value: z.output<typeof ImportUnmatched.value>) {
    return typeof value === 'string' ? [] : [value.clusterKey.sourceId];
  },
  reopenOnChange(value: unknown) {
    return value !== 'create' && value !== 'skip';
  },
};
export const kinds = [emailMatch, sharedEmail, link, partition, unmatched];
