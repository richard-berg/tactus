import { Temporal } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import {
  ChoirGeniusRecords,
  MondayRecords,
  type ImportDecisionValue,
} from '@tactus/domain';
import {
  choirGeniusConnector,
  fingerprint,
  peopleStages,
  type MappingResult,
  type StagedWrite,
} from '@tactus/import';
import {
  fakeCg,
  peopleFixture,
  renderChoirGeniusSchedule,
} from '@tactus/import/testing';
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
import { z } from 'zod';
import { fakeMonday } from './fixtures/fake-monday.ts';
import { renderMonday } from './fixtures/render.ts';
import { mondayConnector } from './index.ts';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing synthetic fixture');
  return value;
}

const profile = {
  givenName: 'Profile',
  familyName: 'Example',
  preferredName: 'Nickname',
  pronouns: 'they/them',
  phone: '555-0135',
  birthday: '1991-04-06',
  address: {
    lines: ['12 Sample Street'],
    locality: 'Exampleville',
    region: 'NY',
    postalCode: '10000',
    country: 'US',
  },
};
const profilePage = `
<div class="field"><div class="field-label">Contact:</div><div class="field-items">
  <div class="field-item"><i class="fa-phone-square"></i>555-0135 (Home)</div>
  <div class="field-item"><i class="fa-phone-square"></i>555-0123 (Work)</div>
  <div class="field-item"><a href="mailto:extra@example.test">Extra</a></div>
  <div class="field-item"><a href="mailto:new@example.test">New</a></div>
</div></div>
<div class="field"><div class="field-label">Birthday:</div><div class="field-items">
  <div class="field-item">1991-04-06</div>
</div></div>
<div class="field"><div class="field-label">Address:</div><div class="field-items">
  <div class="field-item"><div class="adr">
    <span class="street-address">12 Sample Street</span><span class="locality">Exampleville</span>
    <span class="region">NY</span><span class="postal-code">10000</span><span class="country-name">United States</span>
  </div></div>
</div></div>`;

function scenario(note: string) {
  const org = generateOrg({
    seed: 'people',
    shape: 'tiny',
    anchor: Temporal.Instant.from('2025-01-20T00:00Z'),
  });
  const monday = renderMonday(org);
  const rows = org.rows;
  const s2 = required(
    rows.section.find((section) => section.abbreviation === 'S2'),
  );
  for (const [index, id] of [
    '01920000-0000-7000-8000-00000000aa01',
    '01920000-0000-7000-8000-00000000aa02',
  ].entries()) {
    rows.orgPerson.push({
      ...required(rows.orgPerson[0]),
      id,
      personId: id,
      givenName: index ? 'Alumna' : profile.givenName,
      familyName: index ? 'Archive' : profile.familyName,
      preferredName: profile.preferredName,
      pronouns: profile.pronouns,
      email: index ? 'alumna@example.test' : 'old@example.test',
    });
    rows.sectionAssignment.push({
      ...required(rows.sectionAssignment[0]),
      id,
      orgPersonId: id,
      sectionId: s2.id,
      validDuring: { from: org.anchor, to: null },
    });
  }
  const schedule = renderChoirGeniusSchedule(org);
  schedule.events.push({
    ...required(schedule.events[0]),
    id: '990001',
    start: '2019-10-05 09:00:00',
    end: '2019-10-05 11:00:00',
  });
  const uid = required(
    schedule.accounts.rows.find((r) => r.primary_email === 'old@example.test'),
  ).uid;
  const boards = monday.boards.filter((b) => b.name.startsWith('Roster'));
  for (const [i, board] of boards.entries()) {
    const add = (
      id: string,
      name: string,
      email: string,
      label: string,
      index: number,
    ) => {
      board.items.push({
        id: id + String(i),
        name,
        group: { id: 'current' },
        column_values: [
          { id: 'email', type: 'email', text: '', email },
          { id: 'voice', type: 'status', text: label, index, label },
          { id: 'chorus', type: 'checkbox', text: '', checked: true },
          { id: 'coordinator', type: 'checkbox', text: '', checked: true },
        ],
      });
    };
    add(
      '910',
      'Other Name',
      i === 2 ? 'new@example.test' : 'old@example.test',
      'S1',
      0,
    );
    add('920', 'Repeat Voice', 'repeat@example.test', 'S1', 0);
    add(
      '930',
      i === 2 ? 'New Two Names' : 'Changed Stage',
      'change@example.test',
      i === 2 ? 'S2' : 'S1',
      i === 2 ? 1 : 0,
    );
    if (i !== 1) add('940', 'Gap Singer', 'gap@example.test', 'S1', 0);
    if (i === 2) {
      add('950', 'Unknown Part', 'conductor@example.test', 'Conductor', 9);
      add('960', 'Skip Singer', 'skip@example.test', 'S1', 0);
      const voice = required(
        board.columns.find((c) => c.title === 'Voice Part'),
      );
      const settings = z
        .object({
          labels: z.record(z.string(), z.string()),
          labels_positions_v2: z.record(z.string(), z.number()),
          labels_colors: z.record(z.string(), z.object({ color: z.string() })),
        })
        .parse(JSON.parse(voice.settings_str));
      settings.labels_colors['0'] = { color: '#AaBBcc' };
      delete settings.labels_colors['1'];
      voice.settings_str = JSON.stringify(settings);
    }
  }
  const audition = required(monday.boards.find((b) => b.name === 'Auditions'));
  required(
    required(audition.items[0]).column_values.find((c) => c.id === 'notes'),
  ).text = note;
  // Board discovery order must not determine either contact or section precedence.
  monday.boards.reverse();
  return { monday, schedule, uid };
}

