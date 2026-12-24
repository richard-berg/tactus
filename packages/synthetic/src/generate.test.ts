import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Temporal } from '@tactus/clock';
import { uuidv7 } from '@tactus/db';
import { FixedClock } from '@tactus/clock';
import { describe, expect, test } from 'vitest';
import { generateOrg, orderStages } from './generate.ts';
import {
  GENERATION_STAGES,
  SYNTHETIC_ANCHOR,
  type GenerationStage,
} from './index.ts';
import { createRng, seededUuidv7 } from './random.ts';
import { orgShapeSchema, PRESETS } from './shape.ts';
import { SYNTHETIC_TABLE_KEYS, type SyntheticOrg } from './types.ts';
import { at, byId, canonical } from './testing/helpers.ts';
import { validateSyntheticOrg } from './validate.ts';

const JULY = Temporal.Instant.from('2027-07-14T15:00:00Z');
const TZ = 'America/New_York';

/** #41's tables. */
const SKELETON = [
  'person',
  'org',
  'orgSettings',
  'orgPerson',
  'ensemble',
  'section',
  'sectionAssignment',
  'season',
  'eventType',
  'production',
  'event',
  'roleAssignment',
  'policyBinding',
] as const;

/**
 * #41's rows: its tables without the applicants who weren't accepted, whom the auditions stage adds
 * as OrgPersons (#121).
 */
const tables = (org: SyntheticOrg) => {
  const accepted = org.rows.auditionStageDef.find(
    (d) => d.category === 'accepted',
  )?.id;
  const applicants = new Set(
    org.rows.audition
      .filter((a) => a.auditionStageDefId !== accepted)
      .map((a) => a.orgPersonId),
  );
  const theirs = org.rows.orgPerson.filter((p) => applicants.has(p.id));
  const persons = new Set(theirs.map((p) => p.personId));
  return canonical({
    ...Object.fromEntries(SKELETON.map((key) => [key, org.rows[key]])),
    orgPerson: org.rows.orgPerson.filter((p) => !applicants.has(p.id)),
    person: org.rows.person.filter((p) => !persons.has(p.id)),
  });
};

describe('determinism', () => {
  test('the same options give the same plan, whatever was generated between', () => {
    const x = generateOrg({ seed: 'x' });
    const y = generateOrg({ seed: 'y' });
    const again = generateOrg({ seed: 'x' });
    expect(canonical(again)).toBe(canonical(x));
    expect(canonical(y)).not.toBe(canonical(x));
  });

  test("golden hash of this task's tables for seed 'golden'", () => {
    const hash = createHash('sha256')
      .update(tables(generateOrg({ seed: 'golden' })))
      .digest('hex');
    // Updating this needs a reason in the PR (README, "Determinism").
    expect(hash).toBe(
      'c1e19c35fd686ad35f9b7b8b03917bb6090614d074d54a9e8e2836cd1c50e976',
    );
  });

  test('an extra stage with its own stream changes no other row', () => {
    const before = tables(generateOrg({ seed: 'iso' }));
    const stages = GENERATION_STAGES as GenerationStage[];
    let drew = 0;
    stages.push({
      name: 'aaa-extra',
      after: ['org'],
      generate: (ctx) => {
        drew = ctx.rng.int(1, 10) + ctx.newId().length;
      },
    });
    try {
      expect(tables(generateOrg({ seed: 'iso' }))).toBe(before);
      expect(drew).toBeGreaterThan(0);
    } finally {
      stages.pop();
    }
  });
});

describe('plan IDs', () => {
  const V7 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  // The anchor's millisecond as 48 bits of hex, per RFC 9562.
  const prefix = SYNTHETIC_ANCHOR.epochMilliseconds
    .toString(16)
    .padStart(12, '0');

  test('are unique, version 7, and carry the anchor millisecond', () => {
    const org = generateOrg({ seed: 'ids' });
    const ids = SYNTHETIC_TABLE_KEYS.filter((k) => k !== 'org').flatMap((k) =>
      org.rows[k].map((row) => row.id),
    );
    ids.push(org.orgId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(V7);
      expect(id.replace('-', '').slice(0, 12)).toBe(prefix);
    }
  });

  test('seededUuidv7() has the layout of uuidv7()', () => {
    const seeded = seededUuidv7(
      createRng('a'),
      SYNTHETIC_ANCHOR.epochMilliseconds,
    );
    const real = uuidv7(new FixedClock(SYNTHETIC_ANCHOR));
    expect(seeded).toMatch(V7);
    expect(seeded.slice(0, 13)).toBe(real.slice(0, 13));
  });
});

