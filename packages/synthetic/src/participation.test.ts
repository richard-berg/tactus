import { createHash } from 'node:crypto';
import { Temporal } from '@tactus/clock';
import { describe, expect, test } from 'vitest';
import { generateOrg, orderStages } from './generate.ts';
import { GENERATION_STAGES } from './pipeline.ts';
import { SYNTHETIC_ANCHOR, SYNTHETIC_SENSITIVE_PREFIX } from './constants.ts';
import { orgShapeSchema, PRESETS } from './shape.ts';
import { at, byId, canonical } from './testing/helpers.ts';
import {
  before,
  expectedCells,
  onLeave,
  tracked,
} from './testing/participation.ts';
import type { SyntheticOrg } from './types.ts';
import { validateSyntheticOrg } from './validate.ts';

test('golden hash of the whole plan for seed "golden"', () => {
  const hash = createHash('sha256')
    .update(canonical(generateOrg({ seed: 'golden' })))
    .digest('hex');
  // Updating this needs a reason in the PR (README, "Determinism").
  expect(hash).toBe(
    '64d7a05df940a4b0f5589da7585edb89e70add8995784d60b3f5b1d643c53e77',
  );
});

test('the participation stages run after what they read', () => {
  const names = orderStages(GENERATION_STAGES).map((s) => s.name);
  const after = (a: string, b: string) => {
    expect(names.indexOf(a)).toBeGreaterThan(names.indexOf(b));
  };
  after('definitions', 'org');
  after('auditions', 'people');
  after('auditions', 'definitions');
  // Applicants are new OrgPersons, which `history` must not take for staff.
  after('auditions', 'history');
  after('groupsPositions', 'history');
  after('rosters', 'schedule');
  after('rsvps', 'rosters');
  after('leaves', 'rosters');
  after('attendance', 'rsvps');
  after('attendance', 'leaves');
});

describe('orgShapeSchema, participation knobs', () => {
  const tiny = PRESETS.tiny;
  test('the presets have the issue’s values', () => {
    expect(orgShapeSchema.parse(PRESETS.reference)).toMatchObject({
      auditions: {
        acceptRate: 0.4,
        outcomeMix: { waitlisted: 0.25, declined: 0.5, withdrawn: 0.25 },
      },
      rosterMix: { yes: 0.8, partial: 0.07, maybe: 0.05, no: 0.08 },
      rosterChangeRate: 0.1,
      partialOffEvents: 2,
      rsvp: {
        responseRate: 0.7,
        valueMix: { yes: 0.86, partial: 0.04, no: 0.1 },
        noteRate: 0.05,
        adminShare: 0.1,
      },
      reliabilityTiers: [
        { share: 0.6, presentRate: 0.95 },
        { share: 0.3, presentRate: 0.85 },
        { share: 0.1, presentRate: 0.6 },
      ],
      notPresentMix: { late: 0.35, absent: 0.45, excused: 0.2 },
      absentGivenNoRsvp: 0.9,
      unmarkedRate: 0.02,
      attendanceNoteRate: 0.1,
      leavesPerSeason: 3,
      leaveWeeks: [2, 6],
      groups: { chorusEmails: 0.95, socialEmails: 0.6, boardSize: 7 },
    });
    expect(orgShapeSchema.parse(tiny)).toMatchObject({
      rosterChangeRate: 0.25,
      partialOffEvents: 1,
      rsvp: { responseRate: 0.7, noteRate: 0.25, adminShare: 0.25 },
      unmarkedRate: 0.05,
      attendanceNoteRate: 0.5,
      leavesPerSeason: 1,
      leaveWeeks: [2, 2],
      groups: { chorusEmails: 0.9, socialEmails: 0.5, boardSize: 3 },
    });
  });

  test.each([
    [
      'a rosterMix that does not sum to 1',
      { rosterMix: { ...tiny.rosterMix, yes: 0.7 } },
    ],
    [
      'a valueMix that does not sum to 1',
      {
        rsvp: { ...tiny.rsvp, valueMix: { yes: 0.9, partial: 0.1, no: 0.1 } },
      },
    ],
    ['a rate above 1', { unmarkedRate: 1.1 }],
    ['a rate below 0', { rosterChangeRate: -0.1 }],
    ['a nested rate above 1', { rsvp: { ...tiny.rsvp, adminShare: 2 } }],
    [
      'tiers that do not sum to 1',
      { reliabilityTiers: [{ share: 0.5, presentRate: 0.9 }] },
    ],
  ])('rejects %s', (_name, patch) => {
    expect(orgShapeSchema.safeParse({ ...tiny, ...patch }).success).toBe(false);
  });

  test('accepts a mix within 0.001 of 1', () => {
    const rosterMix = { ...tiny.rosterMix, yes: tiny.rosterMix.yes + 0.0005 };
    expect(orgShapeSchema.safeParse({ ...tiny, rosterMix }).success).toBe(true);
  });
});

