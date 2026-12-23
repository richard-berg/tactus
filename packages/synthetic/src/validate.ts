// The validation rules, over a plan or a seeded org. A problem names the rule, the table, and the
// row's `id`, never a value: a problem string can reach a log.
import { Temporal } from '@tactus/clock';
import { dataClassOf, schema, type InstantRange } from '@tactus/db';
import { getTableColumns, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { isAfter } from './calendar.ts';
import { SYNTHETIC_SENSITIVE_PREFIX } from './constants.ts';
import { checkHandles } from './handles.ts';
import type { SeededOrg, SyntheticOrg } from './types.ts';

export interface ValidationRule {
  readonly name: string;
  check(org: SyntheticOrg | SeededOrg): string[];
}

type Row = Readonly<Record<string, unknown>> & { id: string };

/** Every row with its table key, including tables a later stage adds. */
function allRows(org: SyntheticOrg | SeededOrg): [string, Row][] {
  return Object.entries(org.rows).flatMap(([table, rows]) =>
    (rows as Row[]).map((row): [string, Row] => [table, row]),
  );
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
};

/** Columns that record when something happened, so can't be after "now". */
const RECORDED = [
  'wentLiveAt',
  'scheduleChangedAt',
  'retiredAt',
  'recordedAt',
  'requestedAt',
  'approvedAt',
  'endedAt',
  'grantedAt',
];

/** The columns that name one time-ranged fact's key. */
const FACT_KEYS: Readonly<Record<string, readonly string[]>> = {
  sectionAssignment: ['orgPersonId', 'ensembleId'],
  roleAssignment: ['orgPersonId', 'role', 'scopeGroupId', 'productionId'],
};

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

export const VALIDATION_RULES: readonly ValidationRule[] = [
  {
    name: 'orgId',
    check(org) {
      const problems = allRows(org)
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
    check(org) {
      const seen = new Set<string>();
      const problems: string[] = [];
      for (const [table, row] of allRows(org)) {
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
    check(org) {
      const ids = new Map<string, Set<string>>();
      for (const [table, row] of allRows(org)) {
        ids.set(table, (ids.get(table) ?? new Set()).add(row.id));
      }
      return allRows(org)
        .filter(([, row]) =>
          Object.entries(REFERENCES).some(([column, target]) => {
            const value = row[column];
            return typeof value === 'string' && !ids.get(target)?.has(value);
          }),
        )
        .map(([table, row]) => problem('references', table, row.id));
    },
  },
  {
    // Invariant 3.
    name: 'noOverlap',
    check(org) {
      const facts = new Map<string, InstantRange[]>();
      const problems: string[] = [];
      for (const [table, row] of allRows(org)) {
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
    name: 'notAfterAnchor',
    check(org) {
      return allRows(org)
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
    check(org) {
      return allRows(org)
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
    check(org) {
      const tables = new Map<string, unknown>(Object.entries(schema));
      return allRows(org)
        .filter(([key, row]) => {
          const table = tables.get(key);
          // Fails closed: a table the schema doesn't export has no classes to check.
          if (!is(table, PgTable)) return true;
          return Object.entries(getTableColumns(table)).some(
            ([property, column]) =>
              dataClassOf(column) === 'sensitive' && !prefixed(row[property]),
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
  { name: 'handles', check: checkHandles },
];

/** Every registered rule's problems; `[]` when the org is valid. */
export function validateSyntheticOrg(org: SyntheticOrg | SeededOrg): string[] {
  return VALIDATION_RULES.flatMap((rule) => rule.check(org));
}
