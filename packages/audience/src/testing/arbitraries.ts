import * as fc from 'fast-check';
import {
  ATTENDANCE_CATEGORIES,
  AUDIENCE_LIMITS,
  AUDITION_CATEGORIES,
  COMPARISON_OPS,
  ORG_ROLES,
  ROSTER_CATEGORIES,
  RSVP_VALUES,
  type AudienceExpression,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
  type Operand,
  type ProdRef,
  type Range,
  type SeasonRef,
  type TimeRef,
} from '@tactus/domain';
import type { AudienceCatalog } from '../types.ts';
import { validateAudience } from '../validate.ts';

export const HOSTILE_STRINGS: readonly string[] = [
  "'",
  "''",
  '"',
  '\\',
  "'; drop table org_person; --",
  "' or '1'='1",
  '$1',
  '$$',
  '$tag$',
  '::text',
  '/*',
  '*/',
  '--',
  '%',
  '_',
  '\u0001\t\n\r\u001f',
  '\u2028',
  '\ud800',
  '\u202e',
  'x'.repeat(500),
  "E'\\\\'",
  'null',
  'true',
  '{"a":1}',
];

// AudienceCatalog has no people table. Seeded tests can supply its synthetic IDs.
type Catalog = AudienceCatalog & { people?: readonly { id: string }[] };
type Case = {
  expression: AudienceExpression;
  subject?: { productionId: string };
};
type Gen = ReturnType<typeof fc.gen> extends fc.Arbitrary<infer G> ? G : never;
type Field = AudienceCatalog['customFields'][number];
type Custom = Extract<Operand, { kind: 'customField' }>;
type Target = Extract<Operand, { kind: 'rsvp' }>['target'];
type Rows = readonly { id: string }[];