const ANCHORS = [
  SYNTHETIC_ANCHOR,
  Temporal.Instant.from('2027-07-14T15:00:00Z'),
  Temporal.Instant.from('2027-09-01T12:00:00Z'),
  Temporal.Instant.from('2027-08-30T23:30:00Z'),
  Temporal.Instant.from('2027-01-19T00:30:00Z'),
];

describe.each(['tiny', 'reference'] as const)('%s participation', (preset) => {
  const shape = PRESETS[preset];
  // 10 seeds at the default anchor, for the rates, and two more at each other one.
  const seeds = Array.from({ length: 10 }, (_, i) => `${preset}-${String(i)}`);
  const plans: SyntheticOrg[] = seeds.map((seed) =>
    generateOrg({ seed, shape: preset }),
  );
  const elsewhere = ANCHORS.slice(1).flatMap((anchor) =>
    seeds
      .slice(0, 2)
      .map((seed) => generateOrg({ seed, shape: preset, anchor })),
  );
  const all = [...plans, ...elsewhere];

  test('every plan is valid', () => {
    for (const org of all) expect(validateSyntheticOrg(org)).toEqual([]);
  });

  test('definitions', () => {
    for (const org of all) {
      const { rows } = org;
      expect(rows.rosterStateDef.map((d) => [d.name, d.category])).toEqual([
        ['Yes', 'on_roster'],
        ['Partial', 'on_roster'],
        ['Maybe', 'candidate'],
        ['No', 'off_roster'],
      ]);
      expect(
        rows.attendanceValueDef.map((d) => [
          d.name,
          d.category,
          d.credit,
          d.flagInDebrief,
        ]),
      ).toEqual([
        ['Present', 'present', '1.000', false],
        ['Late', 'partial', '0.500', true],
        ['Partial', 'partial', '0.500', false],
        ['Absent', 'absent', '0.000', false],
        ['Excused', 'excused', null, false],
        ['Leave', 'excused', null, false],
      ]);
      expect(rows.auditionStageDef.map((d) => d.category)).toEqual([
        'inquiry',
        'scheduled',
        'auditioned',
        'accepted',
        'waitlisted',
        'declined',
        'withdrawn',
      ]);
    }
  });

  test('every sensitive value is prefixed', () => {
    for (const org of all) {
      const values = [
        ...org.rows.audition.map((a) => a.auditionNotes),
        ...org.rows.leave.map((l) => l.leaveReason),
        ...org.rows.attendance.map((a) => a.attendanceNote),
      ].filter((v) => v !== null);
      expect(values.length).toBeGreaterThan(0);
      for (const v of values)
        expect(v.startsWith(SYNTHETIC_SENSITIVE_PREFIX)).toBe(true);
    }
  });

  test('Partial marks are only at retreats, and Late never is', () => {
    for (const org of all) {
      const id = (name: string) =>
        at(org.rows.attendanceValueDef.filter((d) => d.name === name)).id;
      for (const mark of org.rows.attendance) {
        const event = byId(org.rows.event, mark.eventId);
        const retreat = event.title.includes('Retreat');
        if (mark.attendanceValueDefId === id('Partial'))
          expect(retreat).toBe(true);
        if (mark.attendanceValueDefId === id('Late'))
          expect(retreat).toBe(false);
        expect(mark.attendanceValueDefId).not.toBe(id('Leave'));
      }
    }
  });

  test('marks are for expected people at past events, and unmarkedRate are left', () => {
    let cells = 0;
    let unmarked = 0;
    for (const org of plans) {
      const marks = new Set(
        org.rows.attendance.map((a) => `${a.orgPersonId} ${a.eventId}`),
      );
      const open = expectedCells(org).filter(
        (c) =>
          tracked(org, c.event) &&
          !before(org.anchor, c.event.endsAt) &&
          !onLeave(org, c),
      );
      const marked = open.filter((c) =>
        marks.has(`${c.orgPersonId} ${c.event.id}`),
      );
      expect(marked).toHaveLength(org.rows.attendance.length);
      cells += open.length;
      unmarked += open.length - marked.length;
    }
    expect(Math.abs(unmarked / cells - shape.unmarkedRate)).toBeLessThan(
      shape.unmarkedRate / 2,
    );
  });

  test('RSVPs precede their events, and future events get about half', () => {
    const counts = { past: [0, 0], future: [0, 0] };
    for (const org of plans) {
      const answered = new Set(
        org.rows.rsvp.map((r) => `${r.orgPersonId} ${r.eventId}`),
      );
      for (const r of org.rows.rsvp) {
        expect(
          before(r.recordedAt, byId(org.rows.event, r.eventId).startsAt),
        ).toBe(true);
        expect(before(org.anchor, r.recordedAt)).toBe(false);
      }
      for (const c of expectedCells(org)) {
        const bucket = before(org.anchor, c.event.startsAt)
          ? counts.future
          : counts.past;
        bucket[0] = (bucket[0] ?? 0) + 1;
        if (answered.has(`${c.orgPersonId} ${c.event.id}`))
          bucket[1] = (bucket[1] ?? 0) + 1;
      }
    }
    const rate = ([cells = 0, got = 0]: number[]) => got / cells;
    expect(Math.abs(rate(counts.past) - 0.7)).toBeLessThan(0.05);
    expect(Math.abs(rate(counts.future) - 0.35)).toBeLessThan(0.05);
    const sources = new Set(
      plans.flatMap((o) => o.rows.rsvp.map((r) => r.source)),
    );
    expect(sources).toEqual(new Set(['self', 'admin']));
    expect(plans.some((o) => o.rows.rsvp.some((r) => r.note !== null))).toBe(
      true,
    );
  });

  test('leaves: approved before they start, a few others, and marks left to approval', () => {
    for (const org of all) {
      const { rows, anchor } = org;
      const approved = rows.leave.filter((l) => l.status === 'approved');
      expect(approved.length).toBeGreaterThan(0);
      expect(rows.leave.some((l) => l.status !== 'approved')).toBe(true);
      for (const l of approved) {
        const starts = l.startsOn
          .toZonedDateTime(org.shape.timeZone)
          .toInstant();
        if (!l.approvedAt) throw new Error('approved without approvedAt');
        expect(before(l.approvedAt, starts)).toBe(true);
        expect(before(anchor, l.approvedAt)).toBe(false);
        const days = l.startsOn.until(l.endsOn).days + 1;
        expect(days).toBeGreaterThanOrEqual(shape.leaveWeeks[0] * 7);
        expect(days).toBeLessThanOrEqual(shape.leaveWeeks[1] * 7);
      }
      for (const l of rows.leave.filter((x) => x.status !== 'approved'))
        expect(l.approvedAt).toBeNull();
      const covered = expectedCells(org).filter(
        (c) => tracked(org, c.event) && onLeave(org, c),
      );
      expect(covered.length).toBeGreaterThan(0);
      const marks = new Set(
        rows.attendance.map((a) => `${a.orgPersonId} ${a.eventId}`),
      );
      for (const c of covered)
        expect(marks.has(`${c.orgPersonId} ${c.event.id}`)).toBe(false);
    }
  });

  test('every new singer had an accepted audition the season before', () => {
    for (const org of all) {
      const { rows, shape: planned } = org;
      const seasons = [...rows.season].sort((a, b) =>
        Temporal.PlainDate.compare(a.startsOn, b.startsOn),
      );
      const accepted = byId(
        rows.auditionStageDef,
        at(rows.auditionStageDef.filter((d) => d.category === 'accepted')).id,
      ).id;
      const starts = (i: number) =>
        at(seasons, i).startsOn.toZonedDateTime(planned.timeZone).toInstant();
      const seen = new Set<string>();
      let newSingers = 0;
      for (const [i, season] of seasons.entries()) {
        const singers = rows.sectionAssignment.filter((a) =>
          a.validDuring.from.equals(starts(i)),
        );
        for (const a of singers) {
          if (seen.has(a.orgPersonId)) continue;
          seen.add(a.orgPersonId);
          if (i === 0) continue;
          newSingers += 1;
          const found = at(
            rows.audition.filter(
              (x) =>
                x.orgPersonId === a.orgPersonId &&
                x.seasonId === at(seasons, i - 1).id,
            ),
          );
          expect(found.auditionStageDefId).toBe(accepted);
          if (!found.inquiredAt || !found.scheduledAt)
            throw new Error('no dates');
          expect(before(found.inquiredAt, starts(i))).toBe(true);
          expect(before(found.scheduledAt, starts(i))).toBe(true);
          expect(before(org.anchor, found.scheduledAt)).toBe(false);
        }
        expect(season.id).toBeDefined();
      }
      expect(
        rows.audition.filter((a) => a.auditionStageDefId === accepted),
      ).toHaveLength(newSingers);
      // acceptRate .4: about 1.5 others per accepted one.
      expect(rows.audition.length - newSingers).toBeGreaterThanOrEqual(
        newSingers,
      );
    }
  });

  test('rosters: overrides for Partial singers, and section overrides in the ensemble', () => {
    for (const org of all) {
      const { rows } = org;
      const partial = at(
        rows.rosterStateDef.filter((d) => d.name === 'Partial'),
      ).id;
      for (const o of rows.rosterEventOverride) {
        expect(o.category).toBe('off_roster');
        const event = byId(rows.event, o.eventId);
        expect(o.productionId).toBe(event.productionId);
        expect(
          rows.rosterEntry.some(
            (e) =>
              e.orgPersonId === o.orgPersonId &&
              e.productionId === o.productionId &&
              e.rosterStateDefId === partial,
          ),
        ).toBe(true);
      }
      expect(rows.productionSectionOverride.length).toBeGreaterThan(0);
    }
    expect(plans.some((o) => o.rows.rosterEventOverride.length > 0)).toBe(true);
    expect(
      plans.some((o) =>
        o.rows.rosterEntry.some((e) => e.validDuring.to !== null),
      ),
    ).toBe(true);
  });

  test('groups and positions', () => {
    for (const org of all) {
      const { rows } = org;
      expect(rows.personGroup.map((g) => g.name)).toEqual([
        'Chorus Emails',
        'Social Emails',
        'Board',
      ]);
      expect(rows.position.map((p) => p.name)).toEqual([
        'Section Leader',
        'Section Coordinator',
        'Artistic Director',
        'Executive Director',
      ]);
      const board = rows.groupMembership.filter(
        (m) => m.groupId === at(rows.personGroup, 2).id,
      );
      expect(board).toHaveLength(shape.groups.boardSize);
      expect(board.every((m) => m.validDuring.to === null)).toBe(true);
      const parents = rows.section.filter((s) => s.parentSectionId === null);
      const leaders = rows.positionHolder.filter(
        (h) =>
          h.positionId === at(rows.position).id && h.validDuring.to === null,
      );
      expect(leaders).toHaveLength(parents.length);
    }
  });

  test('the added handles meet their definitions', () => {
    for (const org of all) {
      const { rows, handles, anchor } = org;
      const open = (f: { validDuring: { to: unknown } }) =>
        f.validDuring.to === null;
      const leader = byId(rows.orgPerson, handles.sectionLeader);
      expect(leader.personId).not.toBeNull();
      expect(
        rows.positionHolder.some(
          (h) =>
            h.orgPersonId === leader.id &&
            h.positionId === at(rows.position).id &&
            open(h),
        ),
      ).toBe(true);
      expect(
        rows.roleAssignment.some(
          (r) => r.orgPersonId === leader.id && r.role === 'member' && open(r),
        ),
      ).toBe(true);
      const applicant = handles.applicant;
      expect(
        rows.audition.some(
          (a) =>
            a.orgPersonId === applicant &&
            [handles.currentSeason, handles.nextSeason].includes(a.seasonId),
        ),
      ).toBe(true);
      for (const list of [rows.sectionAssignment, rows.roleAssignment])
        expect(list.some((r) => r.orgPersonId === applicant)).toBe(false);

      const on = (table: 'rsvp' | 'attendance', eventId: string) =>
        rows[table].filter((r) => r.eventId === eventId).length;
      expect(on('attendance', handles.pastRehearsal)).toBeGreaterThan(0);
      expect(on('rsvp', handles.nextRehearsal)).toBeGreaterThan(0);
      expect(on('rsvp', handles.cancelledEvent)).toBeGreaterThan(0);
      expect(on('attendance', handles.cancelledEvent)).toBe(0);
      const entry = at(
        rows.rosterEntry.filter(
          (e) =>
            e.orgPersonId === handles.member &&
            e.productionId === handles.currentProduction &&
            !before(anchor, e.validDuring.from) &&
            open(e),
        ),
      );
      expect(byId(rows.rosterStateDef, entry.rosterStateDefId).category).toBe(
        'on_roster',
      );
    }
  });
});

test('a custom shape with one to three singers still has every handle', () => {
  const start = Temporal.Instant.from('2027-01-01T00:00:00Z');
  for (let i = 0; i < 150; i++) {
    const shape = { ...PRESETS.tiny, activeMembers: 1 + (i % 3) };
    const anchor = start.add({ hours: (i * 7919) % 9000 });
    const org = generateOrg({ seed: `s${String(i)}`, shape, anchor });
    expect(validateSyntheticOrg(org)).toEqual([]);
  }
});
