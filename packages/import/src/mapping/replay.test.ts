import { schema, uuidv7 } from '@tactus/db';
import {
  ChoirGeniusRecords,
  MondayRecords,
  ProfileFields,
  type ChoirGeniusAccount,
  type MondayAuditionItem,
  type MondayBoard,
  type MondayRosterItem,
} from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import type { MappingResult } from '../framework/index.ts';
import { required } from './people.ts';
import { peopleFixture } from './testing.ts';

type Fixture = Awaited<ReturnType<typeof peopleFixture>>;

const board: MondayBoard = {
  boardId: '1',
  name: 'Roster 2023-24',
  seasonLabel: '2023-24',
  state: 'active',
  role: 'roster',
  groups: [],
  statusColumns: [],
  cycles: [],
};
const roster: MondayRosterItem = {
  boardId: board.boardId,
  itemId: '10',
  name: 'Lin Linked',
  email: 'linked@example.test',
  groupId: 'synthetic',
  voicePart: { label: 'S1', index: 0 },
  cycleStatuses: [],
  flags: {
    chorusEmails: false,
    socialEmails: false,
    sectionLeader: false,
    sectionCoordinator: false,
  },
};
const account: ChoirGeniusAccount = {
  accountId: '20',
  displayName: roster.name,
  emails: ['linked@example.test'],
  phones: [],
  roles: [],
  labels: ['Shared'],
  subgroups: [],
  voicePart: 'Soprano 1',
};

async function accounts(f: Fixture, values: ChoirGeniusAccount[]) {
  const cg = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
  for (const value of values) await cg.write('choirgenius.account', value);
  await cg.close();
}

async function monday(
  f: Fixture,
  rows: MondayRosterItem[],
  boards = [board],
  auditions: MondayAuditionItem[] = [],
) {
  const source = f.snapshot.writer(f.mondayId, MondayRecords);
  for (const value of boards) await source.write('monday.board', value);
  for (const row of rows) await source.write('monday.roster_item', row);
  for (const row of auditions) await source.write('monday.audition_item', row);
  await source.close();
}

async function item(f: Fixture, kind: string, suffix = '') {
  return required(
    (await f.items()).find(
      (row) => row.kind === kind && row.subjectKey.endsWith(suffix),
    ),
  );
}

dbTest(
  'manual identity links preserve the elected key through reset, retry, commit and a clean re-import',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const client = await freshDb.app();
    const db = drizzle({ client });
    const cluster = schema.importReviewCluster;
    const directory = () =>
      asTenant(client, ORG_A, () =>
        db.select().from(cluster).where(eq(cluster.orgId, ORG_A)),
      );
    const snapshot = async (extra: MondayRosterItem[] = []) => {
      await accounts(f, [
        {
          ...account,
          displayName: 'Synthetic Alias',
          emails: ['alias@example.test'],
        },
      ]);
      await monday(f, [roster, ...extra]);
    };
    await snapshot();
    const initial = await f.map();
    const key = {
      sourceId: f.mondayId,
      type: 'monday.item',
      id: roster.itemId,
    };
    const alias = {
      sourceId: f.cgId,
      type: 'cg.account',
      id: account.accountId,
    };
    const targets = await directory();
    expect(targets).toHaveLength(2);
    const target = required(
      targets.find((c) => c.preview.clusterKey.id === roster.itemId),
    );
    const reviewItemId = (await item(f, 'identity.unmatched', '/20')).id;
    const choice = {
      reviewItemId,
      value: {
        action: 'link',
        clusterKey: key,
        clusterRevision: target.clusterRevision,
      },
    };
    await f.review();
    await f.save([choice]);
    const person = { key, aliases: [alias] };
    const linked = await f.map();
    expect(
      linked.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toMatchObject([person]);
    expect(await directory()).toEqual([target]);
    await f.review();
    await f.reset([reviewItemId]);
    expect((await f.map()).writes).toEqual(initial.writes);
    expect(await directory()).toHaveLength(2);
    await f.review();
    await f.save([choice]);
    const approved = await f.map();
    expect(approved.writes).toEqual(linked.writes);
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(approved);
    expect(counts.entities.org_person?.created).toBe(1);
    const retry = await f.map('job.import.commit');
    expect(retry.reviewRevision).toBe(approved.reviewRevision);
    expect(retry.writes).toEqual(approved.writes);
    expect((await f.commit(retry)).entities.org_person?.unchanged).toBe(1);
    const ref = schema.externalRef;
    const refs = await asTenant(client, ORG_A, () =>
      db
        .select()
        .from(ref)
        .where(and(eq(ref.orgId, ORG_A), eq(ref.entityType, 'org_person')))
        .orderBy(ref.externalType),
    );
    expect(refs).toMatchObject([
      {
        sourceId: f.cgId,
        externalId: alias.id,
        createdAsAlias: true,
        personPrimary: false,
        createdInRunId: approved.runId,
      },
      {
        sourceId: f.mondayId,
        externalId: key.id,
        createdAsAlias: false,
        personPrimary: true,
        createdInRunId: approved.runId,
      },
    ]);
    expect(refs[0]?.entityId).toBe(refs[1]?.entityId);
    await f.nextRun(counts);
    await snapshot();
    const retained = await f.map();
    expect(
      retained.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toMatchObject([person]);
    expect(retained.counts.reviews['identity.unmatched']).toBeUndefined();
    await f.wipe();
    expect(await directory()).toEqual([]);
    const replay = await f.map();
    expect(replay.writes).toEqual(approved.writes);
    expect(replay.counts.reviews['identity.unmatched']?.decided).toBe(1);
    expect(await directory()).toHaveLength(1);

    // A new record shares the alias's email. An evaluation wipe removes
    // both bindings, but the original link must survive until review.
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(replay));
    const extra = {
      ...roster,
      itemId: '11',
      name: 'River Example',
      email: 'alias@example.test',
    };
    await snapshot([extra]);
    await f.wipe();
    const conflict = await f.map();
    const pair = await item(f, 'identity.email_match');
    expect(pair).toMatchObject({
      status: 'pending',
      blocking: true,
      defaultValue: 'different',
    });
    expect(
      conflict.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toContainEqual(expect.objectContaining(person));
    await f.review();
    await expect(f.beginCommit()).rejects.toMatchObject({
      code: 'review_pending',
    });
    await f.save([{ reviewItemId: pair.id, value: 'different' }]);
    const corrected = await f.map();
    expect(corrected.writes).toEqual(conflict.writes);
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(corrected));
    await snapshot([extra]);
    await f.wipe();
    const correctedReplay = await f.map();
    expect(correctedReplay.writes).toEqual(corrected.writes);
    expect(
      correctedReplay.counts.reviews['identity.email_match']?.decided,
    ).toBe(1);
  },
);

