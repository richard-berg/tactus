import type { MappingReviewItem } from '@tactus/commands';

import {
  createDecisionCollector,
  fingerprint,
  ImportError,
  type StageInput,
  type ExternalRefTarget,
  type StoredDecision,
} from '../framework/index.ts';
import {
  emailMatch,
  identityKey,
  kinds,
  link,
  normalizeEmail,
  normalizeName,
  partition,
  partitionMembers,
  profileEmail,
  sharedEmail,
  unmatched,
  type IdentityCluster,
  type IdentityResult,
  type PersonCandidate,
} from './model.ts';

export type IdentityDecisions = readonly StoredDecision[];
type Reviewer = Pick<StageInput, 'decide' | 'savedDecision'>;

class Member {
  readonly id: string;
  readonly name: ReturnType<typeof normalizeName>;
  readonly emails: string[];
  readonly profileEmails: string[];
  readonly apart = new Set<Member>();
  inProposal = false;
  group: Member[];
  defaultPart: Member[];

  readonly person: PersonCandidate;
  readonly entity: string | undefined;

  constructor(person: PersonCandidate, entity: string | undefined) {
    this.person = person;
    this.entity = entity;
    this.id = identityKey(person.key);
    this.name = normalizeName(person.displayName);
    this.profileEmails = person.emails
      .map(profileEmail)
      .filter((email) => email !== undefined);
    this.emails = [
      ...new Set(
        person.emails.map(normalizeEmail).filter((value) => value !== null),
      ),
    ];
    this.group = [this];
    this.defaultPart = [this];
  }
}

function compare(a: Member, b: Member) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function preview(member: Member) {
  member.inProposal = true;
  const { person } = member;
  return {
    displayName: person.displayName,
    emails: person.emails,
    context: person.context,
  };
}

function subject(members: Member[]) {
  const key = members.map((m) => m.id).join('|');
  const digest = fingerprint(key);
  return {
    // Long, percent-encoded keys can exceed a PostgreSQL index entry.
    subjectKey: key.length > 2048 ? digest : key,
    // Subject keys are personal. The directory sort key must be opaque.
    sortKey: digest,
    subject: members.map((m) => ({
      name: m.name?.full ?? null,
      emails: [...m.emails].sort(),
    })),
  };
}

function separated(a: Member, b: Member) {
  return a.group.some((m) => b.group.some((n) => m.apart.has(n)));
}

function join(a: Member, b: Member) {
  if (a.group === b.group || separated(a, b)) return;
  // Preserve distinct subgroups across ambiguous bridges. A retained
  // person's own bindings must stay together even for exclusive sources.
  const collides = a.defaultPart.some(
    (m) =>
      m.person.exclusiveGroup !== undefined &&
      b.defaultPart.some(
        (n) => n.person.exclusiveGroup === m.person.exclusiveGroup,
      ),
  );
  if (!collides || (a.entity !== undefined && a.entity === b.entity)) {
    for (const member of b.defaultPart) {
      member.defaultPart = a.defaultPart;
      a.defaultPart.push(member);
    }
  }
  const [larger, smaller] = a.group.length >= b.group.length ? [a, b] : [b, a];
  for (const member of smaller.group) {
    member.group = larger.group;
    larger.group.push(member);
  }
}

function disjoint(a: Member[], b: Member[]) {
  const left = new Set(a.flatMap((m) => m.emails));
  const right = b.flatMap((m) => m.emails);
  return (
    left.size > 0 && right.length > 0 && !right.some((email) => left.has(email))
  );
}

function differentEntities(a: Member, b: Member) {
  const left = a.group.find((m) => m.entity !== undefined);
  const right = b.group.find((m) => m.entity !== undefined);
  return (
    left !== undefined && right !== undefined && left.entity !== right.entity
  );
}

// Only normalized email or first/last token peers can propose an edge.
// Sorting each neighborhood deduplicates pairs that share several keys.
function* peers(members: Member[]) {
  const buckets = new Map<string, Member[]>();
  for (const right of members) {
    const matches = new Set<Member>();
    const keys = right.emails.map((email) => 'email/' + email);
    if (right.name) keys.push('name/' + right.name.partial);
    for (const key of keys) {
      const bucket = buckets.get(key) ?? [];
      for (const left of bucket) matches.add(left);
      bucket.push(right);
      buckets.set(key, bucket);
    }
    for (const left of [...matches].sort(compare)) {
      const sameEmail = left.emails.some((email) =>
        right.emails.includes(email),
      );
      const sameName =
        left.name !== null && left.name.full === right.name?.full;
      const exclusive =
        left.person.exclusiveGroup !== undefined &&
        left.person.exclusiveGroup === right.person.exclusiveGroup;
      const continuity =
        sameName &&
        !exclusive &&
        left.person.continuityGroup !== undefined &&
        left.person.continuityGroup === right.person.continuityGroup;
      yield { left, right, sameEmail, sameName, exclusive, continuity };
    }
  }
}