async function setup(freshDb: FreshDb) {
  const note = canary('audition-note');
  const token = canary('token');
  const { monday, schedule, uid } = scenario(note);
  const f = await peopleFixture(freshDb, monday.workspaceId);
  const logs = captureLogs();
  const log = createLogger({
    clock: f.clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  const cg = fakeCg({
    schedule,
    override(request, response) {
      return request.url.pathname === '/user/' + uid
        ? new Response(profilePage, {
            headers: { 'content-type': 'text/html' },
          })
        : response;
    },
  });
  const cgWriter = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
  await choirGeniusConnector.fetch(
    {
      ...cg.ctx,
      config: { ...cg.ctx.config, historyFrom: '2019-01-01' },
      clock: f.clock,
      log,
      progress: () => {},
    },
    cgWriter,
  );
  const cgCounts = (await cgWriter.close()).counts;
  const fake = fakeMonday(monday, { clock: f.clock, token });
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
  const counts = (await writer.close()).counts;
  const client = await freshDb.app();
  const refs = (orgId = ORG_A) =>
    asTenant(
      client,
      orgId,
      async () =>
        (
          await client.query<{
            external_type: string;
            external_id: string;
            entity_type: string;
            entity_id: string;
          }>(
            'select external_type,external_id,entity_type,entity_id from external_ref where org_id=$1 order by external_type,external_id',
            [orgId],
          )
        ).rows,
    );
  return { ...f, uid, token, note, logs, cgCounts, counts, refs, client };
}

const season = (name: string, startsOn: string, endsOn: string) => ({
  name,
  startsOn,
  endsOn,
});
const old = season('2019-20', '2019-09-01', '2020-08-31');
const first = season('2023-24', '2023-09-01', '2024-08-31');
const second = season('2024-25', '2024-09-01', '2025-08-31');
const third = season('2025-26', '2025-09-01', '2026-08-31');
const boundary = (year: number) => String(year) + '-09-01T04:00:00Z';
const assignment = (id: string, from: string, to: string | null) => ({
  refs: { sectionId: { id } },
  input: { validDuring: { from, to } },
});

function find(plan: MappingResult, op: string, id: string) {
  return required(plan.writes.find((w) => w.op === op && w.key?.id === id));
}
function history(
  plan: MappingResult,
  id: string,
  op = 'section_assignment.record',
) {
  return plan.writes.filter(
    (w) => w.op === op && w.refs?.orgPersonId?.id === id,
  );
}

type Item = Awaited<
  ReturnType<Awaited<ReturnType<typeof setup>>['items']>
>[number];
function review(items: Item[], kind: string, label: string) {
  return required(
    items.find(
      (r) =>
        r.kind === kind &&
        r.subjectKey.endsWith('/' + encodeURIComponent(label)),
    ),
  );
}
function answer(item: Item, value: ImportDecisionValue = item.defaultValue) {
  return { reviewItemId: item.id, value };
}

dbTest(
  'combined synthetic snapshots use the CG profile, latest Monday email, ordered SATB sections and disjoint local seasons',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const plan = await f.map();
    expect(await f.map()).toEqual(plan);
    const items = await f.items();
    expectNoCanaries([items, plan, f.logs.text()], [f.note, f.token]);
    for (const item of items) {
      const schema = required(
        peopleStages.flatMap((s) => s.kinds).find((k) => k.kind === item.kind),
      ).proposal;
      expect(
        schema.safeParse({
          ...z.record(z.string(), z.unknown()).parse(item.proposal),
          auditionNotes: f.note,
        }).success,
      ).toBe(false);
    }
    expect(find(plan, 'ensemble.upsert', 'default').input).toEqual({
      name: 'Synthetic Org A',
      isDefault: true,
    });
    expect(
      plan.writes.filter((w) => w.op === 'season.upsert').map((w) => w.input),
    ).toEqual([old, first, second, third]);
    const sections = plan.writes.filter((w) => w.op === 'section.upsert');
    expect(
      sections.filter((w) => !w.refs?.parentSectionId).map((w) => w.key?.id),
    ).toEqual(['Soprano', 'Alto', 'Tenor', 'Bass']);
    const leaves = sections.filter((w) => w.refs?.parentSectionId);
    expect(leaves.map((w) => w.key?.id)).toEqual([
      'S1',
      'S2',
      'A1',
      'A2',
      'T1',
      'T2',
      'B1',
      'B2',
    ]);
    expect(leaves[0]).toMatchObject({
      aliases: [{ type: 'cg.voice_part', id: 'Soprano 1' }],
      input: { color: '#aabbcc', abbreviation: 'S1' },
    });
    expect(leaves[1]).toMatchObject({ input: { color: '#b03a5b' } });
    expect(
      review(items, 'taxonomy.monday_flag', 'socialEmails').fingerprint,
    ).toEqual(fingerprint('socialEmails'));
    expect(review(items, 'structure.voice_part', 'S1').fingerprint).toEqual(
      fingerprint({ label: 'S1', color: '#aabbcc' }),
    );
    expect(review(items, 'structure.voice_part', 'Conductor')).toMatchObject({
      blocking: true,
      status: 'pending',
      defaultValue: { action: 'none' },
    });
    expect(history(plan, '9502')).toEqual([]);
    expect(history(plan, '9202')).toMatchObject([
      assignment('S1', boundary(2023), boundary(2026)),
    ]);
    expect(history(plan, '9302')).toMatchObject([
      assignment('S1', boundary(2023), boundary(2025)),
      assignment('S2', boundary(2025), boundary(2026)),
    ]);
    expect(find(plan, 'org_person.upsert', '9302').input).toEqual({
      givenName: 'New Two',
      familyName: 'Names',
      email: 'change@example.test',
    });
    expect(history(plan, '9402')).toMatchObject([
      assignment('S1', boundary(2023), boundary(2024)),
      assignment('S1', boundary(2025), boundary(2026)),
    ]);
    const alumna = required(
      plan.writes.find(
        (w) =>
          w.op === 'org_person.upsert' &&
          z
            .object({ email: z.literal('alumna@example.test') })
            .safeParse(w.input).success,
      ),
    );
    expect(history(plan, required(alumna.key?.id))).toMatchObject([
      assignment('S2', SYNTHETIC_NOW.toString(), null),
    ]);
    expect(
      review(items, 'structure.section_disagreement', f.uid),
    ).toMatchObject({ blocking: false, defaultValue: 'monday' });
    expect(items.some((i) => i.kind.includes('role'))).toBe(false);
    expect(plan.counts.dropped?.['choirgenius.role']).toEqual(
      f.cgCounts['choirgenius.role'],
    );
    expect(JSON.stringify(items)).toContain('extra@example.test');
    expect(JSON.stringify(items)).toContain('new@example.test');
    expect(JSON.stringify(items.map((i) => i.defaultValue))).not.toContain(
      '@example.test',
    );
    await f.review();
    const start = review(items, 'structure.season_start', 'default');
    await expect(
      f.save([answer(start, { monthDay: '02-29' })]),
    ).rejects.toMatchObject({ code: 'invalid_value' });
    await expect(
      f.save([
        answer(start),
        answer(review(items, 'structure.season', '2023-24'), {
          ...first,
          endsOn: second.startsOn,
        }),
      ]),
    ).rejects.toMatchObject({
      code: 'invalid_value',
      status: 422,
      problemDetails: { index: 1 },
    });
    await f.save([
      answer(start, { monthDay: '08-15' }),
      answer(review(items, 'structure.ensemble', 'default'), {
        name: 'Studio',
      }),
      answer(review(items, 'structure.voice_part', 'Conductor'), {
        action: 'section',
        name: 'Conductor',
        parent: 'Staff',
        abbreviation: 'CD',
        color: '#DDFf11',
      }),
      answer(review(items, 'taxonomy.monday_flag', 'socialEmails'), {
        action: 'drop',
      }),
      answer(review(items, 'taxonomy.monday_flag', 'sectionCoordinator'), {
        action: 'group',
        name: 'Coordinators',
      }),
    ]);
    const shifted = await f.map();
    expect(find(shifted, 'ensemble.upsert', 'default').input).toEqual({
      name: 'Studio',
      isDefault: true,
    });
    expect(find(shifted, 'section.upsert', 'Conductor')).toMatchObject({
      input: { name: 'Conductor', abbreviation: 'CD', color: '#ddff11' },
      refs: { parentSectionId: { id: 'Staff' } },
    });
    expect(history(shifted, '9502')).toHaveLength(1);
    expect(shifted.writes.some((w) => w.key?.id === 'socialEmails')).toBe(
      false,
    );
    expect(find(shifted, 'group.upsert', 'sectionCoordinator').input).toEqual({
      name: 'Coordinators',
    });
    for (const { name, startsOn, endsOn } of [old, first, second, third]) {
      expect(find(shifted, 'season.upsert', name).input).toEqual({
        name,
        startsOn: startsOn.slice(0, 4) + '-08-15',
        endsOn: endsOn.slice(0, 4) + '-08-14',
      });
    }
    expect(
      history(shifted, '9202', 'group_membership.record')[0]?.input,
    ).toEqual({
      validDuring: { from: '2023-08-15T04:00:00Z', to: '2024-08-15T04:00:00Z' },
    });
  },
);

function corrected(write: StagedWrite) {
  const { from } = z
    .object({ validDuring: z.object({ from: z.string() }) })
    .parse(write.input).validDuring;
  return {
    ...write,
    input: {
      validDuring: {
        from,
        to: Temporal.Instant.from(from).add({ hours: 12 }).toString(),
      },
    },
  };
}

dbTest(
  'decisions skip whole clusters and change only the latest disagreement, with stable aliases, corrected facts and wipe replay',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.map();
    const items = await f.items();
    await f.review();
    await f.save([
      ...items
        .filter((item) => item.status === 'pending')
        .map((item) => answer(item)),
      answer(review(items, 'identity.unmatched', '9602'), 'skip'),
      answer(
        review(items, 'structure.section_disagreement', f.uid),
        'choirgenius',
      ),
      answer(review(items, 'taxonomy.cg_label', 'Chorus Emails'), {
        action: 'group',
        name: 'Renamed group',
      }),
      answer(review(items, 'taxonomy.cg_subgroup', 'Section Leader'), {
        action: 'drop',
      }),
      answer(review(items, 'taxonomy.monday_flag', 'socialEmails'), {
        action: 'group',
        name: 'Community',
      }),
    ]);
    const plan = await f.map();
    expect((await f.items()).filter((i) => i.status === 'pending')).toEqual([]);
    const singer = find(plan, 'org_person.upsert', f.uid);
    expect(singer.input).toEqual({ ...profile, email: 'new@example.test' });
    expect(singer.aliases?.map((key) => key.id)).toEqual([
      '9100',
      '9101',
      '9102',
    ]);
    expect(
      plan.writes.some(
        (w) => w.key?.id === '9602' || w.refs?.orgPersonId?.id === '9602',
      ),
    ).toBe(false);
    expect(history(plan, f.uid)).toMatchObject([
      assignment('S1', boundary(2023), boundary(2025)),
      assignment('S2', boundary(2025), boundary(2026)),
    ]);
    expect(find(plan, 'group.upsert', 'Chorus Emails').input).toEqual({
      name: 'Renamed group',
    });
    expect(
      plan.writes.some(
        (w) => w.key?.type === 'cg.subgroup' && w.key.id === 'Section Leader',
      ),
    ).toBe(false);
    expect(find(plan, 'group.upsert', 'chorusEmails').input).toEqual({
      name: 'Chorus emails',
    });
    expect(find(plan, 'group.upsert', 'socialEmails').input).toEqual({
      name: 'Community',
    });
    expect(find(plan, 'position.upsert', 'sectionLeader').input).toEqual({
      name: 'Section Leader',
    });
    expect(find(plan, 'position.upsert', 'sectionCoordinator').input).toEqual({
      name: 'Section Coordinator',
    });
    for (const op of ['position_holder.record', 'group_membership.record']) {
      expect(history(plan, '9202', op).map((w) => w.input)).toEqual(
        [2023, 2024, 2025].map((year) => ({
          validDuring: { from: boundary(year), to: boundary(year + 1) },
        })),
      );
    }
    const cgGroups = plan.writes.filter(
      (w) =>
        w.op === 'group_membership.record' &&
        w.refs?.groupId?.type.startsWith('cg.'),
    );
    expect(cgGroups.length).toBeGreaterThan(0);
    for (const w of cgGroups)
      expect(w.input).toEqual({
        validDuring: { from: SYNTHETIC_NOW.toString(), to: null },
      });

    await f.review();
    await f.beginCommit();
    const created = await f.commit(plan);
    expect(created.dropped).toEqual(plan.counts.dropped);
    const refs = await f.refs();
    const people = refs.filter((r) => r.entity_type === 'org_person');
    const personCount = new Set(people.map((r) => r.entity_id)).size;
    expect(personCount).toEqual(
      plan.writes.filter((w) => w.op === 'org_person.upsert').length,
    );
    expect(created.entities['org_person']).toEqual({
      created: personCount,
      updated: 0,
      unchanged: 0,
    });
    expect(people).toHaveLength(
      required(f.cgCounts['choirgenius.account']) +
        required(f.counts['monday.roster_item']) +
        required(f.counts['monday.audition_item']) -
        1,
    );
    const id = required(people.find((r) => r.external_id === f.uid)).entity_id;
    expect(
      people.filter((r) => r.entity_id === id).map((r) => r.external_id),
    ).toEqual([f.uid, '9100', '9101', '9102']);
    expect(await f.refs(ORG_B)).toEqual([]);
    await asTenant(f.client, ORG_A, async () => {
      const row = await f.client.query<Record<string, unknown>>(
        'select given_name, family_name, preferred_name, pronouns, phone, email, birthday::text, address, person_id, overridden_fields from org_person where org_id=$1 and id=$2',
        [ORG_A, id],
      );
      expect(row.rows).toEqual([
        {
          given_name: profile.givenName,
          family_name: profile.familyName,
          preferred_name: profile.preferredName,
          pronouns: profile.pronouns,
          phone: profile.phone,
          email: 'new@example.test',
          birthday: profile.birthday,
          address: profile.address,
          person_id: null,
          overridden_fields: [],
        },
      ]);
      expect(
        (
          await f.client.query(
            'select id from role_assignment where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await f.client.query(
            "select id from person_group where org_id=$1 and kind <> 'manual'",
            [ORG_A],
          )
        ).rows,
      ).toEqual([]);
      const events = (
        await f.client.query<{ type: string; payload: unknown }>(
          "select type,payload from domain_event where org_id=$1 and source='import'",
          [ORG_A],
        )
      ).rows;
      expect(events.map((e) => e.type)).toEqual(
        expect.arrayContaining([
          'org_person.created',
          'ensemble.defined',
          'section.defined',
          'section.assigned',
          'season.defined',
          'group.member_added',
          'group.member_removed',
          'position.holder_started',
          'position.holder_ended',
        ]),
      );
      expectNoCanaries(
        [events, f.logs.text()],
        [f.token, f.note, 'new@example.test', 'extra@example.test'],
      );
    });
    // Extending the first fact through the second violates the exclusion
    // constraint. Its deletion rolls back with the failed replacement.
    const firstFact = required(history(plan, '9302')[0]);
    await expect(
      f.commit({
        ...plan,
        writes: [
          {
            ...firstFact,
            input: {
              validDuring: { from: boundary(2023), to: boundary(2026) },
            },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'commit_conflict' });
    const replay = await f.commit(plan);
    for (const [kind, count] of Object.entries(created.entities)) {
      expect(replay.entities[kind]).toEqual({
        created: 0,
        updated: 0,
        unchanged: count.created,
      });
    }
    expect(await f.refs()).toEqual(refs);
    const remapped = await f.map('job.import.commit');
    expect(remapped.writes).toEqual(plan.writes);
    const changes: MappingResult = {
      ...remapped,
      writes: [
        { ...singer, input: { givenName: 'Revised' } },
        {
          ...find(plan, 'ensemble.upsert', 'default'),
          input: { name: 'Studio', isDefault: true },
        },
        {
          ...find(plan, 'season.upsert', '2019-20'),
          input: { ...old, name: 'Archive' },
        },
        {
          ...find(plan, 'section.upsert', 'S1'),
          input: { name: 'Upper', abbreviation: 'U', color: '#ffaa33' },
        },
        corrected(required(history(remapped, '9202')[0])),
        {
          ...find(plan, 'group.upsert', 'chorusEmails'),
          input: { name: 'Subscribers' },
        },
        {
          ...find(plan, 'position.upsert', 'sectionLeader'),
          input: { name: 'Leader' },
        },
        corrected(
          required(history(remapped, '9202', 'group_membership.record')[0]),
        ),
        corrected(
          required(history(remapped, '9202', 'position_holder.record')[0]),
        ),
      ],
    };
    for (const value of Object.values((await f.commit(changes)).entities)) {
      expect(value).toEqual({ created: 0, updated: 1, unchanged: 0 });
    }
    for (const value of Object.values((await f.commit(changes)).entities)) {
      expect(value).toEqual({ created: 0, updated: 0, unchanged: 1 });
    }
    expect(await f.refs()).toEqual(refs);

    await f.wipe();
    expect(await f.refs()).toEqual([]);
    const clean = await f.map('job.import.commit');
    expect(
      Object.values(clean.counts.reviews).every((r) => r.pending === 0),
    ).toBe(true);
    expect(clean.writes).toEqual(plan.writes);
    expect(await f.commit(clean)).toEqual(created);
  },
);