test('the source uses no ambient randomness, clock, locale, or platform math', async () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const files = (await readdir(dir, { recursive: true })).filter(
    (f) =>
      f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('testing'),
  );
  expect(files.length).toBeGreaterThan(5);
  const banned = [
    /\bMath\.random\b/,
    /\bcrypto\b/,
    /\bDate\b/,
    /\bIntl\b/,
    /\btoLocale\w*/,
    /\bMath\.(exp|log|pow|sin|cos|tan)\b/,
    /\bSystemClock\b/,
    /\bTemporal\.Now\b/,
    /\.(sort|toSorted)\(\s*\)/,
  ];
  const found: string[] = [];
  for (const file of files) {
    const text = await readFile(join(dir, file), 'utf8');
    for (const pattern of banned)
      if (pattern.test(text)) found.push(`${file}: ${pattern.source}`);
  }
  expect(found).toEqual([]);
});

describe('orgShapeSchema', () => {
  const tiny = PRESETS.tiny;
  test('accepts both presets', () => {
    expect(orgShapeSchema.safeParse(PRESETS.tiny).success).toBe(true);
    expect(orgShapeSchema.safeParse(PRESETS.reference).success).toBe(true);
  });

  test.each([
    [
      'shares that do not sum to 1',
      {
        sections: [
          {
            name: 'P',
            abbreviation: 'P',
            sections: [{ name: 'L', abbreviation: 'L', share: 0.9 }],
          },
        ],
      },
    ],
    ['a rate above 1', { returnRate: 1.1 }],
    ['a rate below 0', { linkedRate: -0.1 }],
    ['min above max', { rehearsalsPerCycle: [6, 5] }],
    ['concert min above max', { concertsPerCycle: [2, 1] }],
    ['an unknown key', { extra: 1 }],
    [
      'an unknown nested key',
      { rehearsal: { weekday: 1, start: '19:00', minutes: 180, extra: 1 } },
    ],
  ])('rejects %s', (_name, patch) => {
    expect(orgShapeSchema.safeParse({ ...tiny, ...patch }).success).toBe(false);
  });
});

test('a cycle or an unknown name in after throws', () => {
  const stage = (name: string, after: string[]): GenerationStage => ({
    name,
    after,
    generate: () => undefined,
  });
  expect(() => orderStages([stage('a', ['b']), stage('b', ['a'])])).toThrow();
  expect(() => orderStages([stage('a', ['nope'])])).toThrow();
  expect(
    orderStages([stage('c', ['a']), stage('b', []), stage('a', [])]).map(
      (s) => s.name,
    ),
  ).toEqual(['a', 'b', 'c']);
});

test('validateSyntheticOrg() passes 50 tiny seeds', () => {
  for (let i = 0; i < 50; i++)
    expect(
      validateSyntheticOrg(generateOrg({ seed: `tiny-${String(i)}` })),
    ).toEqual([]);
});

test('validateSyntheticOrg() passes 5 reference seeds', () => {
  for (let i = 0; i < 5; i++)
    expect(
      validateSyntheticOrg(
        generateOrg({ seed: `ref-${String(i)}`, shape: 'reference' }),
      ),
    ).toEqual([]);
});

test('planning reference takes under 2 s', { timeout: 2_000 }, () => {
  generateOrg({ seed: 'speed', shape: 'reference' });
});

test('options set the org, its ID, slug, name, and status', () => {
  const orgId = '01920000-0000-7000-8000-00000000000a';
  const org = generateOrg({
    seed: 'o',
    orgId,
    slug: 'my-org',
    name: 'My Org',
    status: 'live',
  });
  expect(at(org.rows.org)).toMatchObject({
    id: orgId,
    slug: 'my-org',
    name: 'My Org',
    status: 'live',
  });
  expect(String(at(org.rows.org).wentLiveAt)).toBe('2027-01-20T00:00:00Z');
  const plain = generateOrg({ seed: 'o' });
  expect(plain.status).toBe('evaluation');
  expect(at(plain.rows.org).wentLiveAt).toBeNull();
  expect(at(plain.rows.org).slug).toMatch(/^synthetic-[0-9a-f]{8}$/);
  expect(at(plain.rows.org).name).toMatch(/^Synthetic Chorale [0-9a-f]{4}$/);
  expect(() => generateOrg({ seed: 'o', slug: 'Not A Slug' })).toThrow();
});

