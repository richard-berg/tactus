import type { Temporal } from '@tactus/clock';
import { activeAt, encodeInstant, schema, sectionSubtree } from '@tactus/db';
import type { COMPARISON_OPS } from '@tactus/domain';
import { sql, type SQL } from 'drizzle-orm';
import { alias, PgDialect } from 'drizzle-orm/pg-core';
import {
  AudienceError,
  type ResolvedAudience,
  type ResolvedExpr,
  type ResolvedTime,
} from './types.ts';

export interface CompiledAudience {
  query: SQL;
  text: string;
  params: unknown[];
}

/** History operands can later supply a correlated fact without changing the compiler's universe. */
export interface OperandScope {
  person: SQL;
  fact?: { anchor: SQL; productionId: SQL; ensembleId: SQL };
}

const operators: Record<(typeof COMPARISON_OPS)[number], SQL> = {
  lt: sql`<`,
  lte: sql`<=`,
  eq: sql`=`,
  gte: sql`>=`,
  gt: sql`>`,
};

function compare(left: SQL, op: keyof typeof operators, right: SQL): SQL {
  return sql`${left} ${operators[op]} ${right}`;
}

export function timePredicate(
  column: SQL,
  time: ResolvedTime,
  path: (string | number)[],
): SQL {
  if (time.kind === 'atFact')
    throw new AudienceError('operandNotSupported', path);
  if (time.kind === 'instant') return activeAt(column, time.at);
  const from = time.range ? encodeInstant(time.range.from) : null;
  const to = time.range?.to ? encodeInstant(time.range.to) : null;
  return sql`(${from}::timestamptz is not null and ${column} && tstzrange(${from}::timestamptz, ${to}::timestamptz, '[)'))`;
}

function customPredicate(
  node: Extract<ResolvedExpr, { kind: 'customField' }>,
  custom: SQL,
): SQL {
  const value = sql`(${custom} -> ${node.key}::text)`;
  const text = sql`(${custom} ->> ${node.key}::text)`;
  const set = sql`(${value} is not null and ${value} not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb))`;
  const test = node.test;
  if (test.op === 'isSet') return set;
  if (test.op === 'isNotSet') return sql`not ${set}`;
  if ('values' in test) {
    const values = sql`${sql.param(test.values)}::text[]`;
    if (test.op === 'in')
      return sql`(jsonb_typeof(${value}) = 'string' and ${text} = any(${values}))`;
    if (test.op === 'hasAny')
      return sql`(jsonb_typeof(${value}) = 'array' and ${value} ?| ${values})`;
    return sql`(jsonb_typeof(${value}) = 'array' and ${value} ?& ${values})`;
  }
  // The remaining variants all have a scalar value; set/unset variants have returned above.
  if (!('value' in test)) throw new AudienceError('invalidShape');
  let predicate: SQL;
  switch (node.type) {
    case 'number': {
      const op = test.op === 'neq' ? 'eq' : test.op;
      if (op === 'contains') throw new AudienceError('opNotForFieldType');
      const comparison = compare(
        sql`${value}::numeric`,
        op,
        sql`${test.value}::numeric`,
      );
      // AND is not a cast guard: PostgreSQL may reorder predicates.
      predicate = sql`case when jsonb_typeof(${value}) = 'number' then ${test.op === 'neq' ? sql`not (${comparison})` : comparison} else false end`;
      break;
    }
    case 'boolean':
      predicate = sql`${value} = to_jsonb(${test.value}::boolean)`;
      break;
    case 'date': {
      const op = test.op === 'neq' ? 'eq' : test.op;
      if (op === 'contains') throw new AudienceError('opNotForFieldType');
      const comparison = compare(
        sql`${text} collate "C"`,
        op,
        sql`${test.value}::text collate "C"`,
      );
      predicate = sql`(jsonb_typeof(${value}) = 'string' and ${text} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and ${test.op === 'neq' ? sql`not (${comparison})` : comparison})`;
      break;
    }
    default:
      if (test.op === 'contains') {
        predicate = sql`(jsonb_typeof(${value}) = 'string' and strpos(lower(${text}), lower(${test.value}::text)) > 0)`;
      } else {
        const eq = sql`${text} = ${test.value}::text`;
        predicate = sql`(jsonb_typeof(${value}) = 'string' and ${test.op === 'neq' ? sql`not (${eq})` : eq})`;
      }
  }
  return test.op === 'neq' ? sql`(${set} and ${predicate})` : predicate;
}