dbTest(
  'a partial commit preserves the retained Monday anchor, section choice, fact keys and same-board email split on retry',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const client = await freshDb.app();
    await asTenant(client, ORG_A, () =>
      drizzle({ client })
        .insert(schema.externalRef)
        .values({
          orgId: ORG_A,
          id: uuidv7(f.clock),
          sourceId: f.mondayId,
          externalType: 'monday.item',
          externalId: roster.itemId,
          entityType: 'org_person',
          entityId: required(ORG_A_PEOPLE[0]).id,
        }),
    );
    const shared = { ...roster, email: 'shared@example.test' };
    async function snapshot() {
      await accounts(f, [{ ...account, voicePart: 'Alto 1' }]);
      await monday(f, [
        roster,
        { ...shared, itemId: '11', name: 'First Synthetic' },
        { ...shared, itemId: '12', name: 'Second Synthetic' },
      ]);
    }
    await snapshot();
    await f.map();
    const conflict = await item(f, 'structure.section_disagreement');
    await f.review();
    await f.save([{ reviewItemId: conflict.id, value: 'choirgenius' }]);
    const preview = await f.map();
    expect(preview.counts.reviews['identity.shared_email']?.defaulted).toBe(1);
    expect(
      preview.counts.reviews['structure.section_disagreement']?.decided,
    ).toBe(1);
    const assignment = preview.writes.find(
      (w) => w.refs?.sectionId?.id === 'Alto 1',
    );
    expect(assignment?.refs?.orgPersonId).toEqual({
      sourceId: f.mondayId,
      type: 'monday.item',
      id: roster.itemId,
    });
    await f.review();
    await f.beginCommit();
    const first = await f.map('job.import.commit');
    const prefix = first.writes.filter((w) => w.stage !== 'taxonomy');
    expect(prefix).toContainEqual(assignment);
    await f.commit({ ...first, writes: prefix });
    const retry = await f.map('job.import.commit');
    expect(retry.reviewRevision).toBe(preview.reviewRevision);
    expect(retry.writes).toEqual(preview.writes);
    const counts = await f.commit(retry);
    expect(counts.entities['section_assignment']).toEqual({
      created: 0,
      updated: 0,
      unchanged: 3,
    });
    expect(counts.entities['group_membership']?.created).toBe(1);

    // The same bindings really do predate the next run. Conflicting
    // existing people must still require an administrator's decision.
    await f.nextRun(counts);
    await snapshot();
    const later = await f.map();
    expect(await item(f, 'identity.link')).toMatchObject({
      status: 'pending',
      proposal: { reason: 'existing_entities' },
    });
    expect(
      later.counts.reviews['structure.section_disagreement']?.decided,
    ).toBe(1);
    expect(later.writes).toContainEqual(assignment);

    // The evaluation wipe retains the linked administrator and both keys.
    const admin = required(ORG_A_PEOPLE[0]).id;
    const ref = schema.externalRef;
    const retained = await asTenant(client, ORG_A, () =>
      drizzle({ client })
        .select({ id: ref.id, alias: ref.createdAsAlias })
        .from(ref)
        .where(
          and(
            eq(ref.orgId, ORG_A),
            eq(ref.entityType, 'org_person'),
            eq(ref.entityId, admin),
          ),
        )
        .orderBy(ref.externalType),
    );
    expect(retained.map((r) => r.alias)).toEqual([true, false]);
    await f.wipe({
      org_person: [admin],
      external_ref: retained.map((r) => r.id),
    });
    const replay = await f.map();
    expect(
      replay.counts.reviews['structure.section_disagreement']?.decided,
    ).toBe(1);
    expect(replay.writes).toEqual(preview.writes);
    await f.review();
    await f.beginCommit();
    expect(
      (await f.commit(replay)).entities['section_assignment']?.created,
    ).toBe(3);
  },
);

dbTest(
  'a review cannot merge two people already retained by different account keys',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb);
    const shared = [account, { ...account, accountId: '21' }];
    await accounts(f, shared);
    const first = await f.map();
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(first);
    expect(counts.entities.org_person?.created).toBe(2);
    await f.nextRun(counts);
    await accounts(f, shared);
    await f.map();
    const link = await item(f, 'identity.link');
    expect(link).toMatchObject({
      proposal: { reason: 'existing_entities' },
      defaultValue: 'different',
      status: 'pending',
    });
    await f.review();
    await expect(
      f.save([{ reviewItemId: link.id, value: 'same' }]),
    ).rejects.toMatchObject({
      code: 'invalid_value',
      problemDetails: { index: 0 },
    });
    await expect(f.beginCommit()).rejects.toMatchObject({
      code: 'review_pending',
    });
    await f.save([{ reviewItemId: link.id, value: 'different' }]);
    const reviewed = await f.map();
    await f.review();
    await f.beginCommit();
    expect((await f.commit(reviewed)).entities.org_person?.unchanged).toBe(2);
  },
);

dbTest(
  'an approved CG merge combines memberships once and picks a stable profile and voice across input orders',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb);
    const first = {
      ...account,
      nickname: 'Primary',
      labels: ['Shared', 'First'],
      subgroups: ['Early'],
    };
    const second = {
      ...account,
      accountId: '21',
      nickname: 'Secondary',
      voicePart: 'Alto 1',
      labels: ['Shared', 'Second'],
      subgroups: ['Late'],
    };
    await accounts(f, [first, second]);
    await f.map();
    const shared = await item(f, 'identity.shared_email');
    await f.review();
    await f.save([{ reviewItemId: shared.id, value: 'same' }]);
    await f.map();
    const partition = await item(f, 'identity.partition');
    await f.review();
    await f.save([
      {
        reviewItemId: partition.id,
        value: [
          [first, second].map(({ accountId }) => ({
            sourceId: f.cgId,
            type: 'cg.account',
            id: accountId,
          })),
        ],
      },
    ]);
    const approved = await f.map();
    expect(
      approved.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toMatchObject([
      {
        key: { id: first.accountId },
        aliases: [{ id: second.accountId }],
        input: { preferredName: 'Primary' },
      },
    ]);
    expect(
      approved.writes.filter((w) => w.op === 'section_assignment.record'),
    ).toMatchObject([{ refs: { sectionId: { id: 'Soprano 1' } } }]);
    expect(
      approved.writes
        .filter((w) => w.op === 'group_membership.record')
        .map((w) => w.refs?.groupId?.id)
        .sort(),
    ).toEqual(['Early', 'First', 'Late', 'Second', 'Shared']);
    await accounts(f, [second, first]);
    const reordered = await f.map();
    expect(reordered.writes).toEqual(approved.writes);
    await f.review();
    await f.beginCommit();
    expect(
      (await f.commit(reordered)).entities['group_membership']?.created,
    ).toBe(5);
  },
);