type Pair = ReturnType<typeof peers> extends Generator<infer T> ? T : never;

function reason({ left, right, sameName }: Pair) {
  if (!sameName) return 'partial_name';
  return disjoint([left], [right]) ? 'name_email_mismatch' : 'name';
}

// A decision about a name must never double as consent to join two
// existing identities. Keep the two questions distinct for the same pair.
function conflictSubject(pair: Pair) {
  const options = subject([pair.left, pair.right]);
  return { ...options, subjectKey: 'existing|' + options.subjectKey };
}

function reviewPair(pair: Pair, review: Reviewer, conflict: boolean) {
  const { left, right, sameEmail, exclusive } = pair;
  const options = conflict ? conflictSubject(pair) : subject([left, right]);
  const proposal = { left: preview(left), right: preview(right) };
  if (sameEmail && !conflict) {
    return review.decide(exclusive ? sharedEmail : emailMatch, {
      ...options,
      proposal,
      defaultValue: exclusive ? 'different' : 'same',
      blocking: false,
    });
  }
  const why = conflict ? 'existing_entities' : reason(pair);
  return review.decide(link, {
    ...options,
    reopen:
      conflict &&
      review.savedDecision?.(link, options.subjectKey, options.subject) ===
        'same',
    proposal: { ...proposal, reason: why },
    defaultValue: why === 'name' ? 'same' : 'different',
    blocking: true,
  });
}

function groupMembers(members: Member[], review: Reviewer) {
  const anchors = new Map<string, Member>();
  for (const member of members) {
    if (member.entity === undefined) continue;
    const anchor = anchors.get(member.entity);
    if (anchor) join(anchor, member);
    anchors.set(member.entity, member);
  }

  const decided: Pair[] = [];
  const automatic: Pair[] = [];
  const byName: Pair[] = [];
  // Discover every saved split first. A late conflict can involve a
  // currently unanchored endpoint, so look it up independently of the
  // ordinary proposal kind and current group membership.
  for (const pair of peers(members)) {
    const { left, right, sameEmail, exclusive } = pair;
    if (left.group === right.group) continue;
    const options = subject([left, right]);
    const kind = sameEmail ? (exclusive ? sharedEmail : emailMatch) : link;
    const saved = review.savedDecision?.(
      kind,
      options.subjectKey,
      options.subject,
    );
    const conflict = review.savedDecision?.(
      link,
      'existing|' + options.subjectKey,
      options.subject,
    );
    if (conflict === 'different' || saved === 'different') {
      reviewPair(pair, review, conflict === 'different');
      left.apart.add(right);
      right.apart.add(left);
    } else if (saved === 'same') {
      decided.push(pair);
    } else if (sameEmail) {
      automatic.push(pair);
    } else {
      byName.push(pair);
    }
  }

  // Re-evaluate anchors at the instant each edge would be applied,
  // including edges accepted on a run that had no external references.
  function apply(pair: Pair, proposed = false) {
    const { left, right } = pair;
    if (!proposed && separated(left, right)) return;
    const conflict = differentEntities(left, right);
    if (reviewPair(pair, review, conflict) === 'same' && !conflict) {
      join(left, right);
    }
  }
  for (const pair of decided) apply(pair);
  for (const pair of automatic) {
    const { left, right, continuity } = pair;
    if (continuity && !differentEntities(left, right)) {
      join(left, right);
    } else {
      apply(pair);
    }
  }
  for (const { left, right, continuity } of byName) {
    if (
      continuity &&
      !differentEntities(left, right) &&
      !disjoint(left.group, right.group)
    ) {
      join(left, right);
    }
  }
  // Collect all proposals before applying any default. A tentative name
  // match cannot hide another pair that still needs an administrator.
  const proposed = byName.filter(
    ({ left, right }) => left.group !== right.group && !separated(left, right),
  );
  for (const pair of proposed) apply(pair, true);
  return new Set(members.map((member) => member.group));
}
function partitionGroup(group: Member[], review: Reviewer): Member[][] {
  const exclusive = group
    .map((m) => m.person.exclusiveGroup)
    .filter((x) => x !== undefined);
  if (exclusive.length === new Set(exclusive).size) return [group];

  const ordered = [...group].sort(compare);
  const parts = [...new Set(ordered.map((m) => m.defaultPart))];
  const options = subject(ordered);
  const bindings = Map.groupBy(
    ordered
      .map((member, index) => ({ member, index }))
      .filter(({ member }) => member.entity !== undefined),
    ({ member }) => member.entity,
  );
  const linked = [...bindings.values()].filter((group) => group.length > 1);
  const saved = review.savedDecision?.(
    partition,
    options.subjectKey,
    options.subject,
  );
  const positions = new Map<string, number>();
  for (const [index, keys] of saved?.entries() ?? []) {
    for (const key of keys) positions.set(identityKey(key), index);
  }
  // Two writes targeting the same protected person would overwrite one
  // another. Reopen the choice and show which member indices must stay together.
  const reopen = linked.some(
    (group) =>
      new Set(group.map(({ member }) => positions.get(member.id))).size > 1,
  );
  const answer = review.decide(partition, {
    ...options,
    reopen,
    proposal: {
      members: ordered.map(preview),
      ...(linked.length && {
        linked: linked.map((group) => group.map(({ index }) => index)),
      }),
    },
    defaultValue: parts.map((part) =>
      part.sort(compare).map((m) => m.person.key),
    ),
    blocking: true,
  });
  return partitionMembers(group, (m) => m.person.key, answer);
}

