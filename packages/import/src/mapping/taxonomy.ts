import type { InstantRange } from '@tactus/db';
import {
  ChoirGeniusRecords,
  GroupName,
  PositionName,
  type ExternalKey,
  MondayRosterItem,
} from '@tactus/domain';
import { z } from 'zod';
import {
  defineStage,
  type PlannedWrite,
  type ReviewKind,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { catalogKey, fact } from './facts.ts';
import type { PeopleResult } from './people.ts';

const defaults = {
  chorusEmails: { action: 'group', name: 'Chorus emails' },
  socialEmails: { action: 'group', name: 'Social emails' },
  sectionLeader: { action: 'position', name: 'Section Leader' },
  sectionCoordinator: { action: 'position', name: 'Section Coordinator' },
} as const satisfies Record<
  keyof MondayRosterItem['flags'],
  { action: 'group' | 'position'; name: string }
>;

const group = z.strictObject({ action: z.literal('group'), name: GroupName });
const position = z.strictObject({
  action: z.literal('position'),
  name: PositionName,
});
const drop = z.strictObject({ action: z.literal('drop') });
const conflictingTarget = z
  .discriminatedUnion('action', [group, position])
  .optional();
const cgLabel = {
  kind: 'taxonomy.cg_label',
  proposal: z.strictObject({
    name: z.string(),
    invalidName: z.literal(true).optional(),
    conflictingTarget,
  }),
  value: z.discriminatedUnion('action', [group, drop]),
};
const cgSubgroup = { ...cgLabel, kind: 'taxonomy.cg_subgroup' };
const flag = {
  kind: 'taxonomy.monday_flag',
  proposal: z.strictObject({
    flag: MondayRosterItem.shape.flags.keyof(),
    conflictingTarget,
  }),
  value: z.discriminatedUnion('action', [group, position, drop]),
};

type Choice = z.infer<typeof flag.value>;
type Member = { person: ExternalKey; range: InstantRange };

/** Check the effective names across all three review kinds before accepting
 * any one choice. Groups and positions have separate uniqueness constraints. */
function prepareTerm<P, V extends Choice>(
  input: StageInput,
  key: ExternalKey,
  kind: ReviewKind<P, V>,
  proposal: P,
  defaultValue: V,
  members: Iterable<Member>,
  subject: string = key.id,
) {
  const subjectKey = identityKey(key);
  const selected =
    input.savedDecision?.(kind, subjectKey, subject) ?? defaultValue;
  return {
    key,
    members,
    target:
      selected.action === 'drop'
        ? undefined
        : selected.action + '/' + selected.name,
    decide: (reopen: boolean) =>
      input.decide(kind, {
        subjectKey,
        subject,
        proposal: reopen
          ? { ...proposal, conflictingTarget: selected }
          : proposal,
        defaultValue,
        // The only drop fallback is an unrepresentable source name. Never
        // discard it without an explicit rename or drop decision.
        blocking: defaultValue.action === 'drop',
        reopen,
        sortKey: key.id,
      }),
  };
}

function planTerms(terms: ReturnType<typeof prepareTerm>[]) {
  const writes: PlannedWrite[] = [];
  const byTarget = Map.groupBy(terms, (term) => term.target);
  for (const { key, target, decide, members } of terms) {
    const conflict = target !== undefined && byTarget.get(target)?.length !== 1;
    const value = decide(conflict);
    if (conflict || value.action === 'drop') continue;
    writes.push({
      op: value.action + '.upsert',
      key,
      input: { name: value.name },
    });
    for (const { person, range } of members) {
      writes.push(
        fact(
          person,
          value.action === 'group'
            ? { kind: 'group_membership', groupId: key }
            : { kind: 'position_holder', positionId: key },
          range,
        ),
      );
    }
  }
  return writes;
}

function* flagMembers(
  people: PeopleResult['people'],
  name: keyof typeof defaults,
) {
  for (const { cluster, bySeason } of people) {
    for (const [season, rows] of bySeason) {
      if (rows.some((row) => row.flags[name]))
        yield { person: cluster.primaryKey, range: season.range };
    }
  }
}

export const taxonomyStage = defineStage({
  name: 'taxonomy',
  after: ['people'],
  kinds: [cgLabel, cgSubgroup, flag],
  async run(input) {
    const {
      people,
      calendar: { boardSeasons },
    } = input.prior<PeopleResult>('people');
    const terms: ReturnType<typeof prepareTerm>[] = [];
    const cg = input.sources.find(
      (source) => source.connector === 'choirgenius',
    );
    const roles = new Set<string>();
    if (cg) {
      for await (const role of input.snapshot.read(
        cg.id,
        ChoirGeniusRecords,
        'choirgenius.role',
      ))
        roles.add(role.externalId);
      for (const [kind, record, type, field] of [
        [cgLabel, 'choirgenius.label', 'cg.label', 'labels'],
        [cgSubgroup, 'choirgenius.subgroup', 'cg.subgroup', 'subgroups'],
      ] as const) {
        const members = new Map<string, Set<ExternalKey>>();
        for await (const term of input.snapshot.read(
          cg.id,
          ChoirGeniusRecords,
          record,
        )) {
          members.set(term.name, new Set());
        }
        for (const { accounts, cluster } of people) {
          for (const account of accounts) {
            for (const name of account[field]) {
              const group = members.get(name) ?? new Set<ExternalKey>();
              group.add(cluster.primaryKey);
              members.set(name, group);
            }
          }
        }
        for (const [name, keys] of members) {
          const key = catalogKey(cg.id, type, name);
          const proposed = group.safeParse({ action: 'group', name });
          const range = { from: input.importedAt, to: null };
          terms.push(
            prepareTerm(
              input,
              key,
              kind,
              { name, ...(!proposed.success && { invalidName: true }) },
              proposed.success ? proposed.data : { action: 'drop' },
              [...keys].map((person) => ({ person, range })),
              name,
            ),
          );
        }
      }
    }
    const monday = input.sources.find(
      (source) => source.connector === 'monday',
    );
    if (monday && boardSeasons.size) {
      for (const name of flag.proposal.shape.flag.options) {
        const key = { sourceId: monday.id, type: 'monday.flag', id: name };
        terms.push(
          prepareTerm(
            input,
            key,
            flag,
            { flag: name },
            defaults[name],
            flagMembers(people, name),
          ),
        );
      }
    }
    return {
      writes: planTerms(terms),
      ...(cg && { dropped: { 'choirgenius.role': roles.size } }),
    };
  },
});