dbTest(
  'a new board reopens a conflicting saved season edit before commit and accepts corrected dates',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, []);
    await monday(f, []);
    await f.map();
    const original = await item(f, 'structure.season');
    const edited = {
      name: 'Extended',
      startsOn: '2023-09-01',
      endsOn: '2024-09-15',
    };
    await f.review();
    await f.save([{ reviewItemId: original.id, value: edited }]);
    await f.map();
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(await f.map('job.import.commit')));
    await accounts(f, []);
    await monday(
      f,
      [],
      [
        board,
        {
          ...board,
          boardId: '2',
          name: 'Roster 2024-25',
          seasonLabel: '2024-25',
        },
      ],
    );
    const preview = await f.map();
    const conflict = await item(f, 'structure.season', '/2023-24');
    expect(conflict).toMatchObject({
      status: 'pending',
      blocking: true,
      proposal: edited,
      defaultValue: original.defaultValue,
    });
    expect((await item(f, 'structure.season', '/2024-25')).status).toBe(
      'defaulted',
    );
    await expect(f.commit(preview)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    const corrected = { ...edited, endsOn: '2024-08-31' };
    await f.save([{ reviewItemId: conflict.id, value: corrected }]);
    const fixed = await f.map();
    expect(fixed.writes.find((w) => w.key?.id === '2023-24')?.input).toEqual(
      corrected,
    );
    await f.review();
    await f.beginCommit();
    expect((await f.commit(fixed)).entities.season).toEqual({
      created: 1,
      updated: 1,
      unchanged: 0,
    });
  },
);

dbTest(
  'reordering adjacent seasons changes contact and section chronology without changing the elected identity',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const second = {
      ...board,
      boardId: '2',
      name: 'Roster 2024-25',
      seasonLabel: '2024-25',
    };
    const old = {
      ...roster,
      boardId: second.boardId,
      itemId: '11',
      name: 'Lin LINKED',
      email: 'prior@example.test',
    };
    const singer = {
      ...roster,
      itemId: '12',
      name: 'Jo Example',
      email: 'jo@example.test',
    };
    async function snapshot() {
      await accounts(f, [
        {
          ...account,
          displayName: 'Jo Profile',
          emails: [singer.email],
          voicePart: 'Alto 1',
        },
      ]);
      await monday(
        f,
        [
          { ...roster, email: 'Linked@example.test' },
          old,
          singer,
          { ...singer, boardId: second.boardId, itemId: '13' },
        ],
        [board, second],
      );
    }
    await snapshot();
    await f.map();
    const link = await item(f, 'identity.link');
    const season = await item(f, 'structure.season', '/2023-24');
    await f.review();
    await f.save([
      { reviewItemId: link.id, value: 'same' },
      {
        reviewItemId: season.id,
        value: {
          name: '2025-26',
          startsOn: '2025-09-01',
          endsOn: '2026-08-31',
        },
      },
    ]);
    const edited = await f.map();
    expect(edited.writes.find((w) => w.key?.id === old.itemId)).toMatchObject({
      key: { type: 'monday.item' },
      aliases: [{ id: roster.itemId }],
      input: { givenName: 'Lin', familyName: 'Linked', email: roster.email },
    });
    const assignments = (plan: MappingResult, id: string) =>
      plan.writes.filter(
        (w) =>
          w.op === 'section_assignment.record' &&
          w.refs?.orgPersonId?.id === id,
      );
    const from = '2024-09-01T04:00:00Z';
    const boundary = '2025-09-01T04:00:00Z';
    const to = '2026-09-01T04:00:00Z';
    expect(assignments(edited, old.itemId)).toMatchObject([
      {
        refs: { sectionId: { id: 'S1' } },
        input: { validDuring: { from, to } },
      },
    ]);
    const disagreement = await item(f, 'structure.section_disagreement');
    expect(disagreement.proposal).toMatchObject({ season: '2025-26' });
    await f.review();
    await f.save([{ reviewItemId: disagreement.id, value: 'choirgenius' }]);
    const approved = await f.map();
    expect(assignments(approved, account.accountId)).toMatchObject([
      {
        refs: { sectionId: { id: 'S1' } },
        input: { validDuring: { from, to: boundary } },
      },
      {
        refs: { sectionId: { id: 'Alto 1' } },
        input: { validDuring: { from: boundary, to } },
      },
    ]);
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(approved);
    expect(counts.entities['section_assignment']?.created).toBe(3);
    await f.nextRun(counts);
    await snapshot();
    const replay = await f.map();
    expect(replay.writes).toEqual(approved.writes);
    expect((await f.items()).map((i) => i.proposal)).toContainEqual({
      displayName: old.name,
      emails: [roster.email, old.email],
    });
  },
);

dbTest(
  'the latest approved roster supplies voice order and colors without changing shared keys or unrelated edits',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const voices = (...parts: [string, string][]) => [
      {
        columnId: 'voice',
        title: 'Voice Part',
        labels: parts.map(([label, color], index) => ({
          label,
          color,
          index,
          position: index,
        })),
      },
    ];
    await accounts(f, []);
    await monday(
      f,
      [{ ...roster, boardId: '2' }],
      [
        {
          ...board,
          statusColumns: voices(['Soprano 1', '#112233'], ['S2', '#AABBCC']),
        },
        {
          ...board,
          boardId: '2',
          name: 'Roster 2024-25',
          seasonLabel: '2024-25',
          statusColumns: voices(['S2', '#334455'], ['S1', '#556677']),
        },
      ],
    );
    const initial = await f.map();
    const season = await item(f, 'structure.season', '/2023-24');
    const s1 = await item(f, 'structure.voice_part', '/S1');
    const s2 = await item(f, 'structure.voice_part', '/S2');
    expect(s2.proposal).toEqual({ label: 'S2', color: '#334455' });
    await f.review();
    await f.save([
      {
        reviewItemId: season.id,
        value: {
          name: '2025-26',
          startsOn: '2025-09-01',
          endsOn: '2026-08-31',
        },
      },
      {
        reviewItemId: s1.id,
        value: {
          action: 'section',
          name: 'Soprano 1',
          abbreviation: 'S1',
          parent: 'Soprano',
          color: '#778899',
        },
      },
    ]);
    const edited = await f.map();
    expect(edited.writes.filter((w) => w.refs?.parentSectionId)).toMatchObject([
      {
        key: { id: 'S1' },
        aliases: [{ id: 'Soprano 1' }],
        input: { color: '#778899', sortOrder: 1 },
      },
      { key: { id: 'S2' }, input: { color: '#aabbcc', sortOrder: 2 } },
    ]);
    expect(await item(f, 'structure.voice_part', '/S2')).toMatchObject({
      subjectKey: s2.subjectKey,
      proposal: { label: 'S2', color: '#aabbcc' },
      sortKey: '000002',
    });
    const assignment = (plan: MappingResult) =>
      required(plan.writes.find((w) => w.op === 'section_assignment.record'));
    expect(assignment(edited)).toEqual(assignment(initial));
    await f.review();
    await f.beginCommit();
    await f.commit(edited);
    expect((await f.map('job.import.commit')).writes).toEqual(edited.writes);
  },
);