const ops: Record<CustomFieldType, readonly CustomFieldTest['op'][]> = {
  text: ['isSet', 'isNotSet', 'eq', 'neq', 'contains'],
  number: ['isSet', 'isNotSet', 'eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  date: ['isSet', 'isNotSet', 'eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  select: ['isSet', 'isNotSet', 'eq', 'neq', 'in'],
  multi_select: ['isSet', 'isNotSet', 'hasAny', 'hasAll'],
  boolean: ['isSet', 'isNotSet', 'eq'],
  person_ref: ['isSet', 'isNotSet', 'eq', 'neq'],
};

const options = (field: Field) =>
  (field.options ?? [])
    .filter(
      (o) =>
        !o.retired &&
        o.value.length > 0 &&
        o.value.length <= 500 &&
        !o.value.includes('\0'),
    )
    .map((o) => o.value);

const selectable = (field: Field) =>
  field.entity === 'org_person' &&
  !field.retired &&
  field.dataClass !== 'sensitive';

const binary = () =>
  fc.string({ unit: 'binary', minLength: 1, maxLength: 250 });
const syntheticId = () => fc.uuid({ version: 7 });

function literals(c: Catalog, g: Gen, subject: boolean) {
  const int = (min: number, max: number, old?: number): number => {
    if (
      old === undefined ||
      !Number.isInteger(old) ||
      old < min ||
      old > max ||
      min === max
    )
      return g(fc.integer, { min, max });
    const n = g(fc.integer, { min, max: max - 1 });
    return n >= old ? n + 1 : n;
  };

  function pick<T>(values: readonly T[], old?: T): T {
    const other = old === undefined ? values : values.filter((v) => v !== old);
    const pool = other.length ? other : values;
    const value = pool[int(0, pool.length - 1)];
    if (value === undefined) throw new Error('Empty synthetic choice');
    return value;
  }

  const bool = () => g(fc.boolean);
  const id = (rows: Rows, old?: string) =>
    pick(
      rows.map((r) => r.id),
      old,
    );

  function list<T>(values: readonly T[], max: number, old?: readonly T[]): T[] {
    const pool = [...new Set(values)];
    const length = int(1, Math.min(max, pool.length), old?.length);
    const result: T[] = [];
    for (let i = 0; i < length; i++) {
      const value = pick(pool, old?.[i]);
      result.push(value);
      pool.splice(pool.indexOf(value), 1);
    }
    return result;
  }

  function people(old?: readonly string[]): string[] {
    if (c.people?.length)
      return list(
        c.people.map((p) => p.id),
        12,
        old,
      );
    const length = int(1, 12, old?.length);
    return g(() =>
      fc.uniqueArray(syntheticId(), {
        minLength: length,
        maxLength: length,
      }),
    );
  }

  function date(old?: string): string {
    const boundaries = c.seasons
      .flatMap((s) => [s.startsOn.toString(), s.endsOn.toString()])
      .filter((s) => /^(19|2[0-9])\d{2}-\d{2}-\d{2}$/.test(s) && s !== old);
    if (boundaries.length && bool()) return pick(boundaries);
    const pad = (n: number) => String(n).padStart(2, '0');
    const value = `${String(int(2023, 2030))}-${pad(int(1, 12))}-${pad(int(1, 28))}`;
    return value === old ? '2021-01-01' : value;
  }

  function text(old?: string): string {
    const value = bool()
      ? pick(HOSTILE_STRINGS, old)
      : g(binary).replaceAll('\0', '\u0001');
    return value === old ? pick(HOSTILE_STRINGS, old) : value;
  }

  function prod(old?: ProdRef): ProdRef {
    if (old?.kind === 'id' && c.productions.length > 1)
      return { kind: 'id', id: id(c.productions, old.id) };

    const kinds: ProdRef['kind'][] = ['current', 'next', 'previous'];
    if (c.productions.length) kinds.push('id', 'id', 'id');
    if (subject) kinds.push('subject', 'subjectPrevious');

    // Overshooting the tiny catalog exercises resolved null parameters.
    const kind = old && bool() ? 'previous' : pick(kinds, old?.kind);
    if (kind === 'id') return { kind, id: id(c.productions) };
    if (kind === 'subject' || kind === 'subjectPrevious') return { kind };
    const ensemble =
      c.ensembles.length && bool()
        ? {
            ensemble: id(
              c.ensembles,
              old && 'ensemble' in old ? old.ensemble : undefined,
            ),
          }
        : {};
    if (kind === 'previous') {
      const previous = old?.kind === 'previous' ? old.n : undefined;
      const n = bool() && previous !== 50 ? 50 : int(1, 5, previous);
      return { kind, n, ...ensemble };
    }
    return { kind, ...ensemble };
  }

  function season(old?: SeasonRef): SeasonRef {
    if (old?.kind === 'id' && c.seasons.length > 1)
      return { kind: 'id', id: id(c.seasons, old.id) };
    const kinds: SeasonRef['kind'][] = ['current', 'next', 'previous'];
    if (c.seasons.length) kinds.push('id', 'id');
    if (subject) kinds.push('subject');
    const kind = old && bool() ? 'previous' : pick(kinds, old?.kind);
    if (kind === 'id') return { kind, id: id(c.seasons) };
    if (kind === 'previous') {
      const previous = old?.kind === 'previous' ? old.n : undefined;
      return { kind, n: bool() && previous !== 50 ? 50 : int(1, 5, previous) };
    }
    return { kind };
  }

  function range(depth: number, old?: Range): Range {
    const kinds: Range['kind'][] = ['dates', 'last'];
    if (depth >= 2) kinds.push('season', 'productionDates');
    const kind = old?.kind ?? pick(kinds);
    switch (kind) {
      case 'dates': {
        const prior = old?.kind === 'dates' ? old : undefined;
        const a = date(prior?.from);
        if (prior ? prior.through === null : int(0, 3) === 0)
          return { kind, from: a, through: null };
        const b = date(prior?.through ?? undefined);
        return a <= b
          ? { kind, from: a, through: b }
          : { kind, from: b, through: a };
      }
      case 'last':
        return {
          kind,
          n: int(1, 100, old?.kind === 'last' ? old.n : undefined),
          unit: pick(['day', 'week', 'month', 'year'] as const),
        };
      case 'season':
        return {
          kind,
          season: season(old?.kind === 'season' ? old.season : undefined),
        };
      case 'productionDates':
        return {
          kind,
          production: prod(
            old?.kind === 'productionDates' ? old.production : undefined,
          ),
        };
    }
  }

  function custom(old?: Custom): Custom {
    const prior = c.customFields.find((f) => f.id === old?.field);
    const previous = old?.test;
    const fields = c.customFields.filter(
      (f) =>
        selectable(f) &&
        (!prior || f.type === prior.type) &&
        (!previous ||
          previous.op === 'isSet' ||
          previous.op === 'isNotSet' ||
          (f.type !== 'select' && f.type !== 'multi_select') ||
          options(f).length > 0),
    );
    const field = pick(fields, prior);
    const choices = options(field);
    const available =
      (field.type === 'select' || field.type === 'multi_select') &&
      !choices.length
        ? (['isSet', 'isNotSet'] as const)
        : ops[field.type];
    const op = previous?.op ?? pick(available);
    const before = previous && 'value' in previous ? previous.value : undefined;
    const str = typeof before === 'string' ? before : undefined;
    const number = () =>
      int(-1000, 1000, typeof before === 'number' ? before : undefined);
    const make = (test: CustomFieldTest): Custom => ({
      kind: 'customField',
      field: field.id,
      test,
    });

    switch (op) {
      case 'isSet':
      case 'isNotSet':
        return make({ op });
      case 'contains':
        return make({ op, value: text(str) });
      case 'in':
      case 'hasAny':
      case 'hasAll':
        return make({
          op,
          values: list(
            choices,
            100,
            previous && 'values' in previous ? previous.values : undefined,
          ),
        });
      case 'lt':
      case 'lte':
      case 'gt':
      case 'gte':
        return make({
          op,
          value: field.type === 'date' ? date(str) : number(),
        });
      case 'eq':
      case 'neq': {
        switch (field.type) {
          case 'text':
            return make({ op, value: text(str) });
          case 'number':
            return make({ op, value: number() });
          case 'date':
            return make({ op, value: date(str) });
          case 'boolean':
            return make({
              op,
              value: typeof before === 'boolean' ? !before : bool(),
            });
          case 'select':
            return make({ op, value: pick(choices, str) });
          case 'person_ref':
            return make({
              op,
              value: c.people?.length ? id(c.people, str) : g(syntheticId),
            });
          case 'multi_select':
            throw new Error('Invalid multi-select operator');
        }
      }
    }
  }

  function target(old?: Target): Target {
    if (old && 'event' in old) return { event: id(c.events, old.event) };
    if (old) return { ...old, production: prod(old.production) };
    return c.events.length && bool()
      ? { event: id(c.events) }
      : { production: prod(), match: bool() ? 'all' : 'any', upcoming: bool() };
  }

  return {
    int,
    pick,
    bool,
    id,
    list,
    people,
    date,
    prod,
    season,
    range,
    custom,
    target,
  };
}

function expressions(
  c: Catalog,
  maxDepth: number,
  subject: boolean,
): fc.Arbitrary<AudienceExpression> {
  const depth = Number.isFinite(maxDepth)
    ? Math.max(1, Math.min(AUDIENCE_LIMITS.maxDepth, Math.trunc(maxDepth)))
    : 5;

  // Probe group eligibility once, including transitive references at a fact.
  const groups = c.groups.filter(
    (group) =>
      validateAudience(
        { version: 1, root: { kind: 'inGroup', group: group.id } },
        c,
        { subjectAllowed: subject },
      ).length === 0,
  );
  const manual = groups.filter((group) => group.kind === 'manual');
  const factGroups = groups.filter(
    (group) =>
      validateAudience(
        {
          version: 1,
          root: {
            kind: 'performed',
            within: { kind: 'last', n: 1, unit: 'year' },
            op: 'gte',
            n: 1,
            where: { kind: 'inGroup', group: group.id },
          },
        },
        c,
        { subjectAllowed: subject },
      ).length === 0,
  );

  return fc.gen().map((g): AudienceExpression => {
    const r = literals(c, g, subject);

    function time(d: number, history: boolean): { at?: TimeRef } {
      if (d < 2) return {};
      const kinds = ['default', 'now', 'asOf'] as const;
      const choices: (TimeRef['kind'] | 'default')[] = [...kinds];
      if (history) choices.push('atFact', 'atFact', 'atFact');
      if (d >= 3) choices.push('during', 'during');
      switch (r.pick(choices)) {
        case 'default':
          return {};
        case 'now':
          return { at: { kind: 'now' } };
        case 'atFact':
          return { at: { kind: 'atFact' } };
        case 'asOf':
          return { at: { kind: 'asOf', date: r.date() } };
        case 'during':
          return { at: { kind: 'during', range: r.range(d - 2) } };
      }
    }

    function tree(d: number, history: boolean, budget: number): Expr {
      d = Math.min(d, budget);
      if (d >= 2 && budget >= 4 && r.int(1, 10) <= (history ? 3 : 5)) {
        if (r.int(1, 5) === 1)
          return { kind: 'not', of: tree(d - 1, history, budget - 1) };
        const width = r.int(2, Math.min(3, budget - 1));
        const share = Math.floor((budget - 1) / width);
        return {
          kind: r.bool() ? 'and' : 'or',
          of: Array.from({ length: width }, () => tree(d - 1, history, share)),
        };
      }

      const kinds: Operand['kind'][] = ['people', 'hasRole', 'auditionStage'];
      if (c.sections.length) kinds.push('inSection', 'inSection');
      if (c.positions.length) kinds.push('holdsPosition');
      if (c.customFields.some(selectable))
        kinds.push('customField', 'customField');
      if (c.events.length) kinds.push('attended');
      if (c.events.length || d >= 2) kinds.push('rsvp', 'notResponded');
      if (d >= 2) kinds.push('roster', 'roster');
      if (d >= 2 && !history)
        kinds.push(
          'attendanceScore',
          'attendanceScore',
          'attendanceScore',
          'performed',
          'performed',
        );
      if ((history && d === 1 ? factGroups : groups).length)
        kinds.push('inGroup', 'inGroup');

      switch (r.pick(kinds)) {
        case 'people':
          return { kind: 'people', ids: r.people() };
        case 'inSection':
          return {
            kind: 'inSection',
            section: r.id(c.sections),
            ...time(d, history),
          };
        case 'holdsPosition':
          return {
            kind: 'holdsPosition',
            position: r.id(c.positions),
            ...time(d, history),
          };
        case 'hasRole':
          return {
            kind: 'hasRole',
            role: r.pick(ORG_ROLES),
            ...time(d, history),
          };
        case 'inGroup': {
          const when = time(d, history);
          const fact = when.at?.kind === 'atFact' || (!when.at && history);
          const pool = fact
            ? factGroups
            : when.at?.kind === 'during'
              ? manual
              : groups;
          if (!pool.length)
            return {
              kind: 'inGroup',
              group: r.id(groups),
              at: { kind: 'now' },
            };
          return { kind: 'inGroup', group: r.id(pool), ...when };
        }
        case 'roster':
          return {
            kind: 'roster',
            production: r.prod(),
            state:
              c.rosterStateDefs.length && r.bool()
                ? { stateDef: r.id(c.rosterStateDefs) }
                : { category: r.pick(ROSTER_CATEGORIES) },
            ...time(d, history),
          };
        case 'rsvp':
          return {
            kind: 'rsvp',
            target: d === 1 ? { event: r.id(c.events) } : r.target(),
            values: r.list(RSVP_VALUES, 5),
          };
        case 'notResponded':
          return {
            kind: 'notResponded',
            target: d === 1 ? { event: r.id(c.events) } : r.target(),
          };
        case 'attended':
          return {
            kind: 'attended',
            event: r.id(c.events),
            values:
              c.attendanceValueDefs.length && r.bool()
                ? {
                    valueDefs: r.list(
                      c.attendanceValueDefs.map((v) => v.id),
                      8,
                    ),
                  }
                : { categories: r.list(ATTENDANCE_CATEGORIES, 4) },
          };
        case 'auditionStage':
          return {
            kind: 'auditionStage',
            category: r.pick(AUDITION_CATEGORIES),
            ...(d >= 2 && r.bool() ? { season: r.season() } : {}),
          };
        case 'customField':
          return r.custom();
        case 'attendanceScore': {
          const measure = r.pick(['absencePoints', 'credit', 'rate'] as const);
          return {
            kind: 'attendanceScore',
            measure,
            op: r.pick(COMPARISON_OPS),
            n: measure === 'rate' ? r.int(0, 100) / 100 : r.int(0, 12) / 2,
            scope:
              d >= 3 && r.bool()
                ? { kind: 'production', production: r.prod() }
                : r.range(d - 1),
            ...(measure !== 'absencePoints' && r.bool()
              ? { weighted: r.bool() }
              : {}),
          };
        }
        case 'performed':
          return {
            kind: 'performed',
            within: r.range(d - 1),
            op: r.pick(COMPARISON_OPS),
            n: r.int(0, 4),
            ...(budget >= 4 && r.int(1, 5) !== 1
              ? { where: tree(d - 1, true, budget - 3) }
              : {}),
          };
      }
    }

    return { version: 1, root: tree(depth, false, AUDIENCE_LIMITS.maxNodes) };
  });
}

export function arbitraryExpression(
  catalog: Catalog,
  opts: { maxDepth?: number } = {},
): fc.Arbitrary<AudienceExpression> {
  return expressions(catalog, opts.maxDepth ?? 5, false);
}

export function arbitraryCase(catalog: Catalog): fc.Arbitrary<Case> {
  const plain = arbitraryExpression(catalog).map((expression): Case => ({
    expression,
  }));
  if (!catalog.productions.length) return plain;
  return fc.oneof(
    plain,
    fc.record({
      expression: expressions(catalog, 5, true),
      subject: fc.record({
        productionId: fc.constantFrom(...catalog.productions.map((p) => p.id)),
      }),
    }),
  );
}

export function arbitraryLiteralVariant(
  expr: AudienceExpression,
  c: Catalog,
): fc.Arbitrary<AudienceExpression> {
  return fc.gen().map((g): AudienceExpression => {
    const r = literals(c, g, false);

    function time(at?: TimeRef): { at?: TimeRef } {
      if (!at) return {};
      switch (at.kind) {
        case 'now':
        case 'atFact':
          return { at };
        case 'asOf':
          return { at: { kind: 'asOf', date: r.date(at.date) } };
        case 'during':
          return { at: { kind: 'during', range: r.range(2, at.range) } };
      }
    }

    function visit(node: Expr): Expr {
      switch (node.kind) {
        case 'and':
        case 'or':
          return { ...node, of: node.of.map(visit) };
        case 'not':
          return { ...node, of: visit(node.of) };
        case 'people':
          return { ...node, ids: r.people(node.ids) };
        case 'inSection':
          return {
            ...node,
            section: r.id(c.sections, node.section),
            ...time(node.at),
          };
        case 'holdsPosition':
          return {
            ...node,
            position: r.id(c.positions, node.position),
            ...time(node.at),
          };
        case 'hasRole':
          return {
            ...node,
            role: r.pick(ORG_ROLES, node.role),
            ...time(node.at),
          };
        case 'inGroup': {
          // Expanded expressions contribute their own shape. Keep their IDs stable.
          const manual = c.groups.filter((group) => group.kind === 'manual');
          const group = manual.some((item) => item.id === node.group)
            ? r.id(manual, node.group)
            : node.group;
          return { ...node, group, ...time(node.at) };
        }
        case 'roster':
          return {
            ...node,
            production: r.prod(node.production),
            ...time(node.at),
            state:
              'category' in node.state
                ? { category: r.pick(ROSTER_CATEGORIES, node.state.category) }
                : { stateDef: r.id(c.rosterStateDefs, node.state.stateDef) },
          };
        case 'rsvp':
          return {
            ...node,
            target: r.target(node.target),
            values: r.list(RSVP_VALUES, 5, node.values),
          };
        case 'notResponded':
          return { ...node, target: r.target(node.target) };
        case 'attended':
          return {
            ...node,
            event: r.id(c.events, node.event),
            values:
              'categories' in node.values
                ? {
                    categories: r.list(
                      ATTENDANCE_CATEGORIES,
                      4,
                      node.values.categories,
                    ),
                  }
                : {
                    valueDefs: r.list(
                      c.attendanceValueDefs.map((v) => v.id),
                      8,
                      node.values.valueDefs,
                    ),
                  },
          };
        case 'auditionStage':
          return {
            ...node,
            category: r.pick(AUDITION_CATEGORIES, node.category),
            ...(node.season ? { season: r.season(node.season) } : {}),
          };
        case 'customField':
          return r.custom(node);
        case 'attendanceScore':
          return {
            ...node,
            n:
              node.measure === 'rate'
                ? r.int(0, 100, node.n * 100) / 100
                : r.int(0, 100, node.n * 2) / 2,
            scope:
              node.scope.kind === 'production'
                ? {
                    kind: 'production',
                    production: r.prod(node.scope.production),
                  }
                : r.range(2, node.scope),
          };
        case 'performed':
          return {
            ...node,
            within: r.range(2, node.within),
            n: r.int(0, 1000, node.n),
            ...(node.where ? { where: visit(node.where) } : {}),
          };
      }
    }

    return { version: 1, root: visit(expr.root) };
  });
}
