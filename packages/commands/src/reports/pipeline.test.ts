import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { PIPELINE_PRESET_KEYS } from '@tactus/domain';
import {
  buildPipelineView,
  createReportKindRegistry,
  pipelineReportKind,
  renderTemplate,
} from '@tactus/notify';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_AUDITION_STAGES,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B_GROUPS,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedAuditions,
  seedRosters,
  seedTaxonomy,
  SYNTHETIC_EVENTS,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import { setGroupExpressionCommand } from '../audience/index.ts';
import { commands } from '../registry.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { createGroupCommand, updateGroupCommand } from '../taxonomy/index.ts';
import { context } from '../testing/fixtures.ts';
import {
  installPipelinePresetsCommand as install,
  setPipelineSectionsCommand as set,
} from './index.ts';

const orgId = ORG_A;
const admin = context({ orgId, actor: { kind: 'person', id: PERSON_LINKED } });
const id = () => uuidv7(admin.clock);
const instant = (value: string) => Temporal.Instant.from(value);
const { winter, gig } = ORG_A_PRODUCTIONS;
const ensembleId = ORG_A_ENSEMBLES.chorus;
const seasonId = ORG_A_SEASONS['2026-27'];

async function setup(freshDb: FreshDb) {
  const client = await freshDb.migrator();
  await seedTaxonomy(client);
  await seedRosters(client);
  await seedAuditions(client);
  const pool = freshDb.appPool();
  const view = (at: string, which?: string) =>
    withReadTransaction(pool, admin, (tx) =>
      buildPipelineView(
        tx,
        { ...timeContext(new FixedClock(instant(at)), null), orgId },
        { ensembleId: which },
      ),
    );
  return { client, pool, view };
}

test('the pipeline commands are registered', () => {
  expect(commands).toContain(install);
  expect(commands).toContain(set);
});

