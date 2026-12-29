import { FixedClock } from '@tactus/clock';
import { choirGeniusConnector } from '@tactus/import';
import { fakeCg, roundTripFixture } from '@tactus/import/testing';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { generateOrg, SYNTHETIC_SENSITIVE_PREFIX } from '@tactus/synthetic';
import { dbTest } from '@tactus/test-db';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { expectImported, referenceIndex } from './fixtures/expect-imported.ts';
import { fakeMonday } from './fixtures/fake-monday.ts';
import { project } from './fixtures/projection.ts';
import { renderSources, groundTruthDecisions } from './fixtures/roundtrip.ts';
import { mondayConnector } from './index.ts';

test('source IDs disambiguate external keys, with derived seasons on the first source', () => {
  const monday = '01920000-0000-7000-8000-000000007101';
  const cg = '01920000-0000-7000-8000-000000007102';
  const account = {
    sourceId: cg,
    externalType: 'cg.account',
    externalId: '100',
    entityType: 'org_person',
    entityId: '01920000-0000-7000-8000-000000007103',
  };
  const item = { ...account, sourceId: monday, externalType: 'monday.item' };
  const season = {
    sourceId: monday,
    externalType: 'import.season',
    externalId: '2025-26',
    entityType: 'season',
    entityId: '01920000-0000-7000-8000-000000007104',
  };
  const index = (...refs: (typeof account)[]) =>
    referenceIndex({
      sources: [
        { id: monday, connector: 'monday' },
        { id: cg, connector: 'choirgenius' },
      ],
      refs,
    });
  const correct = index(account, item, season);
  expect(correct.valid).toBe(true);
  expect(correct.get('import.season/2025-26')).toBe(season);

  const wrongAccount = { ...account, sourceId: monday };
  const duplicate = index(account, wrongAccount);
  expect(duplicate.valid).toBe(false);
  expect(duplicate.get('cg.account/100')).toBe(account);
  const swapped = index(
    wrongAccount,
    { ...item, sourceId: cg },
    { ...season, sourceId: cg },
  );
  expect(swapped.valid).toBe(false);
  expect(swapped.get('cg.account/100')).toBeUndefined();
  expect(swapped.get('monday.item/100')).toBeUndefined();
  expect(swapped.get('import.season/2025-26')).toBeUndefined();
});