// Anchors: the default (January), July, the first days of a season, its last days, and
// during a Monday rehearsal (19:30 in New York).
const ANCHORS = [
  SYNTHETIC_ANCHOR,
  JULY,
  Temporal.Instant.from('2027-09-01T12:00:00Z'),
  Temporal.Instant.from('2027-08-30T23:30:00Z'),
  Temporal.Instant.from('2027-01-19T00:30:00Z'),
];

describe.each(['tiny', 'reference'] as const)('%s, over 10 seeds', (preset) => {
  const shape = PRESETS[preset];
  const plans = ANCHORS.flatMap((anchor) =>
    Array.from({ length: 10 }, (_, i) => ({
      anchor,
      seed: `${preset}-${String(i)}`,
    })),
  );

  test('seasons, singers, cycles, rehearsals, retreats, and handles', () => {
    for (const { anchor, seed } of plans) {
      const org = generateOrg({ seed, shape: preset, anchor });
      expect(validateSyntheticOrg(org)).toEqual([]);
      const { rows, handles } = org;
      const local = (i: Temporal.Instant) => i.toZonedDateTimeISO(TZ);
      const ended = (e: { endsAt: Temporal.Instant }) =>
        Temporal.Instant.compare(e.endsAt, anchor) <= 0;

      // Seasons: inclusive, contiguous, from 1 September.
      const seasons = [...rows.season].sort((a, b) =>
        Temporal.PlainDate.compare(a.startsOn, b.startsOn),
      );
      expect(seasons).toHaveLength(shape.pastSeasons + 2);
      seasons.forEach((s, i) => {
        expect([s.startsOn.month, s.startsOn.day]).toEqual([9, 1]);
        expect([s.endsOn.month, s.endsOn.day]).toEqual([8, 31]);
        const next = seasons[i + 1];
        if (next)
          expect(String(s.endsOn.add({ days: 1 }))).toBe(String(next.startsOn));
      });
      const current = byId(seasons, handles.currentSeason);
      const today = local(anchor).toPlainDate();
      expect(
        Temporal.PlainDate.compare(current.startsOn, today),
      ).toBeLessThanOrEqual(0);
      expect(
        Temporal.PlainDate.compare(current.endsOn, today),
      ).toBeGreaterThanOrEqual(0);
      expect(at(seasons, seasons.length - 1).id).toBe(handles.nextSeason);

      // Exactly activeMembers singers per past and current season, none in the next.
      for (const season of seasons) {
        const from = season.startsOn.toZonedDateTime(TZ).toInstant();
        const singers = rows.sectionAssignment.filter((a) =>
          a.validDuring.from.equals(from),
        );
        expect(singers).toHaveLength(
          season.id === handles.nextSeason ? 0 : shape.activeMembers,
        );
        expect(new Set(singers.map((a) => a.orgPersonId)).size).toBe(
          singers.length,
        );
      }
      // Staff and board; applicants (#121) aren't singers either, but have auditions.
      expect(
        rows.orgPerson.filter(
          (p) =>
            !rows.sectionAssignment.some((a) => a.orgPersonId === p.id) &&
            !rows.audition.some((a) => a.orgPersonId === p.id),
        ),
      ).toHaveLength(shape.nonSingers);
      const openAdmins = rows.roleAssignment.filter(
        (r) => r.role === 'org_admin' && r.validDuring.to === null,
      );
      expect(openAdmins).toHaveLength(shape.admins);

      // Cycles and gigs per season.
      const typeName = (e: { eventTypeId: string }) =>
        byId(rows.eventType, e.eventTypeId).name;
      for (const season of seasons) {
        const productions = rows.production.filter(
          (p) => p.seasonId === season.id,
        );
        const isGig = (id: string) =>
          rows.event.some(
            (e) => e.productionId === id && typeName(e) === 'Gig',
          );
        expect(productions.filter((p) => isGig(p.id))).toHaveLength(shape.gigs);
        expect(productions.filter((p) => !isGig(p.id))).toHaveLength(
          shape.concertCycles,
        );
        const own = rows.event.filter((e) =>
          productions.some((p) => p.id === e.productionId),
        );
        const retreats = own.filter((e) => e.title.includes('Retreat'));
        expect(retreats).toHaveLength(shape.retreatsPerSeason);
        for (const r of retreats) {
          expect(typeName(r)).toBe('Rehearsal');
          expect(r.weightOverride).toBe('2.00');
          expect(local(r.startsAt).dayOfWeek).toBe(6);
          expect([local(r.startsAt).hour, local(r.endsAt).hour]).toEqual([
            10, 17,
          ]);
        }
        for (const production of productions.filter((p) => !isGig(p.id))) {
          const rehearsals = own.filter(
            (e) =>
              e.productionId === production.id &&
              typeName(e) === 'Rehearsal' &&
              !e.title.includes('Retreat'),
          );
          const concerts = own.filter(
            (e) =>
              e.productionId === production.id && typeName(e) === 'Concert',
          );
          expect(rehearsals.length).toBeGreaterThanOrEqual(
            shape.rehearsalsPerCycle[0],
          );
          expect(rehearsals.length).toBeLessThanOrEqual(
            shape.rehearsalsPerCycle[1],
          );
          expect(concerts.length).toBeGreaterThanOrEqual(
            shape.concertsPerCycle[0],
          );
          expect(concerts.length).toBeLessThanOrEqual(
            shape.concertsPerCycle[1],
          );
          // Mondays at 19:00 wall clock, on both sides of every DST change.
          for (const r of rehearsals) {
            const start = local(r.startsAt);
            expect([start.dayOfWeek, start.hour, start.minute]).toEqual([
              1, 19, 0,
            ]);
          }
        }
        expect(rows.event.filter((e) => e.productionId === null).length).toBe(
          seasons.length * shape.standaloneEventsPerSeason,
        );
      }

      // Production states.
      for (const p of rows.production) {
        const events = rows.event.filter((e) => e.productionId === p.id);
        if (p.seasonId === handles.nextSeason) {
          expect(['proposed', 'polling']).toContain(p.state);
          if (p.state === 'polling')
            expect(events.map((e) => e.status)).toEqual(
              events.map(() => 'tentative'),
            );
        } else if (p.state !== 'cancelled') {
          expect(p.state).toBe(events.every(ended) ? 'completed' : 'confirmed');
        }
      }

      // Handles.
      const person = (id: string) => byId(rows.orgPerson, id);
      const activeRoles = (id: string) =>
        rows.roleAssignment.filter(
          (r) =>
            r.orgPersonId === id &&
            Temporal.Instant.compare(r.validDuring.from, anchor) <= 0 &&
            (r.validDuring.to === null ||
              Temporal.Instant.compare(anchor, r.validDuring.to) < 0),
        );
      const sections = (id: string) =>
        rows.sectionAssignment.filter((a) => a.orgPersonId === id);
      const open = (id: string) =>
        sections(id).some((a) => a.validDuring.to === null);
      expect(person(handles.admin).personId).not.toBeNull();
      expect(sections(handles.admin)).toEqual([]);
      expect(activeRoles(handles.admin).map((r) => r.role)).toContain(
        'org_admin',
      );
      expect(person(handles.member).personId).not.toBeNull();
      expect(open(handles.member)).toBe(true);
      expect(activeRoles(handles.member).map((r) => r.role)).toEqual([
        'member',
      ]);
      expect(sections(handles.alum).length).toBeGreaterThan(0);
      expect(open(handles.alum)).toBe(false);
      expect(activeRoles(handles.alum)).toEqual([]);
      expect(person(handles.unlinked).personId).toBeNull();
      expect(activeRoles(handles.unlinked)).toEqual([]);

      const eventsOf = (id: string) =>
        rows.event.filter((e) => e.productionId === id);
      const live = rows.event.filter((e) => e.status !== 'cancelled');
      const tracked = live.filter(
        (e) => byId(rows.eventType, e.eventTypeId).tracksAttendance,
      );
      expect(byId(rows.production, handles.pastProduction).state).toBe(
        'completed',
      );
      const currentProduction = byId(
        rows.production,
        handles.currentProduction,
      );
      expect(currentProduction.state).toBe('confirmed');
      const currentTracked = tracked.filter(
        (e) => e.productionId === currentProduction.id,
      );
      expect(currentTracked.some(ended)).toBe(true);
      expect(
        currentTracked.some(
          (e) => Temporal.Instant.compare(e.startsAt, anchor) > 0,
        ),
      ).toBe(true);

      // X6: the earliest anchor (last non-cancelled event) after the current production's.
      const anchorOf = (id: string) =>
        eventsOf(id)
          .filter((e) => e.status !== 'cancelled')
          .map((e) => e.startsAt)
          .sort((a, b) => Temporal.Instant.compare(a, b))
          .at(-1);
      const after = anchorOf(handles.currentProduction);
      const next = anchorOf(handles.nextProduction);
      if (!after || !next) throw new Error('no anchor');
      expect(Temporal.Instant.compare(next, after)).toBeGreaterThan(0);
      for (const p of rows.production) {
        const a = p.state === 'cancelled' ? undefined : anchorOf(p.id);
        if (a && Temporal.Instant.compare(a, after) > 0)
          expect(Temporal.Instant.compare(a, next)).toBeGreaterThanOrEqual(0);
      }
      const nextSeasonProduction = byId(
        rows.production,
        handles.nextSeasonProduction,
      );
      expect(nextSeasonProduction.seasonId).toBe(handles.nextSeason);
      expect(['polling', 'proposed']).toContain(nextSeasonProduction.state);

      const pastRehearsal = byId(rows.event, handles.pastRehearsal);
      expect(pastRehearsal.productionId).toBe(currentProduction.id);
      expect(typeName(pastRehearsal)).toBe('Rehearsal');
      expect(pastRehearsal.status).toBe('scheduled');
      expect(ended(pastRehearsal)).toBe(true);
      const upcoming = tracked
        .filter((e) => Temporal.Instant.compare(e.startsAt, anchor) > 0)
        .sort((a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt));
      expect(handles.nextRehearsal).toBe(at(upcoming).id);
      expect(typeName(at(upcoming))).toBe('Rehearsal');
      expect(at(upcoming).productionId).toBe(currentProduction.id);
      expect(byId(rows.event, handles.retreat).weightOverride).toBe('2.00');
      const cancelled = byId(rows.event, handles.cancelledEvent);
      expect(typeName(cancelled)).toBe('Rehearsal');
      expect(cancelled.status).toBe('cancelled');
      expect(ended(cancelled)).toBe(true);

      // Nothing is recorded after the anchor, and instants are at whole minutes.
      for (const range of [...rows.sectionAssignment, ...rows.roleAssignment])
        expect(
          Temporal.Instant.compare(range.validDuring.from, anchor),
        ).toBeLessThanOrEqual(0);
      for (const e of rows.event)
        expect(e.startsAt.epochMilliseconds % 60_000).toBe(0);
    }
    // 50 plans, each with its participation rows: more than the default timeout under load.
  }, 180_000);
});