dbTest(
  'five live audience definitions, header edges, rolling references and schedule dates',
  async ({ freshDb }) => {
    const { client, pool, view } = await setup(freshDb);
    const laterSeason = id();
    const later = id();
    await asTenant(client, orgId, async () => {
      const db = drizzle({ client });
      await db.insert(schema.season).values({
        orgId,
        id: laterSeason,
        name: 'Synthetic following season',
        startsOn: Temporal.PlainDate.from('2027-09-01'),
        endsOn: Temporal.PlainDate.from('2028-08-31'),
      });
      const event = SYNTHETIC_EVENTS.find(
        (e) => e.id === ORG_A_EVENTS.winter.concert,
      );
      if (!event) throw new Error('Missing event');
      for (const [productionId, season, at] of [
        [id(), seasonId, '2026-10-01T15:00:00Z'],
        [later, laterSeason, '2027-09-20T15:00:00Z'],
      ] as const) {
        await db.insert(schema.production).values({
          orgId,
          id: productionId,
          seasonId: season,
          ensembleId,
          name: 'Synthetic concert',
          state: 'confirmed',
        });
        const startsAt = instant(at);
        await db.insert(schema.event).values({
          ...event,
          id: id(),
          productionId,
          startsAt,
          endsAt: startsAt.add({ hours: 1 }),
          callAt: null,
        });
      }
      await db.insert(schema.event).values({
        ...event,
        id: id(),
        status: 'cancelled',
        startsAt: instant('2026-12-10T00:00:00Z'),
        endsAt: instant('2026-12-10T02:00:00Z'),
      });
      for (const [givenName, accepted, state] of [
        ['Returning', false, 'yes'],
        ['Joining', true, 'partial'],
        ['Pending', true, 'maybe'],
        ['Declined', true, 'no'],
      ] as const) {
        const orgPersonId = id();
        await db.insert(schema.orgPerson).values({
          orgId,
          id: orgPersonId,
          givenName,
          sharedFields: [],
          overriddenFields: [],
        });
        await db.insert(schema.rosterEntry).values({
          orgId,
          id: id(),
          orgPersonId,
          productionId: gig,
          rosterStateDefId: ORG_A_ROSTER_STATES[state],
          validDuring: { from: admin.clock.now(), to: null },
        });
        if (accepted)
          await db.insert(schema.audition).values({
            orgId,
            id: id(),
            orgPersonId,
            ensembleId,
            seasonId,
            auditionStageDefId: ORG_A_AUDITION_STAGES.accepted,
          });
      }
    });
    const { groupIds } = await runCommand(pool, admin, install, {});
    const report = await view('2026-11-21T14:00:00Z');
    expect(report).toMatchObject({
      current: {
        id: winter,
        firstEventStartsAt: '2026-11-10T00:00:00Z',
        performanceStartsAt: '2026-12-05T01:00:00Z',
      },
      next: {
        id: gig,
        firstEventStartsAt: '2027-01-16T00:00:00Z',
        performanceStartsAt: '2027-01-17T19:00:00Z',
      },
    });
    expect(
      Object.fromEntries(
        report.sections.map((s) => [
          s.presetKey,
          s.members.map((m) => m.displayName),
        ]),
      ),
    ).toEqual({
      next_undecided: ['Al', 'Pending'],
      returners: ['Returning'],
      joining_auditionees: ['Joining'],
      uncommitted_auditionees: ['Declined', 'Pending'],
      departures: ['Tenor Synthetic'],
    });
    const rolled = await view('2026-12-05T03:00:00Z');
    expect(rolled.current?.id).toBe(gig);
    expect(rolled.next?.id).toBe(later);
    expect(rolled.sections[0]?.members).toEqual([]);
    expect(rolled.sections[4]?.members.map((m) => m.displayName)).toContain(
      'Lin Linked',
    );
    const chamber = await view('2026-11-21T14:00:00Z', ORG_A_ENSEMBLES.chamber);
    expect(chamber.current).toBeNull();
    expect(chamber.sections[0]?.members).toEqual([]);

    const kind = createReportKindRegistry([pipelineReportKind]).get('pipeline');
    if (!kind) throw new Error('Missing pipeline');
    const plan = (at: string, params: unknown = {}) => {
      const firesAt = instant(at);
      return withReadTransaction(pool, admin, (tx) =>
        kind.plan(
          {
            ...admin,
            orgId,
            locale: 'en',
            appUrl: 'https://app.example.test/o/test',
          },
          tx,
          kind.parameters.parse(params),
          firesAt,
        ),
      );
    };
    // Local Nov 9 to Dec 4 is 25 days. Floor to Nov 21, including early UTC Nov 22.
    for (const day of ['2026-11-20T14:00:00Z', '2026-11-22T02:00:00Z'])
      expect(await plan(day)).toMatchObject({
        send: true,
        subjectRef: { type: 'production', id: gig },
        inbox: { title: 'Looking ahead to Synthetic Gig' },
      });
    expect(await plan('2026-11-22T14:00:00Z')).toEqual({ send: false });
    expect(await plan('2027-01-03T14:00:00Z')).toMatchObject({ send: true });
    expect(
      await plan('2027-01-03T14:00:00Z', { nextInSameSeason: true }),
    ).toEqual({ send: false });
    expect(await plan('2027-09-06T14:00:00Z')).toEqual({ send: false });
    const groupId = groupIds[0];
    await runCommand(pool, admin, setGroupExpressionCommand, {
      groupId,
      expression: {
        version: 1,
        root: { kind: 'people', ids: [ORG_A_PEOPLE[0]?.id] },
      },
    });
    await runCommand(pool, admin, updateGroupCommand, {
      groupId,
      name: '<b>Group & names</b>',
    });
    const { groupId: empty } = await runCommand(
      pool,
      admin,
      createGroupCommand,
      {
        name: 'Empty action',
      },
    );
    const sections = [
      { groupId: ORG_A_GROUPS.socialEmails, emphasis: 'info' },
      { groupId: empty, emphasis: 'action' },
      { groupId, emphasis: 'action' },
    ];
    const saved = await runCommand(pool, admin, set, { sections });
    expect(saved.changed).toBe(true);
    expect(await runCommand(pool, admin, set, { sections })).toEqual({
      changed: false,
      view: saved.view,
    });
    const planned = await plan('2026-11-21T14:00:00Z');
    if (!planned.send) throw new Error('Expected pipeline');
    expect(planned.data).toMatchObject({
      sections: [
        { presetKey: null },
        { groupId: empty, members: [] },
        {
          presetKey: 'next_undecided',
          members: [{ displayName: 'Lin Linked' }],
        },
      ],
    });
    const rendered = await renderTemplate(kind.compiled, planned.data, {
      locale: 'en',
      timeZone: 'America/New_York',
    });
    expect(rendered.subject).toBe(
      'Looking ahead to Synthetic Gig (as of November 21, 2026)',
    );
    expect(rendered.text).toMatchInlineSnapshot(`
   "Looking ahead to Synthetic Gig (as of November 21, 2026)
   Current: Synthetic Winter Concert · First event: November 9, 2026 · Performance: December 4, 2026
   Next: Synthetic Gig · First event: January 15, 2027 · Performance: January 17, 2027

   Social emails
   - Al
   - Bass

   Action needed: <b>Group & names</b>
   - Lin Linked
   "
 `);
    expect(rendered.html).not.toContain('Empty action');
    expect(rendered.html.match(/<ul>/g)).toHaveLength(2);
    expect(rendered.html.match(/<h2 /g)).toHaveLength(2);
    expect(rendered.html.match(/border-left/g)).toHaveLength(1);
    expect(rendered.html).toContain('&lt;b&gt;Group &amp; names&lt;/b&gt;');
    expect(rendered.html).toContain('/people/' + String(ORG_A_PEOPLE[0]?.id));
  },
);