dbTest(
  'a generated chamber org imports through CG and Monday, then replays without review',
  { timeout: 300_000 },
  async ({ freshDb }) => {
    const org = generateOrg({ seed: 'roundtrip', shape: 'chamber' });
    const { cg: schedule, monday: boards } = renderSources(org);
    const password = canary('password');
    const token = canary('token');
    const cg = fakeCg({ schedule, password });
    const monday = fakeMonday(boards, {
      clock: new FixedClock(org.anchor),
      token,
      // Exhaust the connector's two retries once. The queue must retry
      // Monday without fetching the published CG snapshot again.
      failures: [
        undefined, // Setting the credential enqueues a connection check.
        ...Array.from({ length: 3 }, () => new Response(null, { status: 503 })),
      ],
    });
    const f = await roundTripFixture(freshDb, org, [
      {
        connector: choirGeniusConnector,
        config: {
          ...cg.ctx.config,
          historyFrom: org.rows.season[0]?.startsOn.toString(),
        },
        credentials: cg.ctx.credentials,
        http: cg.ctx.http,
        origin: cg.ctx.config.baseUrl,
      },
      {
        connector: mondayConnector,
        config: { workspaceId: boards.workspaceId },
        credentials: { token },
        http: monday.http,
        origin: 'https://api.monday.com',
      },
    ]);
    // Keep losses visible. A new omission, or making the fixture easier to
    // import by removing a difficult source case, must fail this test.
    const projection = project(org);
    expect(projection.losses).toEqual({
      noPersonRecord: 1,
      rosterHistory: 113,
      rosterOverrides: 227,
      sectionOverrides: 16,
      changedCycleState: 6,
      changedEventStatus: 6,
      callTimes: 41,
      locations: 228,
      publicEvents: 31,
      changedCycle: 43,
      partialRsvps: 318,
      excusedMarks: 240,
      noAccount: 27,
      unresolvedRsvps: 792,
      unresolvedMarks: 805,
      changedPointTotals: 309,
    });
    const interrupted = await f.start();
    expect(interrupted.run.status).toBe('fetching');
    expect(Object.keys(interrupted.run.uploads)).toHaveLength(1);
    const preview = await f.retry(interrupted.run.id);
    expect(preview.run.uploads).toMatchObject(interrupted.run.uploads);
    expect(cg.loginAttempts).toBe(2); // connection check and one fetch

    expect(preview.run.status).toBe('awaiting_review');
    const decisions = groundTruthDecisions(org, preview.items);
    expect(decisions.length).toBe(42);
    expect(
      preview.items.some(
        (i) =>
          i.kind === 'identity.link' &&
          i.defaultValue === 'different' &&
          i.status === 'pending',
      ),
    ).toBe(true);
    const decided = await f.decide(preview.run.id, decisions);
    expect(decided.run.status).toBe('awaiting_review');
    expect(
      decided.items.filter((i) => i.status === 'pending').map((i) => i.kind),
    ).toEqual([]);
    const unresolved = decided.items.filter(
      (i) => i.kind === 'attendance.unresolved_row',
    );
    expect(unresolved.length).toBe(projection.losses.noAccount);
    const noAccount = z.object({
      resolution: z.literal('no_account'),
      cellCount: z.int().nonnegative(),
    });
    let unresolvedCells = 0;
    for (const { status, defaultValue, proposal } of unresolved) {
      expect(status).toBe('defaulted');
      expect(defaultValue).toEqual({ action: 'drop' });
      const row = noAccount.safeParse(proposal);
      expect(row.success).toBe(true);
      unresolvedCells += row.data?.cellCount ?? 0;
    }
    expect(unresolvedCells).toBe(
      projection.losses.unresolvedRsvps + projection.losses.unresolvedMarks,
    );
    const planned = decided.run.counts.planned;
    expect(planned).toMatchObject({
      org_person: 224 + 151,
      season: 5,
      section: 12,
      person_group: 9,
      group_membership: 535,
      position: 2,
      position_holder: 32,
      production: 30,
      event: 253,
      roster_entry: 1088,
      roster_event_override: 4,
      rsvp: 7024,
      attendance: 7098,
      audition: 151,
    });
    const first = await f.commit(preview.run.id);
    expect([first.run.status, first.run.errorCode]).toEqual([
      'committed',
      null,
    ]);
    const emissions = {
      'org_person.created': 224,
      'roster_entry.state_changed': 1088,
      'roster_event_override.changed': 4,
      'rsvp.changed': 7024,
      'attendance.recorded': 7098,
      'audition.created': 151,
    };
    expect(first.events).toMatchObject(emissions);
    expect(first.run.counts.dropped).toEqual({ 'choirgenius.role': 2 });
    expect(first.run.counts.planned).toBeUndefined();
    expect(first.run.counts.entities.org_person).toEqual({
      created: 224,
      updated: 151,
      unchanged: 0,
    });
    expect(
      Object.fromEntries(
        Object.entries(first.run.counts.entities).map(([entity, count]) => [
          entity,
          count.created + count.updated + count.unchanged,
        ]),
      ),
    ).toEqual(planned);
    expect(await expectImported(f.pool, org.orgId, org, f.admin)).toEqual([]);
    const second = await f.start(true);
    expect([second.run.status, second.run.errorCode]).toEqual([
      'committed',
      null,
    ]);
    expect(second.run.wipedAt?.equals(org.anchor)).toBe(true);
    expect(
      second.items.filter((i) => i.status === 'pending').map((i) => i.kind),
    ).toEqual([]);
    expect(second.events).toMatchObject({
      ...emissions,
      'import.org_wiped': 1,
    });
    expect(second.run.counts).toEqual(first.run.counts);
    expect(await expectImported(f.pool, org.orgId, org, f.admin)).toEqual([]);
    expect(cg.loginAttempts).toBe(3);
    expect(
      monday.calls.filter((c) => c.operationName === 'Boards').length,
    ).toBe(5);
    expect(f.objects.keys()).toEqual([]);
    expectNoCanaries(
      [f.logs.text(), interrupted, preview, decided, first, second],
      [password, token, SYNTHETIC_SENSITIVE_PREFIX],
    );
  },
);