dbTest(
  'a CG alias edit sets the shared leaf metadata and incompatible explicit choices reopen for correction',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, [account]);
    await monday(f, [roster]);
    await f.map();
    const cg = await item(f, 'structure.voice_part', '/Soprano%201');
    const mondayVoice = await item(f, 'structure.voice_part', '/S1');
    const edit = {
      action: 'section',
      parent: 'Upper',
      name: 'Soprano 1',
      abbreviation: 'U1',
      color: '#113355',
    };
    await f.review();
    await f.save([{ reviewItemId: cg.id, value: edit }]);
    const edited = await f.map();
    expect(
      edited.writes.filter((w) => w.op === 'section.upsert'),
    ).toMatchObject([
      { key: { type: 'import.section_parent', id: 'Upper' } },
      {
        key: { type: 'monday.voice_part', id: 'S1' },
        aliases: [{ type: 'cg.voice_part', id: 'Soprano 1' }],
        refs: { parentSectionId: { id: 'Upper' } },
        input: {
          name: edit.name,
          color: edit.color,
          abbreviation: edit.abbreviation,
        },
      },
    ]);
    await f.review();
    await f.save([
      { reviewItemId: mondayVoice.id, value: { ...edit, color: '#aa0000' } },
    ]);
    const conflict = await f.map();
    expect(conflict.counts.reviews['structure.voice_part']?.pending).toBe(2);
    await expect(f.commit(conflict)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    await f.reset([mondayVoice.id]);
    const fixed = await f.map();
    expect(fixed.writes).toEqual(edited.writes);
    await f.review();
    await f.beginCommit();
    expect((await f.commit(fixed)).entities.section?.created).toBe(2);
  },
);

dbTest(
  'duplicate group and position names reopen all contributing reviews until the administrator renames or drops them',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, [
      {
        ...account,
        labels: ['Volunteers', 'Chorus emails', 'Team'],
        subgroups: ['Volunteers'],
      },
    ]);
    await monday(f, [
      {
        ...roster,
        flags: { ...roster.flags, chorusEmails: true, socialEmails: true },
      },
    ]);
    const initial = await f.map();
    expect(initial.counts.reviews['taxonomy.cg_label']?.pending).toBe(2);
    expect(initial.counts.reviews['taxonomy.cg_subgroup']?.pending).toBe(1);
    expect(initial.counts.reviews['taxonomy.monday_flag']?.pending).toBe(1);
    expect(
      initial.writes.filter((w) => w.op === 'group.upsert').map((w) => w.input),
    ).toEqual([{ name: 'Team' }, { name: 'Social emails' }]);
    await expect(f.commit(initial)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    const subgroup = await item(f, 'taxonomy.cg_subgroup');
    const chorus = await item(f, 'taxonomy.cg_label', '/Chorus%20emails');
    const social = await item(f, 'taxonomy.monday_flag', '/socialEmails');
    const leader = await item(f, 'taxonomy.monday_flag', '/sectionLeader');
    await f.review();
    await f.save([
      {
        reviewItemId: subgroup.id,
        value: { action: 'group', name: 'Volunteer roster' },
      },
      { reviewItemId: chorus.id, value: { action: 'drop' } },
      { reviewItemId: social.id, value: { action: 'group', name: 'Team' } },
      {
        reviewItemId: leader.id,
        value: { action: 'position', name: 'Section Coordinator' },
      },
    ]);
    const conflict = await f.map();
    expect(conflict.counts.reviews['taxonomy.cg_label']?.pending).toBe(1);
    expect(conflict.counts.reviews['taxonomy.monday_flag']?.pending).toBe(3);
    expect(
      await item(f, 'taxonomy.monday_flag', '/socialEmails'),
    ).toMatchObject({
      status: 'pending',
      proposal: { conflictingTarget: { action: 'group', name: 'Team' } },
    });
    await expect(f.commit(conflict)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    const team = await item(f, 'taxonomy.cg_label', '/Team');
    await f.review();
    await f.save([
      { reviewItemId: team.id, value: { action: 'group', name: 'CG team' } },
      // A group and a position can share a name.
      { reviewItemId: leader.id, value: { action: 'position', name: 'Team' } },
    ]);
    const resolved = await f.map();
    expect((await f.items()).filter((i) => i.status === 'pending')).toEqual([]);
    expect(
      resolved.writes.find((w) => w.key?.id === 'socialEmails')?.input,
    ).toEqual({ name: 'Team' });
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(resolved);
    expect(counts.entities['person_group']?.created).toBe(5);
    expect(counts.entities['group_membership']?.created).toBe(5);
    expect(counts.entities.position?.created).toBe(2);
  },
);

