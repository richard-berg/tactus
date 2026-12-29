import { Temporal } from '@tactus/clock';
import { seasonRange } from '@tactus/domain';
import { canary } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { at, byId } from './testing/helpers.ts';
import type { SyntheticOrg } from './types.ts';
import { validateSyntheticOrg } from './validate.ts';

const OTHER = '01920000-0000-7000-8000-0000000000ff';
const AFTER = Temporal.Instant.from('2030-01-01T00:00:00Z');

/** Breaks a fresh tiny plan and returns the problems and the ID of the broken row. */
function broken(breakIt: (org: SyntheticOrg, secret: string) => string) {
  const org = generateOrg({ seed: 'broken' });
  const secret = canary('value');
  const id = breakIt(org, secret);
  const problems = validateSyntheticOrg(org);
  expect(problems.join('\n')).not.toContain(secret);
  return { problems, id };
}

const cases: [string, string, (org: SyntheticOrg, secret: string) => string][] =
  [
    [
      'orgId',
      'ensemble',
      (org, secret) => {
        const row = at(org.rows.ensemble);
        Object.assign(row, { orgId: OTHER, name: secret });
        return row.id;
      },
    ],
    [
      'uniqueIds',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        org.rows.orgPerson.push({ ...row, givenName: secret });
        return row.id;
      },
    ],
    [
      'references',
      'sectionAssignment',
      (org) => {
        const row = at(org.rows.sectionAssignment);
        row.sectionId = OTHER;
        return row.id;
      },
    ],
    [
      'noOverlap',
      'sectionAssignment',
      (org) => {
        const row = at(org.rows.sectionAssignment);
        org.rows.sectionAssignment.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'noOverlap',
      'roleAssignment',
      (org) => {
        const row = at(org.rows.roleAssignment);
        org.rows.roleAssignment.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'productionState',
      'production',
      (org, secret) => {
        const row = byId(org.rows.production, org.handles.currentProduction);
        Object.assign(row, { state: 'completed', name: secret });
        return row.id;
      },
    ],
    [
      'seasons',
      'season',
      (org, secret) => {
        const row = byId(org.rows.season, org.handles.nextSeason);
        Object.assign(row, {
          startsOn: row.startsOn.add({ days: 1 }),
          name: secret,
        });
        return row.id;
      },
    ],
    [
      'eventSeason',
      'event',
      (org, secret) => {
        const row = at(
          org.rows.event.filter(
            (e) =>
              e.productionId === org.handles.nextSeasonProduction &&
              e.title === 'Concert',
          ),
        );
        row.startsAt = row.startsAt.add({ hours: 24 * 365 });
        row.endsAt = row.endsAt.add({ hours: 24 * 365 });
        row.title = secret;
        return row.id;
      },
    ],
    [
      'productionCollision',
      'event',
      (org, secret) => {
        const row = byId(org.rows.event, org.handles.pastRehearsal);
        const other = at(
          org.rows.production.filter((p) => p.id !== row.productionId),
        );
        org.rows.event.push({
          ...row,
          id: OTHER,
          productionId: other.id,
          title: secret,
        });
        return OTHER;
      },
    ],
    [
      'notAfterAnchor',
      'roleAssignment',
      (org) => {
        const row = at(org.rows.roleAssignment);
        row.validDuring = { from: AFTER, to: null };
        return row.id;
      },
    ],
    [
      'syntheticContact',
      'person',
      (org, secret) => {
        const row = at(org.rows.person);
        row.email = `${secret}@real.org`;
        return row.id;
      },
    ],
    [
      'syntheticContact',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        row.phone = secret;
        return row.id;
      },
    ],
    [
      'sensitivePrefix',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        row.custom = { note: secret };
        return row.id;
      },
    ],
    [
      'loginAccess',
      'policyBinding',
      (org) => {
        org.rows.policyBinding.length = 0;
        return org.orgId;
      },
    ],
    [
      'handles',
      'orgPerson',
      (org) => {
        org.handles.unlinked = org.handles.admin;
        return org.handles.admin;
      },
    ],
    [
      'handles',
      'event',
      (org) => {
        org.handles.retreat = org.handles.nextRehearsal;
        return org.handles.nextRehearsal;
      },
    ],
    [
      'noOverlap',
      'rosterEntry',
      (org) => {
        const row = at(org.rows.rosterEntry);
        org.rows.rosterEntry.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'noOverlap',
      'groupMembership',
      (org) => {
        const row = at(org.rows.groupMembership);
        org.rows.groupMembership.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'noOverlap',
      'positionHolder',
      (org) => {
        const row = at(org.rows.positionHolder);
        org.rows.positionHolder.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'oneRsvpOneMark',
      'rsvp',
      (org, secret) => {
        const row = at(org.rows.rsvp);
        org.rows.rsvp.push({ ...row, id: OTHER, note: secret });
        return OTHER;
      },
    ],
    [
      'oneRsvpOneMark',
      'attendance',
      (org) => {
        const row = at(org.rows.attendance);
        org.rows.attendance.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    ...(['cancelledEvent', 'nextRehearsal', 'standalone'] as const).map(
      (
        which,
      ): [string, string, (org: SyntheticOrg, secret: string) => string] => [
        'attendanceEligible',
        'attendance',
        (org, secret) => {
          const row = at(org.rows.attendance);
          row.eventId =
            which === 'standalone'
              ? at(org.rows.event.filter((e) => e.productionId === null)).id
              : org.handles[which];
          row.attendanceNote = secret;
          return row.id;
        },
      ],
    ),
    [
      'leaveCovered',
      'attendance',
      (org, secret) => {
        const row = at(org.rows.attendance);
        const day = byId(org.rows.event, row.eventId)
          .startsAt.toZonedDateTimeISO(org.shape.timeZone)
          .toPlainDate();
        Object.assign(at(org.rows.leave), {
          orgPersonId: row.orgPersonId,
          status: 'approved',
          startsOn: day,
          endsOn: day,
          leaveReason: secret,
        });
        return row.id;
      },
    ],
    [
      'sectionOverride',
      'productionSectionOverride',
      (org) => {
        const row = at(org.rows.productionSectionOverride);
        const section = byId(org.rows.section, row.sectionId);
        org.rows.section.push({ ...section, id: OTHER, ensembleId: OTHER });
        row.sectionId = OTHER;
        return row.id;
      },
    ],
    [
      'rsvpBeforeStart',
      'rsvp',
      (org) => {
        const row = at(org.rows.rsvp);
        row.recordedAt = byId(org.rows.event, row.eventId).startsAt.add({
          minutes: 1,
        });
        return row.id;
      },
    ],
    [
      'rsvpValueEnabled',
      'rsvp',
      (org, secret) => {
        const row = at(org.rows.rsvp);
        Object.assign(row, { value: 'virtual', note: secret });
        return row.id;
      },
    ],
    [
      'sensitivePrefix',
      'leave',
      (org, secret) => {
        const row = at(org.rows.leave);
        row.leaveReason = secret;
        return row.id;
      },
    ],
    ...(
      [
        ['production', 'cancelledAt'],
        ['rsvp', 'recordedAt'],
        ['rsvp', 'answerChangedAt'],
        ['audition', 'inquiredAt'],
        ['leave', 'approvedAt'],
        ['leave', 'endedAt'],
      ] as const
    ).map(
      ([table, column]): [string, string, (org: SyntheticOrg) => string] => [
        'notAfterAnchor',
        table,
        (org) => {
          const row = at<{ id: string }>(org.rows[table]);
          Object.assign(row, { [column]: AFTER });
          return row.id;
        },
      ],
    ),
    [
      'handles',
      'orgPerson',
      (org) => {
        org.handles.sectionLeader = org.handles.applicant;
        return org.handles.applicant;
      },
    ],
    [
      'handles',
      'orgPerson',
      (org) => {
        org.handles.applicant = org.handles.member;
        return org.handles.member;
      },
    ],
    [
      'handles',
      'event',
      (org) => {
        org.rows.rsvp = org.rows.rsvp.filter(
          (r) => r.eventId !== org.handles.nextRehearsal,
        );
        return org.handles.nextRehearsal;
      },
    ],
    [
      'handles',
      'event',
      (org) => {
        org.rows.attendance = org.rows.attendance.filter(
          (a) => a.eventId !== org.handles.pastRehearsal,
        );
        return org.handles.pastRehearsal;
      },
    ],
    [
      'handles',
      'orgPerson',
      (org) => {
        org.rows.rosterEntry = org.rows.rosterEntry.filter(
          (e) => e.orgPersonId !== org.handles.member,
        );
        return org.handles.member;
      },
    ],
  ];

test.each(cases)(
  'the %s rule reports a broken %s row by id, never by value',
  (rule, table, breakIt) => {
    const { problems, id } = broken(breakIt);
    expect(problems).toContain(`${rule}: ${table} ${id}`);
  },
);

test('a prefixed sensitive value and an empty custom object pass', () => {
  const org = generateOrg({ seed: 'broken' });
  at(org.rows.orgPerson).custom = { note: 'SYNTHETIC-SENSITIVE: ok' };
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test('a leave mark on a future event, and partial while enabled, pass', () => {
  const org = generateOrg({ seed: 'broken' });
  const row = at(org.rows.attendance);
  Object.assign(row, { source: 'leave', eventId: org.handles.nextRehearsal });
  Object.assign(at(org.rows.rsvp), { value: 'partial' });
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test('a missing handle is reported', () => {
  const org = generateOrg({ seed: 'broken' });
  org.handles.alum = OTHER;
  expect(validateSyntheticOrg(org)).toContain(`handles: orgPerson ${OTHER}`);
});

test('the entire gig must fit in its season, including its end at the exclusive boundary', () => {
  const org = generateOrg({ seed: 'gig-season' });
  const next = byId(org.rows.season, org.handles.nextSeason);
  const gig = at(
    org.rows.event.filter(
      (e) =>
        e.productionId !== null &&
        e.title === 'Gig' &&
        byId(org.rows.production, e.productionId).seasonId === next.id,
    ),
  );
  const { to } = seasonRange(next, org.shape.timeZone);
  gig.startsAt = to.subtract({ hours: 2 });
  gig.endsAt = to;
  expect(validateSyntheticOrg(org)).toEqual([]);
  gig.endsAt = to.add({ nanoseconds: 1 });
  expect(validateSyntheticOrg(org)).toContain(`eventSeason: event ${gig.id}`);
});