type Binding = Pick<
  ExternalRefTarget,
  'entityId' | 'createdAsAlias' | 'personPrimary'
>;

// A retained alias can take over when the original source row disappears.
// Its last committed election wins even if the original later returns.
function priority(binding: Binding | undefined): number {
  if (!binding) return 0;
  if (binding.personPrimary) return 3;
  return binding.createdAsAlias ? 1 : 2;
}

function makeCluster(
  part: Member[],
  review: Reviewer,
  existing: ReadonlyMap<string, Binding>,
): IdentityCluster {
  const ordered = part.sort(compare);
  const [first] = ordered;
  if (!first) throw new ImportError('unexpected_response');
  const primary = ordered.reduce((a, b) => {
    const rank = priority(existing.get(a.id)) - priority(existing.get(b.id));
    return (rank || a.person.precedence - b.person.precedence) >= 0 ? a : b;
  });
  const contacts = [primary, ...ordered.filter((m) => m !== primary)].sort(
    (a, b) =>
      (b.person.emailPrecedence ?? 0) - (a.person.emailPrecedence ?? 0) ||
      (b.person.contactDate ?? '').localeCompare(a.person.contactDate ?? ''),
  );
  const contactName = contacts[0]?.person.displayName;
  const keys = ordered.map((m) => m.person.key);
  const skipped =
    ordered.length === 1 &&
    primary.entity === undefined &&
    review.decide(unmatched, {
      ...subject(ordered),
      proposal: preview(first),
      defaultValue: 'create',
      blocking: false,
    }) === 'skip';
  const emails = [...new Set(contacts.flatMap((m) => m.profileEmails))];
  const shown = new Set(
    ordered.filter((m) => m.inProposal).flatMap((m) => m.profileEmails),
  );
  return {
    clusterId: fingerprint(ordered.map((m) => m.id)),
    primaryKey: primary.person.key,
    keys,
    displayName: primary.person.displayName,
    ...(contactName &&
      contactName !== primary.person.displayName && { contactName }),
    emails,
    ...(emails.some((email) => !shown.has(email)) && {
      needsEmailPreview: true,
    }),
    ...(primary.entity === undefined
      ? {}
      : { existingEntityId: primary.entity }),
    skipped,
  };
}

export function resolvePeople(
  candidates: PersonCandidate[],
  existing: ReadonlyMap<string, Binding>,
  review: Reviewer,
): IdentityResult {
  const members = candidates
    .map(
      (person) =>
        new Member(person, existing.get(identityKey(person.key))?.entityId),
    )
    .sort(compare);
  if (new Set(members.map((m) => m.id)).size !== members.length)
    throw new ImportError('unexpected_response');
  const clusters: IdentityCluster[] = [];
  const byKey = new Map<string, IdentityCluster>();
  for (const group of groupMembers(members, review)) {
    for (const part of partitionGroup(group, review)) {
      const cluster = makeCluster(part, review, existing);
      clusters.push(cluster);
      for (const member of part) byKey.set(member.id, cluster);
    }
  }
  return { clusters, clusterOf: (key) => byKey.get(identityKey(key)) };
}

export function matchPeople(input: {
  candidates: PersonCandidate[];
  existing: Map<string, string>;
  decisions: IdentityDecisions;
}): IdentityResult & { items: MappingReviewItem[] } {
  const collector = createDecisionCollector(input.decisions);
  const decide = collector.forStage({ kinds });
  const existing = new Map(
    [...input.existing].map(([id, entityId]) => [id, { entityId }]),
  );
  const result = resolvePeople(input.candidates, existing, {
    decide,
    savedDecision: collector.savedDecision,
  });
  return { ...result, items: collector.items() };
}