dbTest(
  'a same-board merge requires compatible parts or a split and only records each flag and assignment once per season',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, []);
    const flags = { ...roster.flags, chorusEmails: true, sectionLeader: true };
    const first = { ...roster, flags };
    const second = {
      ...roster,
      itemId: '11',
      voicePart: { label: 'A1', index: 1 },
      flags: { ...flags, socialEmails: true },
    };
    await monday(f, [second, first]);
    await f.map();
    const shared = await item(f, 'identity.shared_email');
    await f.review();
    await f.save([{ reviewItemId: shared.id, value: 'same' }]);
    await f.map();
    const partition = await item(f, 'identity.partition');
    const keys = [first, second].map(({ itemId }) => ({
      sourceId: f.mondayId,
      type: 'monday.item',
      id: itemId,
    }));
    await f.review();
    await f.save([{ reviewItemId: partition.id, value: [keys] }]);
    const merged = await f.map();
    expect(
      merged.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toHaveLength(1);
    expect(
      merged.writes.filter((w) => w.op === 'section_assignment.record'),
    ).toHaveLength(0);
    expect(merged.counts.reviews['structure.voice_part']?.pending).toBe(2);
    const alto = await item(f, 'structure.voice_part', '/A1');
    expect(alto).toMatchObject({
      status: 'pending',
      proposal: { conflictingParts: ['S1'] },
    });
    await expect(f.commit(merged)).rejects.toMatchObject({
      code: 'commit_conflict',
    });

    await f.review();
    await f.save([
      { reviewItemId: partition.id, value: keys.map((key) => [key]) },
    ]);
    const split = await f.map();
    expect(split.counts.reviews['structure.voice_part']?.pending).toBe(0);
    expect(
      split.writes.filter((w) => w.op === 'section_assignment.record'),
    ).toHaveLength(2);

    // The administrator can also keep the merge and map both labels to
    // the same leaf. The two checked copies of each flag form one fact.
    await f.review();
    await f.save([
      { reviewItemId: partition.id, value: [keys] },
      {
        reviewItemId: alto.id,
        value: {
          action: 'section',
          name: 'Soprano 1',
          parent: 'Soprano',
          abbreviation: 'S1',
          color: '#883355',
        },
      },
    ]);
    const fixed = await f.map();
    expect(fixed.counts.reviews['structure.voice_part']?.pending).toBe(0);
    expect(
      fixed.writes.filter((w) => w.op === 'section_assignment.record'),
    ).toHaveLength(1);
    expect(
      fixed.writes.filter((w) => w.op === 'group_membership.record'),
    ).toHaveLength(2);
    expect(
      fixed.writes.filter((w) => w.op === 'position_holder.record'),
    ).toHaveLength(1);
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(fixed);
    expect(counts.entities['section_assignment']).toEqual({
      created: 1,
      updated: 0,
      unchanged: 0,
    });
    expect(counts.entities['group_membership']).toEqual({
      created: 2,
      updated: 0,
      unchanged: 0,
    });
    expect(counts.entities['position_holder']).toEqual({
      created: 1,
      updated: 0,
      unchanged: 0,
    });
  },
);

dbTest(
  'a partition cannot split the two retained CG references of one linked administrator',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb);
    const client = await freshDb.app();
    const db = drizzle({ client });
    const admin = required(ORG_A_PEOPLE[0]).id;
    const ref = schema.externalRef;
    const records = [
      account,
      { ...account, accountId: '21', nickname: 'Other' },
    ];
    const keys = records.map(({ accountId }) => ({
      sourceId: f.cgId,
      type: 'cg.account',
      id: accountId,
    }));
    const refs = keys.map((key, index) => ({
      orgId: ORG_A,
      id: uuidv7(f.clock),
      sourceId: key.sourceId,
      externalType: key.type,
      externalId: key.id,
      entityType: 'org_person',
      entityId: admin,
      createdAsAlias: index > 0,
    }));
    await asTenant(client, ORG_A, () => db.insert(ref).values(refs));
    await f.wipe({ org_person: [admin], external_ref: refs.map((r) => r.id) });
    await accounts(f, records);
    await f.map();
    const partition = await item(f, 'identity.partition');
    expect(partition.defaultValue).toEqual([keys]);
    expect(partition.proposal).toMatchObject({ linked: [[0, 1]] });
    expect(JSON.stringify(partition.proposal)).not.toContain(admin);
    await f.review();
    await f.save([
      { reviewItemId: partition.id, value: keys.map((key) => [key]) },
    ]);
    const split = await f.map();
    expect((await item(f, 'identity.partition')).status).toBe('pending');
    expect(
      split.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toHaveLength(1);
    await expect(f.commit(split)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    await f.save([{ reviewItemId: partition.id, value: [keys] }]);
    const corrected = await f.map();
    expect(corrected.counts.reviews['identity.partition']?.decided).toBe(1);
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(corrected);
    expect(counts.entities['org_person']).toEqual({
      created: 0,
      updated: 0,
      unchanged: 1,
    });
    const after = await asTenant(client, ORG_A, () =>
      db
        .select({ id: ref.id, entityId: ref.entityId })
        .from(ref)
        .where(and(eq(ref.orgId, ORG_A), eq(ref.externalType, 'cg.account')))
        .orderBy(ref.externalId),
    );
    expect(after).toEqual(refs.map(({ id, entityId }) => ({ id, entityId })));
  },
);

dbTest(
  'a standalone section cannot duplicate a parent name or become its own parent',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, [{ ...account, voicePart: 'Solo' }]);
    await monday(f, [roster]);
    await f.map();
    const solo = await item(f, 'structure.voice_part', '/Solo');
    const value = {
      action: 'section',
      name: 'Solo',
      abbreviation: 'SO',
      color: '#123456',
    };
    await f.review();
    await f.save([
      { reviewItemId: solo.id, value: { ...value, name: 'Soprano' } },
    ]);
    const duplicate = await f.map();
    expect(duplicate.counts.reviews['structure.voice_part']?.pending).toBe(2);
    expect(
      (await item(f, 'structure.voice_part', '/S1')).proposal,
    ).toMatchObject({
      conflictingParent: 'Soprano',
    });
    expect(
      duplicate.writes.filter((w) => w.op === 'section.upsert'),
    ).toHaveLength(0);
    await expect(f.commit(duplicate)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    await f.save([
      { reviewItemId: solo.id, value: { ...value, parent: 'Solo' } },
    ]);
    const self = await f.map();
    expect(self.counts.reviews['structure.voice_part']?.pending).toBe(1);
    expect(
      (await item(f, 'structure.voice_part', '/Solo')).proposal,
    ).toMatchObject({
      conflictingParent: 'Solo',
    });
    await expect(f.commit(self)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    await f.save([{ reviewItemId: solo.id, value }]);
    const fixed = await f.map();
    expect(fixed.counts.reviews['structure.voice_part']?.pending).toBe(0);
    await f.review();
    await f.beginCommit();
    expect((await f.commit(fixed)).entities.section?.created).toBe(3);
  },
);

