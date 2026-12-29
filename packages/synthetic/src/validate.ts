// The validation rules, over a plan or a seeded org. A problem names the rule, the table, and the
// row's `id`, never a value: a problem string can reach a log.
import { z } from 'zod';
import { Temporal } from '@tactus/clock';
import { dataClassOf, schema, type InstantRange } from '@tactus/db';
import { seasonRange } from '@tactus/domain';
import { getTableColumns, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { isAfter } from './calendar.ts';
import { SYNTHETIC_SENSITIVE_PREFIX } from './constants.ts';
import { checkHandles } from './handles.ts';
import { rosterRules } from './rosters.ts';
import type { SeededOrg, SyntheticOrg } from './types.ts';

export interface ValidationRule {
  readonly name: string;
  check(org: SyntheticOrg | SeededOrg): string[];
}

type Row = Readonly<Record<string, unknown>> & { id: string };
type Org = SyntheticOrg | SeededOrg;
type RowList = readonly [string, Row][];

/** Refill the same list for each check. Earlier reads may have changed the plan.
 * Reuse the tuples as well as the array, without holding references across calls.
 */
function allRows(org: Org, entries: [string, Row][] = []): RowList {
  let index = 0;
  for (const [table, rows] of Object.entries(org.rows)) {
    (rows as Row[]).forEach((row) => {
      const entry = entries[index];
      if (entry) {
        entry[0] = table;
        entry[1] = row;
      } else {
        entries.push([table, row]);
      }
      index++;
    });
  }
  entries.length = index;
  return entries;
}

const problem = (rule: string, table: string, id: string) =>
  `${rule}: ${table} ${id}`;

/** Which table each reference column points into. */
const REFERENCES: Readonly<Record<string, string>> = {
  personId: 'person',
  orgPersonId: 'orgPerson',
  ensembleId: 'ensemble',
  sectionId: 'section',
  parentSectionId: 'section',
  seasonId: 'season',
  eventTypeId: 'eventType',
  productionId: 'production',
  eventId: 'event',
  scopeGroupId: 'personGroup',
  helpPositionId: 'position',
  leaveAttendanceValueId: 'attendanceValueDef',
  approverOrgPersonId: 'orgPerson',
  rosterStateDefId: 'rosterStateDef',
  attendanceValueDefId: 'attendanceValueDef',
  leaveId: 'leave',
  groupId: 'personGroup',
  positionId: 'position',
  auditionStageDefId: 'auditionStageDef',
};

/** Columns that record when something happened, so can't be after "now". */
const RECORDED = [
  'wentLiveAt',
  'createdAt',
  'capturedAt',
  'scheduleChangedAt',
  'cancelledAt',
  'retiredAt',
  'recordedAt',
  'answerChangedAt',
  'requestedAt',
  'approvedAt',
  'endedAt',
  'grantedAt',
  'inquiredAt',
];

/** The columns that name one time-ranged fact's key. */
const FACT_KEYS: Readonly<Record<string, readonly string[]>> = {
  sectionAssignment: ['orgPersonId', 'ensembleId'],
  roleAssignment: ['orgPersonId', 'role', 'scopeGroupId', 'productionId'],
  rosterEntry: ['orgPersonId', 'productionId'],
  groupMembership: ['groupId', 'orgPersonId'],
  positionHolder: ['positionId', 'orgPersonId'],
};

/** What a plan's org has once seeded (the `settings` step); a seeded org has the row. */
const PLANNED_SETTINGS = {
  rsvpPartialEnabled: true,
  rsvpVirtualEnabled: false,
};

/** The org's zone; an org with no row (which `orgId` reports) has no leaves to place. */
const timeZoneOf = (org: SyntheticOrg | SeededOrg) =>
  org.rows.org[0]?.timeZone ?? 'UTC';

function overlapping(a: InstantRange, b: InstantRange): boolean {
  return (
    (a.to === null || isAfter(a.to, b.from)) &&
    (b.to === null || isAfter(b.to, a.from))
  );
}

/** Whether every string in a `sensitive` value starts with the prefix; anything else fails. */
function prefixed(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') {
    return value.startsWith(SYNTHETIC_SENSITIVE_PREFIX);
  }
  if (typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    return false;
  }
  return Object.values(value).every(prefixed);
}