test('synthetic contacts are undeliverable', () => {
  const org = generateOrg({ seed: 'contacts', shape: 'reference' });
  const slug = at(org.rows.org).slug;
  for (const row of [...org.rows.person, ...org.rows.orgPerson]) {
    expect(row.email).toMatch(
      new RegExp(`^[a-z]+\\.[a-z]+\\.\\d+@${slug}\\.example\\.test$`),
    );
    expect(row.phone).toMatch(/^555-01\d\d$/);
  }
});

test('the name lists have at least 200 distinct names each', async () => {
  const { FAMILY_NAMES, GIVEN_NAMES } = await import('./names.ts');
  expect(new Set(GIVEN_NAMES).size).toBeGreaterThanOrEqual(200);
  expect(new Set(FAMILY_NAMES).size).toBeGreaterThanOrEqual(200);
});

// The next season's cycles can't end before the cycle in progress does, or there'd be no
// `nextProduction` (a long running cycle late in its season).
// 1000 plans, each with its participation rows: more than the default timeout under load.
test(
  'a custom shape with long cycles and no gigs still has every handle',
  { timeout: 180_000 },
  () => {
    const shape = {
      ...PRESETS.tiny,
      gigs: 0,
      rehearsalsPerCycle: [3, 51] as [number, number],
      concertsPerCycle: [1, 3] as [number, number],
    };
    const start = Temporal.Instant.from('2027-01-01T00:00:00Z');
    for (let i = 0; i < 1000; i++) {
      const anchor = start.add({ hours: (i * 7919) % 18000 });
      const org = generateOrg({ seed: `f${String(i)}`, shape, anchor });
      expect(validateSyntheticOrg(org)).toEqual([]);
    }
  },
);
