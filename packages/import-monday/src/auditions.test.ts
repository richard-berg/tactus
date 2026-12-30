import { Temporal } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { ChoirGeniusRecords, MondayRecords } from '@tactus/domain';
import {
  auditionsStage,
  auditionWriters,
  peopleStages,
  peopleWriters,
  type MappingResult,
} from '@tactus/import';
import { peopleFixture } from '@tactus/import/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { generateOrg } from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { fakeMonday } from './fixtures/fake-monday.ts';
import { renderMonday } from './fixtures/render.ts';
import { mondayConnector } from './index.ts';
import type { Item } from './protocol.ts';

function required<T>(value: T | undefined | null): T {
  if (value == null) throw new Error('Missing synthetic audition fixture');
  return value;
}

const offered = 'Membership Offered';
const group = '2025-26 Auditions';
const labels = ['Accepted', 'Waitlist', 'Rejected', 'Cancelled', offered];

function scenario(note: string) {
  const monday = renderMonday(
    generateOrg({
      seed: 'applicants',
      shape: 'tiny',
      anchor: Temporal.Instant.from('2025-01-20T00:00Z'),
    }),
  );
  const roster = required(
    monday.boards.find((b) => b.name === 'Roster 2023-24'),
  );
  const member = required(roster.items[0]);
  member.name = 'Robin Roster';
  const shared = required(
    member.column_values.find((v) => v.id === 'email')?.email,
  );
  roster.items = [member];
  const board = required(monday.boards.find((b) => b.name === 'Auditions'));
  monday.boards = [roster, board];
  board.groups = [
    { id: 'season', title: group, position: '100' },
    { id: 'misc', title: 'Misc', position: '200' },
  ];
  const sample = required(board.items[0]);
  function applicant(id: string, label?: string, date = '', time = ''): Item {
    const item = structuredClone(sample);
    item.id = id;
    item.name = 'Applicant ' + id;
    item.group = { id: id === '19' ? 'misc' : 'season' };
    const column = (key: string) =>
      required(item.column_values.find((v) => v.id === key));
    column('email').email =
      id === '10' ? shared.toUpperCase() : 'applicant' + id + '@example.test';
    Object.assign(column('voice'), { label: 'S1', index: 0 });
    Object.assign(column('result'), {
      label: label ?? null,
      index: label ? labels.indexOf(label) : null,
    });
    Object.assign(column('date'), { date, time });
    column('inquired').date = '2025-01-20';
    column('notes').text = note;
    return item;
  }
  board.items = [
    ...labels.map((label, i) =>
      applicant(String(10 + i), label, '2025-06-01', '14:30:00'),
    ),
    applicant('15', undefined, '2026-10-31'),
    applicant('16', undefined, '2026-10-31', '08:35:00'),
    applicant('17'),
    applicant('18', undefined, '2026-10-31', '08:34:56.123456'),
    applicant('19', 'Accepted'),
  ];
  return { monday, member, shared, board, applicant };
}