const sensitiveByTable = new Map<string, readonly string[] | undefined>(
  Object.entries(schema).map(([key, table]) => [
    key,
    is(table, PgTable)
      ? Object.entries(getTableColumns<PgTable>(table))
          .filter(([, column]) => dataClassOf(column) === 'sensitive')
          .map(([property]) => property)
      : undefined,
  ]),
);
/** The table's `sensitive` columns, or `undefined` if the schema exports no such table. */
const sensitiveProperties = (key: string) => sensitiveByTable.get(key);

type BuiltInCheck = (org: Org, rows: () => RowList) => string[];

// Keep the receiver explicit when reading a check to compare its identity.
interface RegisteredRule extends ValidationRule {
  check: (this: ValidationRule, org: Org) => string[];
}

// Only the built-in implementations receive a row provider. The public checks
// always read the supplied plan, and this map retains no plans or row lists.
const builtIns = new WeakMap<
  ValidationRule,
  { standalone: RegisteredRule['check']; check: BuiltInCheck }
>();

function registerRules(
  rules: readonly { name: string; check: BuiltInCheck }[],
): ValidationRule[] {
  return rules.map(({ name, check }) => {
    const standalone = (org: Org) => check(org, () => allRows(org));
    const rule = { name, check: standalone };
    builtIns.set(rule, { standalone, check });
    return rule;
  });
}