export function compileAudience(
  resolved: ResolvedAudience,
  ctx: { orgId: string; now: Temporal.Instant },
): CompiledAudience {
  const op = alias(schema.orgPerson, 'op');
  const org = sql`${ctx.orgId}::uuid`;
  let counter = 0;
  const nextAlias = () => `t${String(++counter)}`;
  function predicate(
    node: ResolvedExpr,
    scope: OperandScope,
    path: (string | number)[],
  ): SQL {
    switch (node.kind) {
      case 'and':
      case 'or': {
        const parts = node.of.map((child, i) =>
          predicate(child, scope, [...path, 'of', i]),
        );
        return sql`(${sql.join(parts, node.kind === 'and' ? sql` and ` : sql` or `)})`;
      }
      case 'not':
        return sql`(not ${predicate(node.of, scope, [...path, 'of'])})`;
      case 'people':
        return sql`coalesce(${scope.person} = any(${sql.param(node.ids)}::uuid[]), false)`;
      case 'inSection': {
        const t = alias(schema.sectionAssignment, nextAlias());
        return sql`exists (select 1 from ${schema.sectionAssignment} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.sectionId} in ${sectionSubtree(sql`${node.section}::uuid`, org)}
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'])})`;
      }
      case 'inGroup': {
        if ('expanded' in node)
          return predicate(node.expanded, scope, [...path, 'expanded']);
        const t = alias(schema.groupMembership, nextAlias());
        return sql`exists (select 1 from ${schema.groupMembership} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.groupId} = ${node.group}::uuid
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'])})`;
      }
      case 'holdsPosition': {
        const t = alias(schema.positionHolder, nextAlias());
        return sql`exists (select 1 from ${schema.positionHolder} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.positionId} = ${node.position}::uuid
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'])})`;
      }
      case 'hasRole': {
        const t = alias(schema.roleAssignment, nextAlias());
        return sql`exists (select 1 from ${schema.roleAssignment} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.role}::text = ${node.role}::text
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'])})`;
      }
      case 'customField':
        return sql`coalesce(${customPredicate(node, sql`${op.custom}`)}, false)`;
      default:
        throw new AudienceError('operandNotSupported', path);
    }
  }
  const condition = predicate(resolved.root, { person: sql`${op.id}` }, [
    'root',
  ]);
  const query = sql`select ${op.id} as org_person_id from ${schema.orgPerson} ${op}
    where ${op.orgId} = ${org} and (${condition}) order by ${op.id}`;
  const compiled = new PgDialect().sqlToQuery(query);
  return { query, text: compiled.sql, params: compiled.params };
}

function timeShape(time: ResolvedTime): unknown {
  return { kind: time.kind };
}

export function resolvedShape(resolved: ResolvedAudience): string {
  function shape(node: ResolvedExpr): unknown {
    switch (node.kind) {
      case 'and':
      case 'or':
        return { kind: node.kind, of: node.of.map(shape) };
      case 'not':
        return { kind: node.kind, of: shape(node.of) };
      case 'inGroup':
        return 'expanded' in node
          ? {
              kind: node.kind,
              at: timeShape(node.at),
              expanded: shape(node.expanded),
            }
          : { kind: node.kind, manual: true, at: timeShape(node.at) };
      case 'inSection':
      case 'holdsPosition':
      case 'hasRole':
        return { kind: node.kind, at: timeShape(node.at) };
      case 'customField':
        return { kind: node.kind, type: node.type, op: node.test.op };
      case 'roster':
        return {
          kind: node.kind,
          state: 'stateDef' in node.state ? 'stateDef' : 'category',
          at: timeShape(node.at),
        };
      case 'rsvp':
      case 'notResponded':
        return {
          kind: node.kind,
          target: 'event' in node.target ? 'event' : 'production',
          evalAt: timeShape(node.evalAt),
        };
      case 'attended':
        return {
          kind: node.kind,
          values: 'categories' in node.values ? 'categories' : 'valueDefs',
          evalAt: timeShape(node.evalAt),
        };
      case 'attendanceScore':
        return {
          kind: node.kind,
          scope: node.scope && 'kind' in node.scope ? 'production' : 'range',
          measure: node.measure,
          op: node.op,
          evalAt: timeShape(node.evalAt),
        };
      case 'performed':
        return {
          kind: node.kind,
          op: node.op,
          evalAt: timeShape(node.evalAt),
          ...(node.where ? { where: shape(node.where) } : {}),
        };
      case 'auditionStage':
        return {
          kind: node.kind,
          season: node.season === undefined ? 'omitted' : 'reference',
        };
      case 'people':
        return { kind: node.kind };
    }
  }
  return JSON.stringify({
    version: resolved.version,
    root: shape(resolved.root),
  });
}