async function setup(freshDb: FreshDb) {
  const note = canary('audition-note');
  const token = canary('token');
  const data = scenario(note);
  const f = await peopleFixture(freshDb, data.monday.workspaceId, {
    stages: [...peopleStages, auditionsStage],
    writers: [...peopleWriters, ...auditionWriters],
  });
  const logs = captureLogs();
  const log = createLogger({
    clock: f.clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  async function fetch() {
    await f.snapshot.writer(f.cgId, ChoirGeniusRecords).close();
    const fake = fakeMonday(data.monday, { clock: f.clock, token });
    const writer = f.snapshot.writer(f.mondayId, MondayRecords);
    await mondayConnector.fetch(
      {
        config: f.config,
        credentials: { token },
        signal: new AbortController().signal,
        clock: f.clock,
        http: fake.http,
        log,
        sleep: () => Promise.resolve(),
        progress: () => {},
      },
      writer,
    );
    await writer.close();
  }
  const client = await freshDb.app();
  const rows = (orgId = ORG_A) =>
    asTenant(
      client,
      orgId,
      async () =>
        (
          await client.query<{
            item: string;
            person: string;
            given_name: string;
            family_name: string | null;
            email: string | null;
            stage: string;
            category: string;
            bio: string;
            custom: Record<string, string>;
            audition_notes: string;
          }>(
            `select a.external_id as item, p.id as person, p.given_name,
              p.family_name, p.email, p.bio, p.custom,
              d.name as stage, d.category, x.audition_notes,
              s.name as season, v.abbreviation as voice,
              a.entity_id <> m.entity_id as distinct_ids,
              exists(select 1 from section_assignment h
                     where h.org_id=$1 and h.org_person_id=p.id) as roster
         from external_ref a
         join audition x on x.org_id=a.org_id and x.id=a.entity_id
         join external_ref m on m.org_id=a.org_id and m.source_id=a.source_id
           and m.external_type='monday.item' and m.external_id=a.external_id
           and m.entity_type='org_person' and m.entity_id=x.org_person_id
         join org_person p on p.org_id=m.org_id and p.id=m.entity_id
         join audition_stage_def d on d.org_id=x.org_id and d.id=x.audition_stage_def_id
         join season s on s.org_id=x.org_id and s.id=x.season_id
         left join section v on v.org_id=x.org_id and v.id=x.section_id
        where a.org_id=$1 and a.external_type='monday.audition' and a.entity_type='audition'
        order by a.external_id`,
            [orgId],
          )
        ).rows,
    );
  const events = () =>
    asTenant(
      client,
      ORG_A,
      async () =>
        (
          await client.query<{ type: string; payload: unknown }>(
            "select type,payload from domain_event where org_id=$1 and source='import'",
            [ORG_A],
          )
        ).rows,
    );
  const definitions = () =>
    asTenant(
      client,
      ORG_A,
      async () =>
        (
          await client.query<Record<string, unknown>>(
            'select key,label,entity,type,data_class,visibility,member_editable from custom_field_def where org_id=$1 order by key',
            [ORG_A],
          )
        ).rows,
    );
  return { ...f, ...data, note, token, logs, fetch, rows, events, definitions };
}

type Review = Awaited<
  ReturnType<Awaited<ReturnType<typeof setup>>['items']>
>[number];
function review(items: Review[], kind: string, subject: string) {
  return required(
    items.find(
      (i) =>
        i.kind === kind &&
        i.subjectKey.endsWith('/' + encodeURIComponent(subject)),
    ),
  );
}
function audition(plan: MappingResult, id: string) {
  return required(
    plan.writes.find(
      (w) => w.key?.type === 'monday.audition' && w.key.id === id,
    ),
  );
}

function setText(item: Item, column: string, value: string) {
  required(item.column_values.find((v) => v.id === column)).text = value;
}

for (const [column, max] of [
  ['bio', 2_000],
  ['website', 2_000],
  ['heard', 2_000],
  ['notes', 10_000],
] as const) {
  for (const [problem, invalid] of [
    ['oversized text', (marker: string) => marker.padEnd(max + 1, 'x')],
    ['embedded NUL', (marker: string) => marker + '\0end'],
    ['unpaired surrogate', (marker: string) => marker + '\ud800end'],
  ] as const) {
    dbTest(
      'invariant 10: ' +
        problem +
        ' in audition ' +
        column +
        ' fails before preview without disclosing the value',
      async ({ freshDb }) => {
        const f = await setup(freshDb);
        const item = f.applicant('10', 'Accepted');
        const marker = canary(column);
        setText(item, column, invalid(marker));
        f.board.items = [item];
        await f.fetch();
        const failure: unknown = await f.map().then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failure).toMatchObject({
          code: 'unexpected_response',
          message: 'Unexpected import source response',
        });
        expect(await f.items()).toEqual([]);
        expect(await f.events()).toEqual([]);
        expectNoCanaries([failure, f.logs.text()], [marker, f.note, f.token]);
      },
    );
  }
}

dbTest(
  'invariant 10: malformed audition decisions reject the whole batch before JSONB storage without exposing text',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.fetch();
    await f.map();
    const items = await f.items();
    const result = review(items, 'auditions.result_label', offered);
    const season = review(items, 'auditions.group_season', 'Misc');
    const fields = review(items, 'auditions.custom_fields', 'default');
    const other = review(items, 'auditions.result_label', 'Accepted');
    const marker = canary('decision');
    await f.review();
    for (const invalid of [marker + '\0end', marker + '\ud800end']) {
      const field = { action: 'field', label: invalid };
      const drop = { action: 'drop' };
      for (const answer of [
        {
          reviewItemId: result.id,
          value: { name: invalid, category: 'accepted' },
        },
        { reviewItemId: season.id, value: { seasonName: invalid } },
        {
          reviewItemId: fields.id,
          value: { website: field, heard_about: drop },
        },
        {
          reviewItemId: fields.id,
          value: { website: drop, heard_about: field },
        },
      ]) {
        const failure: unknown = await f
          .save([{ reviewItemId: other.id, value: other.defaultValue }, answer])
          .catch((error: unknown) => error);
        expectNoCanaries(failure, [marker, f.note, f.token]);
        expect(failure).toMatchObject({
          code: 'invalid_value',
          status: 422,
          problemDetails: { index: 1 },
        });
      }
    }
    expect(await f.items()).toEqual(items);
    expectNoCanaries(
      [await f.events(), f.logs.text()],
      [marker, f.note, f.token],
    );
  },
);