export const VALIDATION_RULES: readonly ValidationRule[] = registerRules([
  {
    name: 'orgId',
    check(org, rows) {
      const problems = rows()
        .filter(([table, row]) =>
          table === 'org'
            ? row.id !== org.orgId
            : 'orgId' in row && row['orgId'] !== org.orgId,
        )
        .map(([table, row]) => problem('orgId', table, row.id));
      if (org.rows.org.length !== 1) {
        problems.push(problem('orgId', 'org', org.orgId));
      }
      return problems;
    },
  },
  {
    name: 'uniqueIds',
    check(_org, rows) {
      const seen = new Set<string>();
      const problems: string[] = [];
      for (const [table, row] of rows()) {
        // `org_settings.id` is the org's ID.
        const key = table === 'orgSettings' ? `${table} ${row.id}` : row.id;
        if (seen.has(key)) {
          problems.push(problem('uniqueIds', table, row.id));
        }
        seen.add(key);
      }
      return problems;
    },
  },
  {
    name: 'references',
    check(org, rows) {
      const ids = new Map<string, Set<string>>();
      for (const [table, row] of rows()) {
        ids.set(table, (ids.get(table) ?? new Set<string>()).add(row.id));
      }

      const problems: string[] = [];
      // A standalone check must observe row replacements during ID collection.
      const entries = rows();
      const external = new Set<string>();
      const people: string[] = [];
      for (const [table, row] of entries) {
        if (table !== 'orgPerson' || row['personId'] === null) continue;
        if (typeof row['personId'] !== 'string')
          problems.push(problem('references', 'orgPerson', row.id));
        else people.push(row['personId']);
      }
      const linked = new Set(people);

      if ('externalPersonPlanIds' in org) {
        const parsed = z.array(z.uuid()).safeParse(org.externalPersonPlanIds);
        if (!parsed.success) {
          problems.push(problem('references', 'org', org.orgId));
        } else {
          const local = new Set(entries.map(([, row]) => row.id));
          for (const id of parsed.data) {
            if (external.has(id) || local.has(id) || !linked.has(id)) {
              problems.push(problem('references', 'org', org.orgId));
            }
            external.add(id);
          }
        }
      }

      for (const [table, row] of entries) {
        const invalid = Object.keys(row).some((column) => {
          const target = REFERENCES[column];
          const value = row[column];
          if (target === undefined || typeof value !== 'string') return false;
          if (
            table === 'orgPerson' &&
            column === 'personId' &&
            external.has(value)
          ) {
            return false;
          }
          return !ids.get(target)?.has(value);
        });
        if (invalid) problems.push(problem('references', table, row.id));
      }
      // A broken link can orphan a person as a consequence. Prefer the
      // precise row diagnostic in that case.
      if (
        problems.length === 0 &&
        (linked.size !== people.length ||
          entries.some(
            ([table, row]) => table === 'person' && !linked.has(row.id),
          ))
      )
        problems.push(problem('references', 'org', org.orgId));
      return problems;
    },
  },
  {
    // Invariant 3.
    name: 'noOverlap',
    check(_org, rows) {
      const facts = new Map<string, InstantRange[]>();
      const problems: string[] = [];
      for (const [table, row] of rows()) {
        const columns = FACT_KEYS[table];
        if (!columns) continue;
        const key = JSON.stringify([table, ...columns.map((c) => row[c])]);
        const range = row['validDuring'] as InstantRange;
        const others = facts.get(key) ?? [];
        if (others.some((other) => overlapping(other, range))) {
          problems.push(problem('noOverlap', table, row.id));
        }
        facts.set(key, [...others, range]);
      }
      return problems;
    },
  },
  {
    // Invariant 7: the state fits the production's event dates.
    name: 'productionState',
    check(org) {
      return org.rows.production
        .filter((production) => {
          const events = org.rows.event.filter(
            (e) => e.productionId === production.id && e.status !== 'cancelled',
          );
          const over = events.filter((e) => !isAfter(e.endsAt, org.anchor));
          switch (production.state) {
            case 'completed':
              return over.length < events.length;
            case 'confirmed':
              return events.length > 0 && over.length === events.length;
            case 'proposed':
            case 'polling':
              return over.length > 0;
            default:
              return false;
          }
        })
        .map((p) => problem('productionState', 'production', p.id));
    },
  },
  {
    // Invariant 13: seasons don't overlap; generated ones also leave no gap.
    name: 'seasons',
    check(org) {
      const seasons = [...org.rows.season].sort((a, b) =>
        Temporal.PlainDate.compare(a.startsOn, b.startsOn),
      );
      return seasons
        .filter((season, i) => {
          const previous = seasons[i - 1];
          return (
            Temporal.PlainDate.compare(season.endsOn, season.startsOn) < 0 ||
            (previous !== undefined &&
              !previous.endsOn.add({ days: 1 }).equals(season.startsOn))
          );
        })
        .map((s) => problem('seasons', 'season', s.id));
    },
  },
  {
    name: 'eventSeason',
    check(org) {
      // These are generator-owned event types. Chapel services are concerts.
      const performances = new Set(
        org.rows.eventType
          .filter((type) => type.name === 'Concert' || type.name === 'Gig')
          .map((type) => type.id),
      );
      const seasons = new Map(
        org.rows.season.map((s) => [s.id, seasonRange(s, timeZoneOf(org))]),
      );
      const productions = new Map(
        org.rows.production.map((p) => [p.id, p.seasonId]),
      );
      const problems: string[] = [];
      for (const event of org.rows.event) {
        if (event.productionId === null || !performances.has(event.eventTypeId))
          continue;
        const seasonId = productions.get(event.productionId);
        if (!seasonId) continue;
        const range = seasons.get(seasonId);
        if (
          range &&
          (isAfter(range.from, event.startsAt) ||
            !isAfter(range.to, event.startsAt) ||
            isAfter(event.endsAt, range.to))
        ) {
          problems.push(problem('eventSeason', 'event', event.id));
        }
      }
      return problems;
    },
  },
  {
    name: 'productionCollision',
    check(org) {
      const starts = new Map<bigint, string>();
      const problems: string[] = [];
      for (const event of org.rows.event) {
        if (event.productionId === null) continue;
        const at = event.startsAt.epochNanoseconds;
        const first = starts.get(at);
        if (first === undefined) starts.set(at, event.productionId);
        else if (first !== event.productionId) {
          problems.push(problem('productionCollision', 'event', event.id));
        }
      }
      return problems;
    },
  },
  {
    name: 'notAfterAnchor',
    check(org, rows) {
      return rows()
        .filter(([, row]) => {
          const range = row['validDuring'] as InstantRange | undefined;
          const instants = [range?.from, ...RECORDED.map((c) => row[c])];
          return instants.some(
            (i) => i instanceof Temporal.Instant && isAfter(i, org.anchor),
          );
        })
        .map(([table, row]) => problem('notAfterAnchor', table, row.id));
    },
  },
  {
    name: 'syntheticContact',
    check(_org, rows) {
      return rows()
        .filter(([, row]) => {
          const { email, phone } = row;
          return (
            (typeof email === 'string' &&
              !/@([a-z0-9-]+\.)*example\.test$/.test(email)) ||
            (typeof phone === 'string' && !/^555-01\d\d$/.test(phone))
          );
        })
        .map(([table, row]) => problem('syntheticContact', table, row.id));
    },
  },
  {
    name: 'sensitivePrefix',
    check(_org, rows) {
      return rows()
        .filter(([key, row]) => {
          const properties = sensitiveProperties(key);
          // Fails closed: a table the schema doesn't export has no classes to check.
          return (
            properties === undefined ||
            properties.some((property) => !prefixed(row[property]))
          );
        })
        .map(([table, row]) => problem('sensitivePrefix', table, row.id));
    },
  },
  {
    name: 'loginAccess',
    check(org) {
      return org.rows.policyBinding.some((b) => b.policy === 'login_access')
        ? []
        : [problem('loginAccess', 'policyBinding', org.orgId)];
    },
  },
  {
    // Invariant 4.
    name: 'oneRsvpOneMark',
    check(org) {
      return (['rsvp', 'attendance'] as const).flatMap((table) => {
        const seen = new Set<string>();
        return org.rows[table]
          .filter((row) => {
            const key = `${row.orgPersonId} ${row.eventId}`;
            const repeated = seen.has(key);
            seen.add(key);
            return repeated;
          })
          .map((row) => problem('oneRsvpOneMark', table, row.id));
      });
    },
  },
  {
    // Invariants 5 and 19. A leave's marks may be for events still to come.
    name: 'attendanceEligible',
    check(org) {
      const { tracked } = rosterRules(org.rows, timeZoneOf(org));
      const events = new Map(org.rows.event.map((e) => [e.id, e]));
      return org.rows.attendance
        .filter((mark) => {
          const event = events.get(mark.eventId);
          return (
            event !== undefined &&
            (!tracked(event) ||
              (mark.source !== 'leave' && isAfter(event.endsAt, org.anchor)))
          );
        })
        .map((mark) => problem('attendanceEligible', 'attendance', mark.id));
    },
  },
  {
    // Invariant 6.
    name: 'leaveCovered',
    check(org) {
      const { onLeave } = rosterRules(org.rows, timeZoneOf(org));
      const events = new Map(org.rows.event.map((e) => [e.id, e]));
      return org.rows.attendance
        .filter((mark) => {
          const event = events.get(mark.eventId);
          return (
            event !== undefined &&
            mark.source !== 'leave' &&
            onLeave(mark.orgPersonId, event)
          );
        })
        .map((mark) => problem('leaveCovered', 'attendance', mark.id));
    },
  },
  {
    // Invariant 11.
    name: 'sectionOverride',
    check(org) {
      const ensembles = new Map(
        org.rows.production.map((p) => [p.id, p.ensembleId]),
      );
      const sections = new Map(
        org.rows.section.map((s) => [s.id, s.ensembleId]),
      );
      return org.rows.productionSectionOverride
        .filter((row) => {
          const ensembleId = ensembles.get(row.productionId);
          return (
            row.ensembleId !== ensembleId ||
            sections.get(row.sectionId) !== ensembleId
          );
        })
        .map((row) =>
          problem('sectionOverride', 'productionSectionOverride', row.id),
        );
    },
  },
  {
    name: 'rsvpSelfLinked',
    check(org) {
      const linked = new Set(
        org.rows.orgPerson.filter((p) => p.personId !== null).map((p) => p.id),
      );
      return org.rows.rsvp
        .filter((r) => r.source === 'self' && !linked.has(r.orgPersonId))
        .map((r) => problem('rsvpSelfLinked', 'rsvp', r.id));
    },
  },
  {
    name: 'rsvpBeforeStart',
    check(org) {
      const events = new Map(org.rows.event.map((e) => [e.id, e]));
      return org.rows.rsvp
        .filter((row) => {
          const event = events.get(row.eventId);
          return event !== undefined && isAfter(row.recordedAt, event.startsAt);
        })
        .map((row) => problem('rsvpBeforeStart', 'rsvp', row.id));
    },
  },
  {
    name: 'rsvpValueEnabled',
    check(org) {
      const settings = org.rows.orgSettings[0] ?? PLANNED_SETTINGS;
      return org.rows.rsvp
        .filter(
          (row) =>
            (row.value === 'partial' && !settings.rsvpPartialEnabled) ||
            (row.value === 'virtual' && !settings.rsvpVirtualEnabled),
        )
        .map((row) => problem('rsvpValueEnabled', 'rsvp', row.id));
    },
  },
  { name: 'handles', check: checkHandles },
]);

/** Every registered rule's problems; `[]` when the org is valid. */
export function validateSyntheticOrg(org: SyntheticOrg | SeededOrg): string[] {
  const entries: [string, Row][] = [];
  const rows = () => allRows(org, entries);
  return VALIDATION_RULES.flatMap((rule: RegisteredRule) => {
    const check = rule.check;
    const builtIn = builtIns.get(rule);
    if (builtIn?.standalone === check) return builtIn.check(org, rows);
    return Reflect.apply(check, rule, [org]);
  });
}
