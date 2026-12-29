import { ChoirGeniusRecords } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { generateOrg } from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { fakeCg } from '../connectors/choirgenius/fixtures/fake-cg.ts';
import { renderChoirGeniusSchedule } from '../connectors/choirgenius/fixtures/render.ts';
import { choirGeniusConnector } from '../connectors/choirgenius/index.ts';
import { fingerprint } from '../framework/canonical.ts';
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