dbTest(
  'preview validates only selected values after saved group and custom field exclusions',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const kept = f.applicant('10', 'Accepted');
    const skipped = f.applicant('19', 'Accepted');
    f.board.items = [kept, skipped];
    await f.fetch();
    await f.map();
    const items = await f.items();
    await f.review();
    await f.save([
      {
        reviewItemId: review(items, 'auditions.group_season', 'Misc').id,
        value: { action: 'skip' },
      },
      {
        reviewItemId: review(items, 'auditions.custom_fields', 'default').id,
        value: { website: { action: 'drop' }, heard_about: { action: 'drop' } },
      },
    ]);
    const first = await f.map();
    await f.review();
    await f.beginCommit();
    await f.nextRun(await f.commit(first));
    await f.wipe();

    const discarded = canary('discarded');
    setText(skipped, 'notes', (discarded + '\0end').padEnd(10_001, 'x'));
    setText(skipped, 'bio', (discarded + '\ud800end').padEnd(2_001, 'x'));
    setText(kept, 'website', (discarded + '\0end').padEnd(2_001, 'x'));
    setText(kept, 'heard', (discarded + '\udc00end').padEnd(2_001, 'x'));
    // Valid surrogate pairs must round-trip without changing the length limits.
    const bio = '\u{1f310}'.padEnd(2_000, 'b');
    const notes = (f.note + '\u{1f310}').padEnd(10_000, 'x');
    setText(kept, 'bio', bio);
    setText(kept, 'notes', notes);
    await f.fetch();
    const plan = await f.map();
    expectNoCanaries([plan, await f.items(), f.logs.text()], [discarded]);
    await f.review();
    await f.beginCommit();
    await f.commit(plan);
    expect(await f.rows()).toMatchObject([
      { item: '10', bio, audition_notes: notes, custom: {} },
    ]);
    expect(await f.definitions()).toEqual([]);
    expectNoCanaries(
      [await f.events(), await f.items(), f.logs.text()],
      [f.note, discarded],
    );
  },
);