dbTest(
  'a legacy run pins reviewed org settings across decision changes and partial commit retries',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, []);
    await monday(f, [
      { ...roster, flags: { ...roster.flags, chorusEmails: true } },
    ]);
    const initial = await f.map();
    const ensemble = await item(f, 'structure.ensemble');
    const history = initial.writes.find(
      (w) => w.op === 'section_assignment.record',
    );
    expect(history?.input).toMatchObject({
      validDuring: { from: '2023-09-01T04:00:00Z' },
    });
    await f.review();
    const name = 'Approved Ensemble';
    await f.save([{ reviewItemId: ensemble.id, value: { name } }]);
    await f.updateOrg('After preview', 'Europe/London');
    const approved = await f.map();
    expect(
      approved.writes.find((w) => w.op === 'ensemble.upsert')?.input,
    ).toMatchObject({ name });
    expect(approved.writes).toContainEqual(history);
    await f.review();
    await f.beginCommit();
    await f.updateOrg('After approval', 'UTC');
    const before = await f.map('job.import.commit');
    expect(before.writes).toEqual(approved.writes);
    expect(before.reviewRevision).toEqual(approved.reviewRevision);
    await f.commit({
      ...before,
      writes: before.writes.filter((w) => w.stage !== 'taxonomy'),
    });
    await f.updateOrg('After first batch', 'America/Los_Angeles');
    const retry = await f.map('job.import.commit');
    expect(retry.writes).toEqual(approved.writes);
    expect(retry.reviewRevision).toEqual(approved.reviewRevision);
    const counts = await f.commit(retry);
    expect(counts.entities['section_assignment']?.unchanged).toBe(1);
    expect(counts.entities['group_membership']?.created).toBe(1);
  },
);

dbTest(
  'a new bulk import after a wipe starts CG-only facts at the new run instant',
  async ({ freshDb }) => {
    const earlier = SYNTHETIC_NOW.subtract({ hours: 24 });
    const f = await peopleFixture(freshDb, undefined, earlier);
    await accounts(f, [account]);
    const first = await f.map();
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(first));
    await f.wipe();
    await accounts(f, [account]);
    const replay = await f.map();
    for (const [plan, instant] of [
      [first, earlier],
      [replay, SYNTHETIC_NOW],
    ] as const) {
      const facts = plan.writes.filter((w) => w.op.endsWith('.record'));
      expect(facts).toHaveLength(2);
      for (const fact of facts)
        expect(fact.input).toEqual({
          validDuring: { from: instant.toString(), to: null },
        });
    }
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(replay);
    expect(counts.entities['section_assignment']?.created).toBe(1);
    expect(counts.entities['group_membership']?.created).toBe(1);
  },
);

dbTest(
  'a surviving alias keeps the approved assignment and previews every address through repeated wipes and the original key’s return',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const client = await freshDb.app();
    const db = drizzle({ client });
    const admin = required(ORG_A_PEOPLE[0]).id;
    const ref = schema.externalRef;
    const original = {
      ...board,
      boardId: '2',
      name: 'Roster 2022-23',
      seasonLabel: '2022-23',
    };
    const oldRow = { ...roster, boardId: original.boardId, itemId: '9' };
    const base = {
      orgId: ORG_A,
      sourceId: f.mondayId,
      externalType: 'monday.item',
      entityType: 'org_person',
      entityId: admin,
    };
    await asTenant(client, ORG_A, () =>
      db.insert(ref).values([
        {
          ...base,
          id: uuidv7(f.clock),
          externalId: oldRow.itemId,
          personPrimary: true,
        },
        {
          ...base,
          id: uuidv7(f.clock),
          externalId: roster.itemId,
          createdAsAlias: true,
        },
      ]),
    );
    const secondary = 'secondary@example.test';
    const cg = {
      ...account,
      labels: [],
      voicePart: 'Alto 1',
      emails: [secondary, ...account.emails],
      phones: ['555-0101'],
    };
    await accounts(f, [cg]);
    await monday(f, [roster]);
    const first = await f.map();
    expect(first.counts.reviews['identity.email_match']?.defaulted).toBe(1);
    expect(first.counts.reviews['people.emails']).toBeUndefined();
    const choice = await item(f, 'structure.section_disagreement');
    await f.review();
    await f.save([{ reviewItemId: choice.id, value: 'choirgenius' }]);
    const approved = await f.map();
    const assignment = required(
      approved.writes.find((w) => w.refs?.sectionId?.id === 'Alto 1'),
    );
    expect(assignment.refs?.orgPersonId?.id).toBe(roster.itemId);
    await f.review();
    await f.beginCommit();
    let counts = await f.commit(approved);
    expect((await f.map('job.import.commit')).reviewRevision).toBe(
      approved.reviewRevision,
    );

    for (const returning of [false, true]) {
      await f.nextRun(counts);
      const retained = await asTenant(client, ORG_A, () =>
        db
          .select({
            id: ref.id,
            alias: ref.createdAsAlias,
            primary: ref.personPrimary,
            key: ref.externalId,
          })
          .from(ref)
          .where(
            and(
              eq(ref.orgId, ORG_A),
              eq(ref.entityType, 'org_person'),
              eq(ref.entityId, admin),
            ),
          ),
      );
      expect(retained).toHaveLength(3);
      expect(retained.filter((r) => r.primary)).toMatchObject([
        { key: roster.itemId, alias: true },
      ]);
      await f.wipe({
        org_person: [admin],
        external_ref: retained.map((r) => r.id),
      });
      await accounts(f, [cg]);
      await monday(
        f,
        returning ? [oldRow, roster] : [roster],
        returning ? [original, board] : [board],
      );
      const replay = await f.map();
      expect(replay.writes).toContainEqual(assignment);
      expect(
        replay.counts.reviews['structure.section_disagreement']?.decided,
      ).toBe(1);
      expect(replay.counts.reviews['identity.email_match']).toBeUndefined();
      const preview = await item(f, 'people.emails');
      expect(preview).toMatchObject({
        blocking: false,
        status: 'defaulted',
        defaultValue: 'first',
      });
      expect(preview.proposal).toEqual({
        displayName: roster.name,
        emails: [...account.emails, secondary],
      });
      expect(
        JSON.stringify([
          preview.subjectKey,
          preview.sortKey,
          preview.defaultValue,
        ]),
      ).not.toContain('@');
      expect(JSON.stringify(replay.writes)).not.toContain(secondary);
      await f.review();
      await expect(
        f.save([{ reviewItemId: preview.id, value: 'first' }]),
      ).rejects.toMatchObject({ code: 'invalid_value' });
      await f.beginCommit();
      counts = await f.commit(replay);
    }
    const decisions = await asTenant(client, ORG_A, () =>
      db
        .select()
        .from(schema.importDecision)
        .where(eq(schema.importDecision.orgId, ORG_A)),
    );
    expect(decisions).toHaveLength(1);
    expect(JSON.stringify(decisions)).not.toContain('@');
  },
);

