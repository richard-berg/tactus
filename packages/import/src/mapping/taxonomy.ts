import {
  ChoirGeniusRecords,
  GroupName,
  PositionName,
  type ExternalKey,
  MondayRosterItem,
} from '@tactus/domain';
import { z } from 'zod';
import { defineStage, type PlannedWrite } from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { fact } from './facts.ts';
import { required, type PeopleResult } from './people.ts';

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
const cgLabel = {
  kind: 'taxonomy.cg_label',
  proposal: z.strictObject({ name: z.string() }),
  value: z.discriminatedUnion('action', [group, drop]),
};
const cgSubgroup = { ...cgLabel, kind: 'taxonomy.cg_subgroup' };
const flag = {
  kind: 'taxonomy.monday_flag',
  proposal: z.strictObject({
    flag: MondayRosterItem.shape.flags.keyof(),
  }),
  value: z.discriminatedUnion('action', [group, position, drop]),
};

export const taxonomyStage = defineStage({
  name: 'taxonomy',
  after: ['people'],
  kinds: [cgLabel, cgSubgroup, flag],
  async run(input) {
    const {
      people,
      calendar: { boardSeasons },
    } = input.prior<PeopleResult>('people');
    const writes: PlannedWrite[] = [];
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
          const key = { sourceId: cg.id, type, id: name };
          const value = input.decide(kind, {
            subjectKey: identityKey(key),
            subject: name,
            proposal: { name },
            defaultValue: { action: 'group', name },
            blocking: false,
            sortKey: name,
          });
          if (value.action === 'drop') continue;
          writes.push({ op: 'group.upsert', key, input: { name: value.name } });
          for (const person of keys) {
            writes.push(
              fact(
                person,
                { kind: 'group_membership', groupId: key },
                { from: input.importedAt, to: null },
              ),
            );
          }
        }
      }
    }
    const monday = input.sources.find(
      (source) => source.connector === 'monday',
    );
    if (monday && boardSeasons.size) {
      for (const name of flag.proposal.shape.flag.options) {
        const key = { sourceId: monday.id, type: 'monday.flag', id: name };
        const value = input.decide(flag, {
          subjectKey: identityKey(key),
          subject: name,
          proposal: { flag: name },
          defaultValue: defaults[name],
          blocking: false,
          sortKey: name,
        });
        if (value.action === 'drop') continue;
        writes.push({
          op: value.action + '.upsert',
          key,
          input: { name: value.name },
        });
        for (const { cluster, roster } of people) {
          for (const row of roster) {
            if (row.flags[name]) {
              const { range } = required(boardSeasons.get(row.boardId));
              writes.push(
                fact(
                  cluster.primaryKey,
                  value.action === 'group'
                    ? { kind: 'group_membership', groupId: key }
                    : { kind: 'position_holder', positionId: key },
                  range,
                ),
              );
            }
          }
        }
      }
    }
    return {
      writes,
      ...(cg && { dropped: { 'choirgenius.role': roles.size } }),
    };
  },
});