dbTest(
  'invariant 10: reviewed auditions use local dates, distinct person and audition keys, and private notes on commit and replay',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.fetch();
    const preview = await f.map();
    expect(await f.map()).toEqual(preview);
    const items = await f.items();
    const result = (label: string) =>
      review(items, 'auditions.result_label', label);
    const misc = review(items, 'auditions.group_season', 'Misc');
    expect(items.filter((r) => r.status === 'pending')).toEqual([
      misc,
      result(offered),
    ]);
    for (const [name, category] of [
      ['Accepted', 'accepted'],
      ['Waitlist', 'waitlisted'],
      ['Rejected', 'declined'],
      ['Cancelled', 'withdrawn'],
    ] as const) {
      expect(result(name)).toMatchObject({
        blocking: false,
        status: 'defaulted',
        defaultValue: { name, category },
      });
    }
    expect(result(offered)).toMatchObject({
      blocking: true,
      defaultValue: { name: offered, category: 'accepted' },
    });
    expect(review(items, 'auditions.group_season', group)).toMatchObject({
      blocking: false,
      defaultValue: { seasonName: '2025-26' },
    });
    // The 2025 audition matches by case-folded email. The 2023-24 roster
    // still supplies the elected identity, name and email.
    expect(
      preview.writes.find(
        (w) => w.op === 'org_person.upsert' && w.key?.id === f.member.id,
      ),
    ).toMatchObject({
      key: { type: 'monday.item', id: f.member.id },
      aliases: [{ type: 'monday.item', id: '10' }],
      input: { givenName: 'Robin', familyName: 'Roster', email: f.shared },
    });
    expect(audition(preview, '10')).toMatchObject({
      input: {
        inquiredAt: '2025-01-20T05:00:00Z',
        scheduledAt: '2025-06-01T18:30:00Z',
        auditionNotes: f.note,
      },
      refs: {
        orgPersonId: { type: 'monday.item', id: f.member.id },
        seasonId: { id: '2025-26' },
        sectionId: { id: 'S1' },
        auditionStageDefId: { type: 'monday.audition_result', id: 'Accepted' },
      },
    });
    expect(audition(preview, '15').input).toMatchObject({
      scheduledAt: '2026-10-31T04:00:00Z',
    });
    expect(audition(preview, '18').input).toMatchObject({
      scheduledAt: SYNTHETIC_NOW.toString(),
    });
    await f.review();
    await expect(f.beginCommit()).rejects.toMatchObject({
      code: 'review_pending',
    });
    await f.save([
      {
        reviewItemId: result(offered).id,
        value: { name: offered, category: 'waitlisted' },
      },
      { reviewItemId: misc.id, value: { action: 'skip' } },
    ]);
    const plan = await f.map();
    expect(plan.writes.filter((w) => w.op === 'audition.upsert')).toHaveLength(
      9,
    );
    expect(
      plan.writes.some(
        (w) => w.stage === 'auditions' && w.refs?.orgPersonId?.id === '19',
      ),
    ).toBe(false);
    await f.review();
    await f.beginCommit();
    const created = await f.commit(plan);
    expect(created.entities.audition).toEqual({
      created: 9,
      updated: 0,
      unchanged: 0,
    });
    const rows = await f.rows();
    expect(rows.map((r) => [r.item, r.stage, r.category])).toEqual([
      ['10', 'Accepted', 'accepted'],
      ['11', 'Waitlist', 'waitlisted'],
      ['12', 'Rejected', 'declined'],
      ['13', 'Cancelled', 'withdrawn'],
      ['14', offered, 'waitlisted'],
      ['15', 'Auditioned', 'auditioned'],
      ['16', 'Scheduled', 'scheduled'],
      ['17', 'Inquiry', 'inquiry'],
      ['18', 'Scheduled', 'scheduled'],
    ]);
    const member = required(rows[0]);
    expect(member).toMatchObject({
      given_name: 'Robin',
      family_name: 'Roster',
      email: f.shared,
      bio: 'Synthetic applicant 0',
      audition_notes: f.note,
      custom: {
        website: 'https://example.test/0',
        heard_about: 'Synthetic referral',
      },
      distinct_ids: true,
      roster: true,
      voice: 'S1',
      season: '2025-26',
    });
    expect(rows[1]).toMatchObject({ roster: false, distinct_ids: true });
    expect(await f.rows(ORG_B)).toEqual([]);
    const defs = await f.definitions();
    expect(defs.map((d) => d.key)).toEqual(['heard_about', 'website']);
    for (const def of defs)
      expect(def).toMatchObject({
        type: 'text',
        entity: 'org_person',
        data_class: 'personal',
        visibility: 'admins',
        member_editable: false,
      });
    const events = await f.events();
    expect(events.filter((e) => e.type === 'audition.created')).toHaveLength(9);
    expect(
      events.filter((e) => e.type === 'audition_stage_def.defined'),
    ).toHaveLength(8);
    expect(
      events.filter((e) => e.type === 'custom_field.defined'),
    ).toHaveLength(2);
    const replay = await f.map('job.import.commit');
    expect(replay.writes).toEqual(plan.writes);
    for (const count of Object.values((await f.commit(replay)).entities))
      expect(count).toMatchObject({ created: 0, updated: 0 });
    expect(await f.rows()).toEqual(rows);
    await f.updatePerson({
      orgPersonId: member.person,
      patch: { bio: 'Admin bio' },
      custom: { website: 'https://example.test/edited' },
    });
    await f.commit(replay);
    expect((await f.rows())[0]).toMatchObject({
      bio: 'Admin bio',
      custom: {
        website: 'https://example.test/edited',
        heard_about: 'Synthetic referral',
      },
    });
    const original = audition(plan, '10');
    const failure: unknown = await f
      .commit({
        ...plan,
        writes: [
          { ...original, key: { ...required(original.key), id: '9999' } },
        ],
      })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'commit_conflict' });
    expectNoCanaries(
      [
        failure,
        items,
        await f.items(),
        await f.events(),
        f.logs.text(),
        plan.writes.filter((w) => w.op !== 'audition.upsert'),
      ],
      [f.note, f.token],
    );
    await f.nextRun(created);
    await f.wipe();
    f.board.items.push(f.applicant('20', offered));
    await f.fetch();
    const next = await f.map();
    expect(next.counts.reviews['auditions.result_label']).toEqual({
      pending: 0,
      decided: 1,
      defaulted: 4,
    });
    expect(next.counts.reviews['auditions.group_season']).toEqual({
      pending: 0,
      decided: 1,
      defaulted: 1,
    });
    expect(audition(next, '20').refs?.auditionStageDefId?.id).toBe(offered);
  },
);

