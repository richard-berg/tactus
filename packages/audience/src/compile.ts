import type { Temporal } from '@tactus/clock';
import {
  activeAt,
  attendanceScoreEvents,
  auditionStages,
  effectiveInvitationMode,
  effectiveRosterCategory,
  effectiveSection,
  encodeInstant,
  policyScores,
  productionAnchors,
  recordedAsOf,
  rosterEntriesAt,
  rosterEntriesDuring,
  schema,
  sectionSubtree,
} from '@tactus/db';
import type { COMPARISON_OPS } from '@tactus/domain';
import { sql, type SQL } from 'drizzle-orm';
import { alias, PgDialect } from 'drizzle-orm/pg-core';
import {
  AudienceError,
  type EvaluationTime,
  type ResolvedAudience,
  type ResolvedExpr,
  type ResolvedTime,
} from './types.ts';

export interface CompiledAudience {
  query: SQL;
  text: string;
  params: unknown[];
}

/** Inside `performed.where`, `fact` is the production being counted, as correlated columns. */
export interface OperandScope {
  person: SQL;
  fact?: {
    anchor: SQL;
    anchorEventId: SQL;
    productionId: SQL;
    ensembleId: SQL;
  };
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

/** The fact an `atFact` time refers to; there is none outside `performed.where`. */
function factOf(
  fact: OperandScope['fact'],
  path: (string | number)[],
): NonNullable<OperandScope['fact']> {
  if (!fact) throw new AudienceError('invalidTree', path);
  return fact;
}

export function timePredicate(
  column: SQL,
  time: ResolvedTime,
  path: (string | number)[],
  fact?: OperandScope['fact'],
): SQL {
  if (time.kind === 'atFact')
    return activeAt(column, factOf(fact, path).anchor);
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

interface CompileContext {
  orgId: string;
  now: Temporal.Instant;
}

export function compileAudience(
  resolved: ResolvedAudience,
  ctx: CompileContext,
): CompiledAudience {
  return compile(resolved, ctx);
}

export function compileExplanation(
  resolved: ResolvedAudience,
  ctx: CompileContext & { orgPersonId: string },
): CompiledAudience {
  if (!ctx.orgPersonId) throw new AudienceError('invalidShape');
  return compile(resolved, ctx, ctx.orgPersonId);
}

function compile(
  resolved: ResolvedAudience,
  ctx: CompileContext,
  explainFor?: string,
): CompiledAudience {
  const op = alias(schema.orgPerson, 'op');
  const org = sql`${ctx.orgId}::uuid`;
  let counter = 0;
  const nextAlias = () => `t${String(++counter)}`;
  function evaluationTime(
    time: EvaluationTime,
    path: (string | number)[],
    scope: OperandScope,
  ): SQL {
    if (time.kind === 'atFact') return factOf(scope.fact, path).anchor;
    return sql`${encodeInstant(time.at)}::timestamptz`;
  }
  function response(
    event: SQL,
    person: SQL,
    evalAt: SQL,
    values?: readonly string[],
  ): SQL {
    const r = alias(schema.rsvp, nextAlias());
    return sql`exists (select 1 from ${schema.rsvp} ${r}
      where ${r.orgId} = ${org} and ${r.orgId} = ${op.orgId}
        and ${r.orgPersonId} = ${person} and ${r.eventId} = ${event}
        and ${recordedAsOf(r, evalAt)}
        ${values ? sql`and ${r.value} = any(${sql.param(values)}::text[])` : sql``})`;
  }
  function predicate(
    node: ResolvedExpr,
    scope: OperandScope,
    path: (string | number)[],
    leaves?: SQL[],
  ): SQL {
    switch (node.kind) {
      case 'and':
      case 'or': {
        const parts = node.of.map((child, i) =>
          predicate(child, scope, [...path, 'of', i], leaves),
        );
        return sql`(${sql.join(parts, node.kind === 'and' ? sql` and ` : sql` or `)})`;
      }
      case 'not':
        return sql`(not ${predicate(node.of, scope, [...path, 'of'], leaves)})`;
    }
    // Keep the user's operand boundary. Expanded groups and correlated
    // history predicates are private implementation details of a single leaf.
    if (leaves) {
      const index = leaves.push(predicate(node, scope, path));
      return sql`evidence.leaves[${index}::int]`;
    }
    switch (node.kind) {
      case 'people':
        return sql`coalesce(${scope.person} = any(${sql.param(node.ids)}::uuid[]), false)`;
      case 'inSection': {
        // At a fact, the section is the production's effective one (#33, X5).
        if (node.at.kind === 'atFact') {
          const fact = factOf(scope.fact, [...path, 'at']);
          const section = effectiveSection(
            scope.person,
            fact.productionId,
            org,
          );
          return sql`coalesce(${section} in ${sectionSubtree(sql`${node.section}::uuid`, org)}, false)`;
        }
        const t = alias(schema.sectionAssignment, nextAlias());
        return sql`exists (select 1 from ${schema.sectionAssignment} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.sectionId} in ${sectionSubtree(sql`${node.section}::uuid`, org)}
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'], scope.fact)})`;
      }
      case 'inGroup': {
        if ('expanded' in node)
          return predicate(node.expanded, scope, [...path, 'expanded']);
        const t = alias(schema.groupMembership, nextAlias());
        return sql`exists (select 1 from ${schema.groupMembership} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.groupId} = ${node.group}::uuid
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'], scope.fact)})`;
      }
      case 'holdsPosition': {
        const t = alias(schema.positionHolder, nextAlias());
        return sql`exists (select 1 from ${schema.positionHolder} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.positionId} = ${node.position}::uuid
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'], scope.fact)})`;
      }
      case 'hasRole': {
        const t = alias(schema.roleAssignment, nextAlias());
        return sql`exists (select 1 from ${schema.roleAssignment} ${t}
          where ${t.orgId} = ${org} and ${t.orgId} = ${op.orgId} and ${t.orgPersonId} = ${scope.person}
          and ${t.role}::text = ${node.role}::text
          and ${timePredicate(sql`${t.validDuring}`, node.at, [...path, 'at'], scope.fact)})`;
      }
      case 'customField':
        return sql`coalesce(${customPredicate(node, sql`${op.custom}`)}, false)`;
      case 'roster': {
        let entries: SQL;
        let nonempty = sql`true`;
        if (node.at.kind === 'atFact')
          entries = rosterEntriesAt(
            factOf(scope.fact, [...path, 'at']).anchor,
            org,
          );
        else if (node.at.kind === 'instant')
          entries = rosterEntriesAt(node.at.at, org);
        else {
          const from = node.at.range ? encodeInstant(node.at.range.from) : null;
          const to = node.at.range?.to ? encodeInstant(node.at.range.to) : null;
          nonempty = sql`${from}::timestamptz is not null`;
          entries = rosterEntriesDuring(
            sql`tstzrange(${from}::timestamptz, ${to}::timestamptz, '[)')`,
            org,
          );
        }
        return sql`exists (select 1 from ${entries} aud_roster
          where ${nonempty} and aud_roster.org_person_id = ${scope.person}
            and aud_roster.production_id = ${node.production}::uuid
            and ${'category' in node.state ? sql`aud_roster.category = ${node.state.category}::text` : sql`aud_roster.roster_state_def_id = ${node.state.stateDef}::uuid`})`;
      }
      case 'rsvp':
      case 'notResponded': {
        const evalAt = evaluationTime(node.evalAt, [...path, 'evalAt'], scope);
        if ('event' in node.target) {
          const yes = response(
            sql`${node.target.event}::uuid`,
            scope.person,
            evalAt,
            node.kind === 'rsvp' ? node.values : undefined,
          );
          return node.kind === 'rsvp' ? yes : sql`not (${yes})`;
        }
        const target = node.target;
        function candidates(matches?: (event: SQL) => SQL): SQL {
          const e = alias(schema.event, nextAlias());
          const p = alias(schema.production, nextAlias());
          const t = alias(schema.eventType, nextAlias());
          return sql`exists (select 1 from ${schema.event} ${e}
            join ${schema.production} ${p} on ${p.orgId} = ${e.orgId} and ${p.id} = ${e.productionId} and ${p.orgId} = ${org}
            join ${schema.eventType} ${t} on ${t.orgId} = ${e.orgId} and ${t.id} = ${e.eventTypeId} and ${t.orgId} = ${org}
            where ${e.orgId} = ${org} and ${e.orgId} = ${op.orgId}
              and ${e.productionId} = ${target.production}::uuid and ${e.status} <> 'cancelled'
              and ${effectiveInvitationMode(e, p, t)} <> 'calendar_only' ${target.upcoming ? sql`and ${e.startsAt} > ${evalAt}` : sql``} ${matches ? sql`and (${matches(sql`${e.id}`)})` : sql``})`;
        }
        if (target.match === 'any') {
          return candidates((event) => {
            const yes = response(
              event,
              scope.person,
              evalAt,
              node.kind === 'rsvp' ? node.values : undefined,
            );
            return node.kind === 'rsvp' ? yes : sql`not (${yes})`;
          });
        }
        const any = candidates();
        const violation = candidates((event) => {
          const yes = response(
            event,
            scope.person,
            evalAt,
            node.kind === 'rsvp' ? node.values : undefined,
          );
          return node.kind === 'rsvp' ? sql`not (${yes})` : yes;
        });
        return sql`(${any} and not (${violation}))`;
      }
      case 'attended': {
        const a = alias(schema.attendance, nextAlias());
        const d = alias(schema.attendanceValueDef, nextAlias());
        return sql`exists (select 1 from ${schema.attendance} ${a}
          join ${schema.attendanceValueDef} ${d} on ${d.orgId} = ${a.orgId} and ${d.id} = ${a.attendanceValueDefId} and ${d.orgId} = ${org}
          where ${a.orgId} = ${org} and ${a.orgId} = ${op.orgId}
            and ${a.orgPersonId} = ${scope.person} and ${a.eventId} = ${node.event}::uuid
            and ${recordedAsOf(a, evaluationTime(node.evalAt, [...path, 'evalAt'], scope))}
            and ${'categories' in node.values ? sql`${d.category} = any(${sql.param(node.values.categories)}::text[])` : sql`${a.attendanceValueDefId} = any(${sql.param(node.values.valueDefs)}::uuid[])`})`;
      }
      case 'auditionStage':
        return sql`exists (select 1 from ${auditionStages({ orgId: org, ...(node.season === undefined ? {} : { seasonId: sql`${node.season}::uuid` }) })} aud_stage
          where aud_stage.org_person_id = ${scope.person} and aud_stage.category = ${node.category}::text)`;
      case 'attendanceScore': {
        const at = evaluationTime(node.evalAt, [...path, 'evalAt'], scope);
        const scores = policyScores({
          scopeEvents: attendanceScoreEvents({
            scope:
              node.scope && 'kind' in node.scope
                ? { production: node.scope.production }
                : { range: node.scope },
            at,
            orgId: org,
          }),
          at,
          rounding: node.rounding,
          orgPersonId: scope.person,
          orgId: org,
        });
        let score: SQL;
        if (node.measure === 'absencePoints')
          score = sql`coalesce(sum(aud_score.points), 0)`;
        else {
          const weight = sql`(case when ${node.weighted ?? true}::boolean then aud_score.weight else 1 end)`;
          const total = sql`sum(aud_score.credit * ${weight})`;
          // A rate with nothing to divide by is NULL, so it matches no comparison.
          score =
            node.measure === 'credit'
              ? sql`coalesce(${total}, 0)`
              : sql`${total} / nullif(sum(${weight}) filter (where aud_score.credit is not null), 0)`;
        }
        const value = sql`(select ${score} from ${scores} aud_score)`;
        return sql`coalesce(${compare(value, node.op, sql`${node.n}::numeric`)}, false)`;
      }
      case 'performed': {
        const p = alias(schema.production, nextAlias());
        const evalAt = evaluationTime(node.evalAt, [...path, 'evalAt'], scope);
        const from = node.within ? encodeInstant(node.within.from) : null;
        const to = node.within?.to ? encodeInstant(node.within.to) : null;
        const fact = {
          anchor: sql`aud_anchor.starts_at`,
          anchorEventId: sql`aud_anchor.event_id`,
          productionId: sql`${p.id}`,
          ensembleId: sql`${p.ensembleId}`,
        };
        const where = node.where
          ? sql`and ${predicate(node.where, { person: scope.person, fact }, [...path, 'where'])}`
          : sql``;
        const category = effectiveRosterCategory(
          scope.person,
          fact.anchorEventId,
          undefined,
          org,
        );
        const count = sql`(select count(*) from ${schema.production} ${p}
          join ${productionAnchors(org)} aud_anchor on aud_anchor.production_id = ${p.id}
          where ${p.orgId} = ${org} and ${p.orgId} = ${op.orgId} and ${p.state} <> 'cancelled'
          and ${from}::timestamptz is not null and ${fact.anchor} >= ${from}::timestamptz
          and (${to}::timestamptz is null or ${fact.anchor} < ${to}::timestamptz)
          and ${fact.anchor} <= ${evalAt}
          and ${category} = 'on_roster' ${where})`;
        return compare(count, node.op, sql`${node.n}::numeric`);
      }
      default:
        throw new AudienceError('operandNotSupported', path);
    }
  }
  const leaves: SQL[] | undefined = explainFor === undefined ? undefined : [];
  const condition = predicate(
    resolved.root,
    { person: sql`${op.id}` },
    ['root'],
    leaves,
  );
  // Materialize one vector of facts for a single visible person. Both root
  // and leaf answers then use the very same predicate results, even under NOT.
  const query = leaves
    ? sql`with evidence as materialized (
        select array[${sql.join(leaves, sql`, `)}]::boolean[] as leaves
        from ${schema.orgPerson} ${op}
        where ${op.orgId} = ${org} and ${op.id} = ${explainFor}::uuid
      ) select leaves, ${condition} as matched from evidence`
    : sql`select ${op.id} as org_person_id from ${schema.orgPerson} ${op}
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
          target:
            'event' in node.target
              ? 'event'
              : {
                  kind: 'production',
                  match: node.target.match,
                  upcoming: node.target.upcoming,
                },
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