dbTest(
  'pipeline members follow the next production section tree, then name, with unassigned last',
  async ({ freshDb }) => {
    const { client, pool, view } = await setup(freshDb);
    const groupId = ORG_A_GROUPS.chorusEmails;
    const { soprano, s2, a1, t2, bass } = ORG_A_SECTIONS;
    await asTenant(client, orgId, async () => {
      const db = drizzle({ client });
      for (const [familyName, sectionId] of [
        ['Zed', soprano],
        ['Able', s2],
        ['Absent', null],
      ] as const) {
        const orgPersonId = id();
        await db.insert(schema.orgPerson).values({
          orgId,
          id: orgPersonId,
          givenName: 'Synthetic',
          familyName,
          sharedFields: [],
          overriddenFields: [],
        });
        await db.insert(schema.groupMembership).values({
          orgId,
          id: id(),
          groupId,
          groupKind: 'manual',
          orgPersonId,
          validDuring: { from: admin.clock.now(), to: null },
        });
        if (sectionId)
          await db.insert(schema.productionSectionOverride).values({
            orgId,
            id: id(),
            orgPersonId,
            ensembleId,
            productionId: gig,
            sectionId,
          });
      }
    });
    await runCommand(pool, admin, set, {
      sections: [{ groupId, emphasis: 'info' }],
    });
    const report = await view('2026-11-21T14:00:00Z');
    expect(
      report.sections[0]?.members.map((m) => [m.sectionId, m.displayName]),
    ).toEqual([
      [soprano, 'Synthetic Zed'],
      [s2, 'Synthetic Able'],
      [s2, 'Lin Linked'],
      [a1, 'Al'],
      [t2, 'Tenor Synthetic'],
      [bass, 'Bass'],
      [null, 'Synthetic Absent'],
    ]);
  },
);