dbTest(
  'group and voice choices apply to auditions, dropped fields have no values or definitions, and changed stages replay once',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.fetch();
    await f.map();
    const items = await f.items();
    const id = (kind: string, subject: string) =>
      review(items, kind, subject).id;
    await f.review();
    await f.save([
      {
        reviewItemId: id('auditions.result_label', offered),
        value: { name: 'Offered', category: 'accepted' },
      },
      {
        reviewItemId: id('auditions.group_season', 'Misc'),
        value: { seasonName: '2023-24' },
      },
      {
        reviewItemId: id('auditions.custom_fields', 'default'),
        value: {
          website: { action: 'drop' },
          heard_about: { action: 'field', label: 'Referral' },
        },
      },
      {
        reviewItemId: id('structure.voice_part', 'S1'),
        value: { action: 'none' },
      },
      { reviewItemId: id('identity.unmatched', '11'), value: 'skip' },
    ]);
    const plan = await f.map();
    expect(plan.writes.some((w) => w.key?.id === '11')).toBe(false);
    expect(audition(plan, '19').refs?.seasonId?.id).toBe('2023-24');
    expect(audition(plan, '19').refs?.sectionId).toBeUndefined();
    expect(JSON.stringify(plan.writes)).not.toContain('https://example.test/0');
    await f.review();
    await f.beginCommit();
    await f.commit(plan);
    expect(await f.definitions()).toMatchObject([
      { key: 'heard_about', label: 'Referral' },
    ]);
    const rows = await f.rows();
    for (const row of rows)
      expect(row.custom).toEqual({ heard_about: 'Synthetic referral' });
    expect(rows.at(-1)).toMatchObject({ season: '2023-24', voice: null });
    const current = audition(plan, '10');
    const corrected = {
      ...plan,
      writes: [
        {
          ...current,
          input: {},
          refs: {
            ...current.refs,
            auditionStageDefId: required(
              audition(plan, '12').refs?.auditionStageDefId,
            ),
          },
        },
      ],
    };
    expect((await f.commit(corrected)).entities.audition?.updated).toBe(1);
    expect((await f.commit(corrected)).entities.audition?.unchanged).toBe(1);
    expect((await f.rows())[0]).toMatchObject({
      stage: 'Rejected',
      audition_notes: null,
    });
    const events = await f.events();
    expect(events.filter((e) => e.type === 'audition.changed')).toHaveLength(1);
    expect(
      events.filter((e) => e.type === 'audition.stage_changed'),
    ).toHaveLength(1);
    expectNoCanaries(
      [events, f.logs.text(), await f.items()],
      [f.note, f.token],
    );
  },
);