dbTest(
  'invalid group names require rename or drop and unbounded catalog labels can still be mapped and replayed',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb);
    const label = 'x'.repeat(121);
    const subgroup = 'y'.repeat(121);
    const long = '漢'.repeat(300);
    const max = 'z'.repeat(120);
    const voice = 'v'.repeat(513);
    await accounts(f, [
      {
        ...account,
        labels: [label, max],
        subgroups: [subgroup, long],
        voicePart: voice,
      },
    ]);
    const preview = await f.map();
    expect(preview.counts.reviews['taxonomy.cg_label']).toMatchObject({
      pending: 1,
      defaulted: 1,
    });
    expect(preview.counts.reviews['taxonomy.cg_subgroup']?.pending).toBe(2);
    const rename = await item(f, 'taxonomy.cg_label', label);
    const drop = await item(f, 'taxonomy.cg_subgroup', subgroup);
    const shorten = required(
      (await f.items()).find((i) =>
        i.subjectKey.includes('cg.subgroup.digest'),
      ),
    );
    for (const [review, name] of [
      [rename, label],
      [drop, subgroup],
      [shorten, long],
    ] as const) {
      expect(review).toMatchObject({
        status: 'pending',
        blocking: true,
        proposal: { name, invalidName: true },
        defaultValue: { action: 'drop' },
      });
    }
    const part = await item(f, 'structure.voice_part');
    expect(part.proposal).toMatchObject({ label: voice });
    expect(part.subjectKey).toContain('cg.voice_part.digest/');
    await expect(f.commit(preview)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.review();
    await expect(
      f.save([
        { reviewItemId: rename.id, value: { action: 'group', name: label } },
      ]),
    ).rejects.toMatchObject({ code: 'invalid_value' });
    await f.save([
      {
        reviewItemId: rename.id,
        value: { action: 'group', name: 'Volunteers' },
      },
      { reviewItemId: drop.id, value: { action: 'drop' } },
      {
        reviewItemId: shorten.id,
        value: { action: 'group', name: 'Fundraisers' },
      },
      {
        reviewItemId: part.id,
        value: {
          action: 'section',
          name: 'Solo',
          abbreviation: 'SO',
          color: '#112233',
        },
      },
    ]);
    const approved = await f.map();
    expect(
      approved.writes
        .filter((w) => w.op === 'group.upsert')
        .map((w) => w.input),
    ).toEqual([{ name: 'Volunteers' }, { name: max }, { name: 'Fundraisers' }]);
    expect(approved.counts.reviews['taxonomy.cg_label']?.decided).toBe(1);
    expect(approved.counts.reviews['taxonomy.cg_subgroup']?.decided).toBe(2);
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(approved);
    expect(counts.entities['group_membership']?.created).toBe(3);
    expect(counts.entities['section_assignment']?.created).toBe(1);
    expect((await f.map('job.import.commit')).writes).toEqual(approved.writes);
  },
);

const auditionBoard = {
  boardId: '2',
  name: 'Auditions',
  role: 'auditions',
  state: 'active',
  groups: [],
  statusColumns: [],
  cycles: [],
} satisfies MondayBoard;

function person(plan: MappingResult, id: string) {
  return required(
    plan.writes.find((w) => w.op === 'org_person.upsert' && w.key?.id === id),
  );
}

dbTest(
  'with no roster, profile emails skip invalid CG and audition addresses on preview and replay',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const snapshot = async () => {
      await accounts(f, [
        {
          ...account,
          emails: ['bad..address@example.test', 'valid@example.test'],
        },
        {
          ...account,
          accountId: '21',
          displayName: 'Pat Example',
          emails: ['pat@example.test'],
        },
      ]);
      const audition = {
        boardId: auditionBoard.boardId,
        groupId: 'synthetic',
        groupTitle: 'Auditions',
        auditionDate: '2035-09-10',
      };
      await monday(
        f,
        [],
        [board, auditionBoard],
        [
          {
            ...audition,
            itemId: '31',
            name: 'Pat EXAMPLE',
            email: 'bad..pat@example.test',
          },
          {
            ...audition,
            itemId: '32',
            name: 'Jo Example',
            email: 'bad..jo@example.test',
          },
        ],
      );
    };
    await snapshot();
    await f.map();
    const pair = await item(f, 'identity.link');
    await f.review();
    await f.save([{ reviewItemId: pair.id, value: 'same' }]);
    const approved = await f.map();
    expect(person(approved, '20').input).toMatchObject({
      email: 'valid@example.test',
    });
    expect(person(approved, '21').input).toMatchObject({
      email: 'pat@example.test',
    });
    expect(person(approved, '32').input).not.toHaveProperty('email');
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(approved);
    await f.nextRun(counts);
    await snapshot();
    expect((await f.map()).writes).toEqual(approved.writes);
  },
);

dbTest(
  'rosters outrank later, same-season and undated auditions through season edits and replay while CG names win',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const singers = [
      ['Lin', { auditionDate: '2026-09-10' }],
      ['Pat', { auditionDate: '2024-03-15' }],
      ['Sam', {}],
      ['Jo', { inquiryDate: '2026-09-10' }],
    ] as const;
    const rows = singers.map(([name], index) => ({
      ...roster,
      itemId: String(index + 1) + '0',
      name: name + ' Example',
      email: name.toLowerCase() + '.prior@example.test',
    }));
    const auditions = singers.map(([name, dates], index) => ({
      boardId: auditionBoard.boardId,
      itemId: String(index + 1) + '1',
      name: name + ' EXAMPLE',
      email: name.toLowerCase() + '.current@example.test',
      groupId: 'synthetic',
      groupTitle: 'Auditions',
      ...dates,
    }));
    async function snapshot() {
      await accounts(f, [
        {
          ...account,
          accountId: '50',
          displayName: 'Chris Profile',
          emails: ['jo.prior@example.test'],
          labels: [],
        },
      ]);
      await monday(f, rows, [board, auditionBoard], auditions);
    }
    await snapshot();
    await f.map();
    const links = (await f.items()).filter((i) => i.kind === 'identity.link');
    expect(links).toHaveLength(4);
    for (const link of links) {
      expect(link).toMatchObject({
        status: 'pending',
        defaultValue: 'different',
        proposal: { reason: 'name_email_mismatch' },
      });
    }
    await f.review();
    await f.save(links.map((i) => ({ reviewItemId: i.id, value: 'same' })));
    const approved = await f.map();
    expect(person(approved, '10').aliases).toMatchObject([{ id: '11' }]);
    for (const [id, name] of [
      ['10', 'Lin'],
      ['20', 'Pat'],
      ['30', 'Sam'],
    ] as const) {
      expect(person(approved, id).input).toMatchObject({
        givenName: name,
        familyName: 'Example',
        email: name.toLowerCase() + '.prior@example.test',
      });
    }
    expect(person(approved, '50').input).toMatchObject({
      givenName: 'Chris',
      familyName: 'Profile',
      email: 'jo.prior@example.test',
    });
    // Crossing the audition date cannot change the roster preference,
    // reopen the match or change its elected key.
    const season = await item(f, 'structure.season');
    async function moveEnd(endsOn: string) {
      await f.review();
      await f.save([
        {
          reviewItemId: season.id,
          value: {
            name: '2023-24',
            startsOn: '2023-09-01',
            endsOn,
          },
        },
      ]);
      return f.map();
    }
    const tied = await moveEnd('2026-09-10');
    expect(person(tied, '10')).toEqual(person(approved, '10'));
    const after = await moveEnd('2026-09-09');
    expect(after.counts.reviews['identity.link']?.decided).toBe(4);
    expect(person(after, '10')).toEqual(person(approved, '10'));
    await f.review();
    await f.beginCommit();
    const counts = await f.commit(after);
    expect((await f.map('job.import.commit')).writes).toEqual(after.writes);
    await f.nextRun(counts);
    await snapshot();
    const replay = await f.map();
    expect(person(replay, '10')).toEqual(person(approved, '10'));
    expect(
      (await f.items())
        .filter((i) => i.kind === 'people.emails')
        .map((i) => i.proposal),
    ).toContainEqual({
      displayName: 'Lin Example',
      emails: ['lin.prior@example.test', 'lin.current@example.test'],
    });
  },
);