dbTest(
  'atomic installation, no-op events, cascade and replacement, rejection and access',
  async ({ freshDb }) => {
    const { client, pool } = await setup(freshDb);
    const unauthorized = {
      ...admin,
      actor: { kind: 'person' as const, id: PERSON_UNLINKED },
    };
    await expect(
      runCommand(pool, unauthorized, install, {}),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      runCommand(pool, unauthorized, set, { sections: [] }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const { groupId } = await runCommand(pool, admin, createGroupCommand, {
      name: 'Returning for the next production',
    });
    await expect(runCommand(pool, admin, install, {})).rejects.toMatchObject({
      code: 'name_taken',
      problemDetails: { key: 'returners' },
    });
    await runCommand(pool, admin, updateGroupCommand, {
      groupId,
      name: 'Other',
    });
    const first = await runCommand(pool, admin, install, {});
    expect(first.keys).toEqual(PIPELINE_PRESET_KEYS);
    expect(await runCommand(pool, admin, install, {})).toEqual({
      groupIds: [],
      keys: [],
      view: first.view,
    });
    await asTenant(client, orgId, () =>
      client.query('delete from person_group where org_id=$1 and id=$2', [
        orgId,
        first.groupIds[1],
      ]),
    );
    const second = await runCommand(pool, admin, install, {});
    expect(second.keys).toEqual(['returners']);
    expect(second.groupIds).toHaveLength(1);
    expect(first.groupIds).not.toContain(second.groupIds[0]);
    const section = { groupId, emphasis: 'action' };
    await expect(
      runCommand(pool, admin, set, {
        sections: [section, { ...section, groupId: groupId.toUpperCase() }],
      }),
    ).rejects.toMatchObject({ code: 'duplicate_group' });
    await expect(
      runCommand(pool, admin, set, {
        sections: [{ ...section, groupId: ORG_B_GROUPS.board }],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      runCommand(pool, admin, set, {
        sections: [section, { ...section, groupId: ORG_A_GROUPS.expression }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_audience', status: 422 });
    expect((await runCommand(pool, admin, install, {})).view).toEqual(
      second.view,
    );
    await runCommand(pool, admin, set, { sections: [section] });
    await runCommand(pool, admin, set, { sections: [] });
    const events = await withReadTransaction(pool, admin, (tx) =>
      tx
        .select()
        .from(schema.domainEvent)
        .orderBy(schema.domainEvent.xactId, schema.domainEvent.seq),
    );
    expect(
      events
        .filter((e) => e.type.startsWith('pipeline.'))
        .map((e) => e.payload),
    ).toEqual([
      { keys: first.keys, groupIds: first.groupIds },
      { keys: second.keys, groupIds: second.groupIds },
      { groupIds: [groupId] },
      { groupIds: [] },
    ]);
  },
);

dbTest(
  'install respects the section limit atomically and skips existing keys at capacity',
  async ({ freshDb }) => {
    const { client, pool } = await setup(freshDb);
    const rows = Array.from({ length: 19 }, (_, i) => ({
      orgId,
      id: id(),
      name: 'Synthetic ' + String(i),
      kind: 'manual',
    }));
    await asTenant(client, orgId, () =>
      drizzle({ client }).insert(schema.personGroup).values(rows),
    );
    const sections = rows.map((row) => ({ groupId: row.id, emphasis: 'info' }));
    await runCommand(pool, admin, set, { sections });
    await expect(runCommand(pool, admin, install, {})).rejects.toMatchObject({
      code: 'too_many_sections',
    });
    const input = { keys: ['next_undecided'] };
    const first = await runCommand(pool, admin, install, input);
    expect(first.keys).toEqual(input.keys);
    expect(await runCommand(pool, admin, install, input)).toEqual({
      keys: [],
      groupIds: [],
      view: first.view,
    });
    await expect(
      runCommand(pool, admin, install, { keys: ['departures'] }),
    ).rejects.toMatchObject({ code: 'too_many_sections' });
  },
);
