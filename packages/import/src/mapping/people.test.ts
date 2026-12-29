import { ChoirGeniusRecords, MondayRecords } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { generateOrg } from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { fakeCg } from '../connectors/choirgenius/fixtures/fake-cg.ts';
import { renderChoirGeniusSchedule } from '../connectors/choirgenius/fixtures/render.ts';
import { choirGeniusConnector } from '../connectors/choirgenius/index.ts';
import { fingerprint } from '../framework/canonical.ts';
import { countryCode } from './country.ts';
import { required } from './people.ts';
import { peopleFixture } from './testing.ts';

dbTest(
  'a CG-only profile derives seasons from events, records open history and validates adjacent season edits as one batch',
  async ({ freshDb }) => {
    const org = generateOrg({ seed: 'cg-only', shape: 'tiny' });
    const schedule = renderChoirGeniusSchedule(org);
    const f = await peopleFixture(freshDb);
    const fake = fakeCg({ schedule });
    const writer = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
    await choirGeniusConnector.fetch(
      {
        ...fake.ctx,
        clock: f.clock,
        log: createLogger({ clock: f.clock, policy: redactionPolicy([]) }),
        progress: () => {},
      },
      writer,
    );
    const { counts } = await writer.close();
    const plan = await f.map();
    expect(
      plan.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toHaveLength(schedule.accounts.rows.length);
    expect(plan.writes.some((w) => w.key?.type.startsWith('monday'))).toBe(
      false,
    );
    expect(
      plan.writes.filter((w) => w.op === 'season.upsert').map((w) => w.key?.id),
    ).toEqual(['2025-26', '2026-27', '2027-28']);
    const histories = plan.writes.filter((w) => w.op.endsWith('.record'));
    expect(histories.length).toBeGreaterThan(0);
    for (const w of histories) {
      expect(w.input).toEqual({
        validDuring: { from: SYNTHETIC_NOW.toString(), to: null },
      });
    }
    expect(plan.counts.dropped).toEqual({
      'choirgenius.role': counts['choirgenius.role'],
    });
    const items = await f.items();
    const item = (kind: string, id: string) => {
      const found = items.find(
        (r) =>
          r.kind === kind &&
          r.subjectKey.endsWith('/' + encodeURIComponent(id)),
      );
      if (!found) throw new Error('Missing synthetic review');
      return found;
    };
    const first = item('structure.season', '2025-26');
    const second = item('structure.season', '2026-27');
    const label = item('taxonomy.cg_label', 'Chorus Emails');
    expect(label.fingerprint).toEqual(fingerprint('Chorus Emails'));
    expect(first.fingerprint).toEqual(
      fingerprint({ startsOn: '2025-09-01', endsOn: '2026-08-31' }),
    );
    await f.review();
    await f.save([
      {
        reviewItemId: first.id,
        value: {
          name: 'Earlier',
          startsOn: '2025-09-01',
          endsOn: '2026-09-02',
        },
      },
      {
        reviewItemId: second.id,
        value: { name: 'Later', startsOn: '2026-09-03', endsOn: '2027-08-31' },
      },
      { reviewItemId: label.id, value: { action: 'drop' } },
    ]);
    const edited = await f.map();
    expect(
      edited.writes.filter((w) => w.op === 'season.upsert').map((w) => w.input),
    ).toContainEqual({
      name: 'Earlier',
      startsOn: '2025-09-01',
      endsOn: '2026-09-02',
    });
    expect(
      edited.writes.some(
        (w) =>
          w.key?.id === 'Chorus Emails' ||
          w.refs?.groupId?.id === 'Chorus Emails',
      ),
    ).toBe(false);
    await f.review();
    await expect(f.reset([second.id])).rejects.toMatchObject({
      code: 'invalid_value',
      problemDetails: { index: 0 },
    });
    await f.reset([first.id, second.id, label.id]);
    expect((await f.map()).writes).toEqual(plan.writes);
  },
);

test('CG countries match assigned codes and unambiguous English names only', () => {
  expect(countryCode('US')).toBe('US');
  expect(countryCode('cA')).toBe('CA');
  expect(countryCode('United States')).toBe('US');
  expect(countryCode('united kingdom')).toBe('GB');
  expect(countryCode('JAPAN')).toBe('JP');
  for (const country of ['Congo', 'Example Country', 'EU', 'ZZ', undefined])
    expect(countryCode(country)).toBeUndefined();
});

dbTest(
  'an unknown CG country still fails validation before any personal information reaches a review',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb);
    const source = f.snapshot.writer(f.cgId, ChoirGeniusRecords);
    await source.write('choirgenius.account', {
      accountId: '1',
      displayName: 'Alex Example',
      emails: [],
      phones: [],
      address: { lines: ['12 Sample Street'], country: 'Example Country' },
      labels: [],
      roles: [],
      subgroups: [],
    });
    await source.close();
    await expect(f.map()).rejects.toMatchObject({
      code: 'unexpected_response',
    });
    expect(await f.items()).toEqual([]);
  },
);

dbTest(
  'a reviewed audition merge uses the latest date for name and email without changing the elected key on replay',
  async ({ freshDb }) => {
    const f = await peopleFixture(freshDb, '1');
    await f.snapshot.writer(f.cgId, ChoirGeniusRecords).close();
    const monday = f.snapshot.writer(f.mondayId, MondayRecords);
    const boardId = '1';
    await monday.write('monday.board', {
      boardId,
      name: 'Auditions',
      state: 'active',
      role: 'auditions',
      groups: [],
      statusColumns: [],
      cycles: [],
    });
    const previous = {
      boardId,
      itemId: '10',
      name: 'Lin Example',
      email: 'prior@example.test',
      groupId: 'synthetic',
      groupTitle: 'Auditions',
      auditionDate: '2024-09-01',
    };
    const latest = {
      ...previous,
      itemId: '11',
      name: 'Lin EXAMPLE',
      email: 'latest@example.test',
      auditionDate: '2025-09-01',
    };
    await monday.write('monday.audition_item', latest);
    await monday.write('monday.audition_item', previous);
    await monday.close();
    await f.map();
    const link = required(
      (await f.items()).find((i) => i.kind === 'identity.link'),
    );
    await f.review();
    await f.save([{ reviewItemId: link.id, value: 'same' }]);
    await f.map();
    const partition = required(
      (await f.items()).find((i) => i.kind === 'identity.partition'),
    );
    const keys = [previous, latest].map(({ itemId }) => ({
      sourceId: f.mondayId,
      type: 'monday.item',
      id: itemId,
    }));
    await f.review();
    await f.save([{ reviewItemId: partition.id, value: [keys] }]);
    const approved = await f.map();
    expect(
      approved.writes.filter((w) => w.op === 'org_person.upsert'),
    ).toMatchObject([
      {
        key: keys[0],
        aliases: [keys[1]],
        input: { givenName: 'Lin', familyName: 'EXAMPLE', email: latest.email },
      },
    ]);
    expect(JSON.stringify(approved.writes)).not.toContain(previous.email);
    expect(JSON.stringify(partition.proposal)).toContain(previous.email);
    await f.review();
    await f.beginCommit();
    await f.commit(approved);
    const replay = await f.map('job.import.commit');
    expect(replay.writes).toEqual(approved.writes);
    expect((await f.commit(replay)).entities['org_person']?.unchanged).toBe(1);
  },
);
