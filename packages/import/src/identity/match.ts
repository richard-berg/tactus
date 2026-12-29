import type { MappingReviewItem } from '@tactus/commands';
import {
  availableImportCluster,
  type ImportClusterPreview,
} from '@tactus/domain';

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
type Reviewer = Pick<StageInput, 'decide' | 'savedDecision' | 'wouldReopen'>;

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

// Long, percent-encoded keys can exceed a PostgreSQL index entry.
function indexedKey(key: string, digest?: string) {
  return key.length > 2048 ? (digest ?? fingerprint(key)) : key;
}

function subject(members: Member[]) {
  const key = members.map((m) => m.id).join('|');
  const digest = fingerprint(key);
  return {
    subjectKey: indexedKey(key, digest),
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
function* peers(members: Member[], manualLinks: ReadonlySet<Member>) {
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
      // A default merge would swallow the source before its manual link
      // can be checked against the current target. Ask about this edge first.
      const preserveLink =
        !(sameEmail && exclusive) &&
        (manualLinks.has(left) || manualLinks.has(right));
      const continuity =
        !preserveLink &&
        sameName &&
        !exclusive &&
        left.person.continuityGroup !== undefined &&
        left.person.continuityGroup === right.person.continuityGroup;
      yield {
        left,
        right,
        sameEmail,
        sameName,
        exclusive,
        continuity,
        preserveLink,
      };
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
  const { left, right, sameEmail, exclusive, preserveLink } = pair;
  const options = conflict ? conflictSubject(pair) : subject([left, right]);
  const proposal = { left: preview(left), right: preview(right) };
  if (sameEmail && !conflict) {
    return review.decide(exclusive ? sharedEmail : emailMatch, {
      ...options,
      proposal,
      defaultValue: exclusive || preserveLink ? 'different' : 'same',
      blocking: preserveLink,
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
    defaultValue: why === 'name' && !preserveLink ? 'same' : 'different',
    blocking: true,
  });
}

function groupMembers(members: Member[], review: Reviewer) {
  const anchors = new Map<string, Member>();
  const manualLinks = new Set<Member>();
  for (const member of members) {
    if (member.entity === undefined) {
      if (review.wouldReopen?.(unmatched, indexedKey(member.id)))
        manualLinks.add(member);
      continue;
    }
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
  for (const pair of peers(members, manualLinks)) {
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
  // On a later run the alias and target are both retained. An explicit
  // manual link already authorized this exclusive-source collision. Do not
  // ask for a new partition of an indivisible, unchanged binding.
  if (
    saved === undefined &&
    ordered.every((member) => member.entity !== undefined)
  ) {
    const base: Member[] = [];
    const links = [];
    for (const member of ordered) {
      const single = subject([member]);
      const prior = review.savedDecision?.(
        unmatched,
        single.subjectKey,
        single.subject,
      );
      if (typeof prior === 'object') links.push(prior);
      else base.push(member);
    }
    const [first] = links;
    if (first) {
      const id = identityKey(first.clusterKey);
      const primary = base.find((member) => member.id === id);
      if (primary) {
        const revision = clusterPreview(primary, base).clusterRevision;
        if (
          links.every(
            (link) =>
              identityKey(link.clusterKey) === id &&
              link.clusterRevision === revision,
          )
        )
          return [group];
      }
    }
  }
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
      memberKeys: ordered.map((m) => m.person.key),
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

// Freeze the automatically matched (or explicitly partitioned) clusters
// before applying manual links. A link points at a particular base cluster,
// never at a transient database row or at the result of another link.
function baseCluster(
  part: Member[],
  review: Reviewer,
  existing: ReadonlyMap<string, Binding>,
) {
  const ordered = part.sort(compare);
  const [first] = ordered;
  if (!first) throw new ImportError('unexpected_response');
  const primary = ordered.reduce((a, b) => {
    const rank = priority(existing.get(a.id)) - priority(existing.get(b.id));
    return (rank || a.person.precedence - b.person.precedence) >= 0 ? a : b;
  });
  const options =
    ordered.length === 1 && primary.entity === undefined
      ? subject(ordered)
      : undefined;
  const saved =
    options &&
    review.savedDecision?.(unmatched, options.subjectKey, options.subject);
  return {
    members: ordered,
    primary,
    options,
    saved,
    preview: clusterPreview(primary, ordered),
  };
}

function orderedContacts(primary: Member, ordered: Member[]) {
  return [primary, ...ordered.filter((m) => m !== primary)].sort(
    (a, b) =>
      (b.person.emailPrecedence ?? 0) - (a.person.emailPrecedence ?? 0) ||
      (b.person.contactDate ?? '').localeCompare(a.person.contactDate ?? ''),
  );
}

function contactEmails(contacts: Member[]) {
  return [...new Set(contacts.flatMap((m) => m.profileEmails))];
}

function clusterPreview(
  primary: Member,
  ordered: Member[],
): ImportClusterPreview {
  // Use the providers' profile and contact precedence even if a retained
  // key wins the election. Only show the base, before adding manual aliases.
  const contacts = orderedContacts(primary, ordered);
  const label = contacts.reduce((a, b) =>
    a.person.precedence >= b.person.precedence ? a : b,
  ).person;
  const card = {
    clusterKey: primary.person.key,
    displayName: label.displayName,
    context: label.context,
    emails: contactEmails(contacts),
  };
  return {
    ...card,
    clusterRevision: fingerprint([
      card,
      ordered.map((m) => [m.id, m.name?.full ?? null, m.emails]),
    ]),
  };
}

type BaseCluster = ReturnType<typeof baseCluster>;

function validLinks(parts: BaseCluster[]) {
  const targets = new Map(parts.map((part) => [part.primary.id, part]));
  const links = new Map<BaseCluster, BaseCluster>();
  for (const part of parts) {
    const link = part.saved;
    if (typeof link !== 'object') continue;
    const target = targets.get(identityKey(link.clusterKey));
    if (
      target &&
      target !== part &&
      availableImportCluster(target.saved) &&
      link.clusterRevision === target.preview.clusterRevision
    )
      links.set(part, target);
  }
  // A saved split or partition also constrains indirect links. Check each
  // target's whole fan-in together so input order can never choose a winner.
  for (const [target, entries] of Map.groupBy(links, ([, to]) => to)) {
    const groups = new Map<Member[], BaseCluster>();
    const owners = new Map<Member, BaseCluster>();
    for (const part of [target, ...entries.map(([source]) => source)]) {
      const priorPart = groups.get(part.primary.group);
      if (priorPart) {
        links.delete(priorPart);
        links.delete(part);
      }
      groups.set(part.primary.group, part);
      for (const member of part.members) {
        for (const other of member.apart) {
          const prior = owners.get(other);
          if (prior) {
            links.delete(prior);
            links.delete(part);
          }
        }
        owners.set(member, part);
      }
    }
  }
  return links;
}

function makeCluster(
  part: Member[],
  primary: Member,
  skipped: boolean,
): IdentityCluster {
  const ordered = part.sort(compare);
  const contacts = orderedContacts(primary, ordered);
  const contactName = contacts[0]?.person.displayName;
  const keys = ordered.map((m) => m.person.key);
  const emails = contactEmails(contacts);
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
): IdentityResult & { reviewClusters: ImportClusterPreview[] } {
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
  const parts: BaseCluster[] = [];
  for (const group of groupMembers(members, review)) {
    for (const part of partitionGroup(group, review)) {
      parts.push(baseCluster(part, review, existing));
    }
  }
  const links = validLinks(parts);
  const skipped = new Set<BaseCluster>();
  for (const part of parts) {
    const { options, primary, saved } = part;
    if (!options) continue;
    const target = links.get(part);
    const conflict = typeof saved === 'object' && !target;
    const choice = review.decide(unmatched, {
      ...options,
      proposal: {
        ...preview(primary),
        clusterKey: primary.person.key,
        ...(conflict && { conflict: true }),
      },
      defaultValue: 'create',
      blocking: false,
      reopen: conflict,
    });
    if (choice === 'skip') skipped.add(part);
    if (target && typeof choice === 'object') target.members.push(primary);
  }
  const reviewClusters: ImportClusterPreview[] = [];
  for (const part of parts) {
    if (links.has(part)) continue;
    const cluster = makeCluster(part.members, part.primary, skipped.has(part));
    if (availableImportCluster(part.saved)) reviewClusters.push(part.preview);
    clusters.push(cluster);
    for (const member of part.members) byKey.set(member.id, cluster);
  }
  return {
    clusters,
    reviewClusters,
    clusterOf: (key) => byKey.get(identityKey(key)),
  };
}

export function matchPeople(input: {
  candidates: PersonCandidate[];
  existing: Map<string, string>;
  decisions: IdentityDecisions;
}): ReturnType<typeof resolvePeople> & { items: MappingReviewItem[] } {
  const collector = createDecisionCollector(input.decisions);
  const decide = collector.forStage({ kinds });
  const existing = new Map(
    [...input.existing].map(([id, entityId]) => [id, { entityId }]),
  );
  const result = resolvePeople(input.candidates, existing, {
    decide,
    savedDecision: collector.savedDecision,
    wouldReopen: collector.wouldReopen,
  });
  return { ...result, items: collector.items() };
}