dbTest(
  'an audition date alone needs review and a later season label still supplies a default',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const roster = required(
      f.monday.boards.find((b) => b.name.startsWith('Roster ')),
    );
    roster.name = 'Roster 2025-26';
    const dated = 'Auditions 2026-04-10';
    const labeled = dated + ' for 2027-28';
    f.board.groups = [
      { id: 'season', title: labeled, position: '100' },
      { id: 'misc', title: dated, position: '200' },
    ];
    f.board.items = [
      f.applicant('10', 'Accepted'),
      f.applicant('19', 'Accepted'),
    ];
    await f.fetch();
    const plan = await f.map();
    const items = await f.items();
    const pending = review(items, 'auditions.group_season', dated);
    expect(pending).toMatchObject({
      blocking: true,
      status: 'pending',
      proposal: { seasonNames: ['2025-26', '2027-28'] },
      defaultValue: { action: 'skip' },
    });
    expect(review(items, 'auditions.group_season', labeled)).toMatchObject({
      blocking: false,
      status: 'defaulted',
      defaultValue: { seasonName: '2027-28' },
    });
    expect(
      plan.writes.filter((w) => w.op === 'season.upsert').map((w) => w.key?.id),
    ).toEqual(['2025-26', '2027-28']);
    expect(plan.writes.filter((w) => w.op === 'audition.upsert')).toMatchObject(
      [{ key: { id: '10' }, refs: { seasonId: { id: '2027-28' } } }],
    );
    await f.review();
    await expect(f.beginCommit()).rejects.toMatchObject({
      code: 'review_pending',
    });
    await f.save([
      { reviewItemId: pending.id, value: { seasonName: '2025-26' } },
    ]);
    expect(audition(await f.map(), '19').refs?.seasonId?.id).toBe('2025-26');
  },
);

dbTest(
  'season renames keep the group mapping while a missing season and an inferred stage name collision reopen for review',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.fetch();
    await f.map();
    const items = await f.items();
    await f.review();
    await f.save([
      {
        reviewItemId: review(items, 'structure.season', '2025-26').id,
        value: { name: 'Fall', startsOn: '2025-09-01', endsOn: '2026-08-31' },
      },
      {
        reviewItemId: review(items, 'auditions.group_season', 'Misc').id,
        value: { seasonName: 'Missing' },
      },
      {
        reviewItemId: review(items, 'auditions.result_label', offered).id,
        value: { name: 'Scheduled', category: 'accepted' },
      },
    ]);
    const plan = await f.map();
    const reopened = await f.items();
    expect(review(reopened, 'auditions.group_season', group)).toMatchObject({
      defaultValue: { seasonName: 'Fall' },
    });
    expect(audition(plan, '10').refs?.seasonId?.id).toBe('2025-26');
    expect(review(reopened, 'auditions.group_season', 'Misc')).toMatchObject({
      status: 'pending',
      proposal: { conflictingSeason: 'Missing' },
    });
    expect(review(reopened, 'auditions.result_label', offered)).toMatchObject({
      status: 'pending',
      proposal: { conflictingName: 'Scheduled' },
    });
  },
);