dbTest(
  'without a roster, invalid CG and audition emails fall through to a valid address or no email',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await accounts(f, [
      {
        ...account,
        emails: [
          'bad..address@example.test',
          'Ｂad@example.test',
          'Good@Example.test',
        ],
      },
      {
        ...account,
        accountId: '21',
        displayName: 'Other Example',
        emails: ['Ｓhared@example.test', 'fallback@example.test'],
      },
    ]);
    const audition = {
      boardId: auditionBoard.boardId,
      itemId: '11',
      name: 'Other Example',
      email: 'Ｓhared@example.test',
      groupId: 'synthetic',
      groupTitle: 'Auditions',
    };
    await monday(
      f,
      [],
      [auditionBoard],
      [
        audition,
        {
          ...audition,
          itemId: '12',
          name: 'Another Person',
          email: 'invalid..only@example.test',
        },
      ],
    );
    const plan = await f.map();
    expect(person(plan, '20').input).toMatchObject({
      email: 'good@example.test',
    });
    expect(person(plan, '21')).toMatchObject({
      aliases: [{ id: '11' }],
      input: { email: 'fallback@example.test' },
    });
    expect(person(plan, '12').input).toEqual({
      givenName: 'Another',
      familyName: 'Person',
    });
    await f.review();
    await f.beginCommit();
    expect((await f.commit(plan)).entities.org_person?.created).toBe(3);
  },
);

dbTest(
  'a missing or invalid roster email falls back to older rosters, auditions and CG independently of the name',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    const older = {
      ...board,
      boardId: '3',
      name: 'Roster 2022-23',
      seasonLabel: '2022-23',
    };
    const singers = [
      ['Lin', undefined, 'lin.audition@example.test'],
      ['Pat', 'invalid', 'pat.audition@example.test'],
      ['Sam', 'sam..roster@example.test', 'sam.audition@example.test'],
      ['Jo', undefined, 'jo..audition@example.test'],
      ['Kay', undefined, undefined],
      ['Ari', 'Ａri.audition@example.test', 'ari.audition@example.test'],
    ] as const;
    const withoutEmail = { ...roster };
    delete withoutEmail.email;
    const rows = singers.map(([name, email], index) => ({
      ...withoutEmail,
      itemId: String(index + 1) + '0',
      name: name + ' Example',
      ...(email && { email }),
    }));
    const auditions = singers.map(([name, , email], index) => ({
      boardId: auditionBoard.boardId,
      itemId: String(index + 1) + '1',
      name: name + ' EXAMPLE',
      ...(email && { email }),
      groupId: 'synthetic',
      groupTitle: 'Auditions',
      auditionDate: '2035-09-10',
    }));
    await accounts(f, [
      {
        ...account,
        accountId: '99',
        displayName: 'Jo Example',
        nickname: 'Jay',
        emails: ['jo.cg@example.test'],
      },
    ]);
    await monday(
      f,
      [
        ...rows,
        {
          ...roster,
          boardId: older.boardId,
          itemId: '32',
          name: 'Sam EXAMPLE',
          email: 'sam.older@example.test',
        },
        {
          ...roster,
          boardId: older.boardId,
          itemId: '62',
          name: 'Ari EXAMPLE',
          email: 'ari.older@example.test',
        },
      ],
      [older, board, auditionBoard],
      auditions,
    );
    await f.map();
    const links = (await f.items()).filter((i) => i.kind === 'identity.link');
    await f.review();
    await f.save(links.map((i) => ({ reviewItemId: i.id, value: 'same' })));
    const approved = await f.map();
    expect(
      approved.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toHaveLength(singers.length);
    const client = await freshDb.app();
    const cluster = schema.importReviewCluster;
    const cards = await asTenant(client, ORG_A, () =>
      drizzle({ client })
        .select({ card: cluster.preview })
        .from(cluster)
        .where(
          and(eq(cluster.orgId, ORG_A), eq(cluster.runId, approved.runId)),
        ),
    );
    expect(cards).toHaveLength(singers.length);
    for (const { card } of cards) {
      expect(card.emails[0]).toEqual(
        ProfileFields.parse(person(approved, card.clusterKey.id).input).email,
      );
    }
    for (const [id, givenName, email] of [
      ['10', 'Lin', 'lin.audition@example.test'],
      ['20', 'Pat', 'pat.audition@example.test'],
      ['30', 'Sam', 'sam.older@example.test'],
      ['60', 'Ari', 'ari.older@example.test'],
    ] as const) {
      expect(person(approved, id).input).toEqual({
        givenName,
        familyName: 'Example',
        email,
      });
    }
    expect(person(approved, '99').input).toMatchObject({
      preferredName: 'Jay',
      email: 'jo.cg@example.test',
    });
    expect(person(approved, '50').input).toEqual({
      givenName: 'Kay',
      familyName: 'Example',
    });
    await f.review();
    await f.beginCommit();
    expect((await f.commit(approved)).entities['org_person']?.created).toBe(
      singers.length,
    );
  },
);
