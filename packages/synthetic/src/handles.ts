// The `handles` validation rule: each handle's definition (README, "Handles").
import { Temporal } from '@tactus/clock';
import { isAfter } from './calendar.ts';
import { rosterRules } from './rosters.ts';
import type {
  SeededOrg,
  SyntheticHandles,
  SyntheticOrg,
  SyntheticTableKey,
} from './types.ts';

const HANDLE_TABLES: Readonly<
  Record<keyof SyntheticHandles, SyntheticTableKey>
> = {
  admin: 'orgPerson',
  member: 'orgPerson',
  alum: 'orgPerson',
  unlinked: 'orgPerson',
  currentSeason: 'season',
  nextSeason: 'season',
  pastProduction: 'production',
  currentProduction: 'production',
  nextProduction: 'production',
  nextSeasonProduction: 'production',
  pastRehearsal: 'event',
  nextRehearsal: 'event',
  retreat: 'event',
  cancelledEvent: 'event',
  sectionLeader: 'orgPerson',
  applicant: 'orgPerson',
};

/** Which handles don't meet their definitions, as `handles: <table> <id>`. */
export function checkHandles(org: SyntheticOrg | SeededOrg): string[] {
  const { rows, handles, anchor } = org;
  const timeZone = rows.org[0]?.timeZone;
  if (timeZone === undefined) return [`handles: org ${org.orgId}`];
  const today = anchor.toZonedDateTimeISO(timeZone).toPlainDate();
  const over = (e: { endsAt: Temporal.Instant }) => !isAfter(e.endsAt, anchor);

  const person = (id: string) => rows.orgPerson.find((p) => p.id === id);
  const sections = (id: string) =>
    rows.sectionAssignment.filter((a) => a.orgPersonId === id);
  const roles = (id: string) =>
    rows.roleAssignment.filter((r) => r.orgPersonId === id);
  const activeNow = (fact: {
    validDuring: { from: Temporal.Instant; to: Temporal.Instant | null };
  }) =>
    !isAfter(fact.validDuring.from, anchor) &&
    (fact.validDuring.to === null || isAfter(fact.validDuring.to, anchor));

  const started = rows.season
    .filter((s) => Temporal.PlainDate.compare(s.startsOn, today) <= 0)
    .sort((a, b) => Temporal.PlainDate.compare(a.startsOn, b.startsOn));
  const currentSeason = started.at(-1);
  const nextSeason = rows.season
    .filter((s) => Temporal.PlainDate.compare(s.startsOn, today) > 0)
    .sort((a, b) => Temporal.PlainDate.compare(a.startsOn, b.startsOn))[0];

  const production = (id: string) => rows.production.find((p) => p.id === id);
  const event = (id: string) => rows.event.find((e) => e.id === id);
  const type = (e: { eventTypeId: string }) =>
    rows.eventType.find((t) => t.id === e.eventTypeId);
  const tracked = rows.event.filter(
    (e) => e.status !== 'cancelled' && type(e)?.tracksAttendance === true,
  );
  const rehearsal = (id: string) => {
    const e = event(id);
    return e && type(e)?.name === 'Rehearsal' ? e : undefined;
  };
  /** The production's last non-cancelled event's start, as `productionAnchors()` defines it. */
  const anchorOf = (id: string) =>
    rows.event
      .filter((e) => e.productionId === id && e.status !== 'cancelled')
      .map((e) => e.startsAt)
      .sort((a, b) => Temporal.Instant.compare(a, b))
      .at(-1);

  const answered = (eventId: string) =>
    rows.rsvp.some((r) => r.eventId === eventId);
  const marked = (eventId: string) =>
    rows.attendance.some((a) => a.eventId === eventId);
  const categories = new Map(
    rows.rosterStateDef.map((d) => [d.id, d.category]),
  );
  /** Whether an entry puts the person on the current production's roster now. */
  const onRoster = (orgPersonId: string) =>
    rows.rosterEntry.some(
      (e) =>
        e.orgPersonId === orgPersonId &&
        e.productionId === handles.currentProduction &&
        activeNow(e) &&
        categories.get(e.rosterStateDefId) === 'on_roster',
    );
  const leader = rows.position.find((p) => p.name === 'Section Leader')?.id;
  const { tracked: canMark } = rosterRules(rows, timeZone);

  const ok: Record<keyof SyntheticHandles, (id: string) => boolean> = {
    admin: (id) =>
      person(id)?.personId != null &&
      sections(id).length === 0 &&
      roles(id).some(
        (r) =>
          r.role === 'org_admin' &&
          r.scopeGroupId === null &&
          r.validDuring.to === null &&
          activeNow(r),
      ),
    member: (id) =>
      person(id)?.personId != null &&
      sections(id).some(activeNow) &&
      roles(id).some(activeNow) &&
      roles(id).every((r) => r.role === 'member') &&
      onRoster(id),
    alum: (id) =>
      person(id) !== undefined &&
      sections(id).some(
        (a) => a.validDuring.to !== null && !isAfter(a.validDuring.to, anchor),
      ) &&
      !sections(id).some(activeNow) &&
      !roles(id).some(activeNow),
    unlinked: (id) =>
      person(id)?.personId === null && !roles(id).some(activeNow),
    currentSeason: (id) => currentSeason?.id === id,
    nextSeason: (id) => nextSeason?.id === id,
    pastProduction: (id) => production(id)?.state === 'completed',
    currentProduction: (id) => {
      const events = tracked.filter((e) => e.productionId === id);
      return (
        production(id)?.state === 'confirmed' &&
        events.some(over) &&
        events.some((e) => isAfter(e.startsAt, anchor))
      );
    },
    nextProduction: (id) => {
      const mine = anchorOf(handles.currentProduction);
      const theirs = anchorOf(id);
      const found = production(id);
      if (!mine || !theirs || !found || found.state === 'cancelled') {
        return false;
      }
      return (
        isAfter(theirs, mine) &&
        !rows.production.some((p) => {
          const other = p.state === 'cancelled' ? undefined : anchorOf(p.id);
          return (
            other !== undefined &&
            isAfter(other, mine) &&
            isAfter(theirs, other)
          );
        })
      );
    },
    nextSeasonProduction: (id) => {
      const found = production(id);
      return (
        found !== undefined &&
        found.seasonId === nextSeason?.id &&
        (found.state === 'polling' || found.state === 'proposed')
      );
    },
    pastRehearsal: (id) => {
      const e = rehearsal(id);
      return (
        e !== undefined &&
        e.productionId === handles.currentProduction &&
        canMark(e) &&
        over(e) &&
        marked(id)
      );
    },
    nextRehearsal: (id) => {
      const e = tracked.find((t) => t.id === id);
      return (
        e !== undefined &&
        isAfter(e.startsAt, anchor) &&
        answered(id) &&
        !tracked.some(
          (t) => isAfter(t.startsAt, anchor) && isAfter(e.startsAt, t.startsAt),
        )
      );
    },
    retreat: (id) => {
      const e = rehearsal(id);
      return (
        e !== undefined &&
        e.weightOverride === '2.00' &&
        e.title.includes('Retreat')
      );
    },
    cancelledEvent: (id) => {
      const e = rehearsal(id);
      return (
        e !== undefined &&
        e.status === 'cancelled' &&
        over(e) &&
        answered(id) &&
        !marked(id)
      );
    },
    sectionLeader: (id) =>
      person(id)?.personId != null &&
      roles(id).some(activeNow) &&
      rows.positionHolder.some(
        (h) => h.orgPersonId === id && h.positionId === leader && activeNow(h),
      ),
    // With no role or section ever, they can't match `login_access`.
    applicant: (id) =>
      person(id) !== undefined &&
      sections(id).length === 0 &&
      roles(id).length === 0 &&
      rows.audition.some(
        (a) =>
          a.orgPersonId === id &&
          (a.seasonId === currentSeason?.id || a.seasonId === nextSeason?.id),
      ),
  };

  return (Object.keys(ok) as (keyof SyntheticHandles)[])
    .filter((name) => !ok[name](handles[name]))
    .map((name) => `handles: ${HANDLE_TABLES[name]} ${handles[name]}`);
}
