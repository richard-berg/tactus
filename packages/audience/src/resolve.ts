import { Temporal } from '@tactus/clock';
import {
  AUDIENCE_LIMITS,
  seasonRange,
  type AudienceExpression,
  type AudienceIssue,
  type Expr,
  type Range,
  type TimeRef,
} from '@tactus/domain';
import { applyTimeDefaults } from './defaults.ts';
import {
  checkTimeZone,
  resolveProdRef,
  resolveSeasonRef,
} from './references.ts';
import {
  AudienceError,
  type AudienceContext,
  type EvaluationTime,
  type InstantRange,
  type ResolvedAudience,
  type ResolvedExpr,
  type ResolvedTime,
} from './types.ts';
import { validateAudience } from './validate.ts';
import { kindNodes } from './walk.ts';

export function resolveAudience(
  expr: AudienceExpression,
  ctx: AudienceContext,
): ResolvedAudience {
  checkTimeZone(ctx);
  const issue = validateAudience(expr, ctx.catalog, {
    subjectAllowed: ctx.subject !== undefined,
  }).find((issue) => issue.code !== 'retiredField');
  if (issue) throw new AudienceError(issue.code, issue.path);
  let nodes = 0;
  function count(
    expression: AudienceExpression,
    path: AudienceIssue['path'],
  ): void {
    nodes += Array.from(kindNodes(expression)).length;
    if (nodes > AUDIENCE_LIMITS.maxExpandedNodes)
      throw new AudienceError('tooLarge', path);
  }
  const defaulted = applyTimeDefaults(expr);
  count(defaulted, ['root']);

  function resolveRange(
    range: Range,
    context: AudienceContext,
  ): InstantRange | null {
    const zone = context.catalog.timeZone;
    switch (range.kind) {
      case 'dates':
        return {
          from: Temporal.PlainDate.from(range.from)
            .toZonedDateTime({ timeZone: zone })
            .toInstant(),
          to:
            range.through === null
              ? null
              : Temporal.PlainDate.from(range.through)
                  .add({ days: 1 })
                  .toZonedDateTime({ timeZone: zone })
                  .toInstant(),
        };
      case 'last':
        return {
          from: context.now
            .toZonedDateTimeISO(zone)
            .subtract({ [`${range.unit}s`]: range.n })
            .toInstant(),
          to: context.now,
        };
      case 'season': {
        const id = resolveSeasonRef(range.season, context);
        const season = context.catalog.seasons.find((s) => s.id === id);
        return season ? seasonRange(season, zone) : null;
      }
      case 'productionDates': {
        const id = resolveProdRef(range.production, context);
        return (
          context.catalog.productions.find((p) => p.id === id)?.span ?? null
        );
      }
    }
  }
  function resolveTime(
    time: TimeRef,
    context: AudienceContext,
    evalAt: EvaluationTime,
  ): ResolvedTime {
    switch (time.kind) {
      case 'now':
        return evalAt;
      case 'atFact':
        return { kind: 'atFact' };
      case 'asOf':
        return {
          kind: 'instant',
          at: Temporal.PlainDate.from(time.date)
            .toZonedDateTime({ timeZone: context.catalog.timeZone })
            .toInstant(),
        };
      case 'during':
        return { kind: 'range', range: resolveRange(time.range, context) };
    }
  }
  function walk(
    node: Expr,
    context: AudienceContext,
    evalAt: EvaluationTime,
    path: AudienceIssue['path'],
    chain: ReadonlySet<string>,
  ): ResolvedExpr {
    switch (node.kind) {
      case 'and':
      case 'or':
        return {
          ...node,
          of: node.of.map((child, i) =>
            walk(child, context, evalAt, [...path, 'of', i], chain),
          ),
        };
      case 'not':
        return {
          ...node,
          of: walk(node.of, context, evalAt, [...path, 'of'], chain),
        };
      case 'inSection':
      case 'holdsPosition':
      case 'hasRole':
        return {
          ...node,
          at: resolveTime(node.at ?? { kind: 'now' }, context, evalAt),
        };
      case 'inGroup': {
        const at = resolveTime(node.at ?? { kind: 'now' }, context, evalAt);
        const group = context.catalog.groups.find((g) => g.id === node.group);
        if (!group)
          throw new AudienceError('unknownReference', [...path, 'group']);
        if (group.kind === 'manual')
          return { kind: 'inGroup', group: node.group, manual: true, at };
        if (!group.expression) throw new AudienceError('invalidShape', path);
        if (chain.has(group.id)) throw new AudienceError('groupCycle', path);
        if (at.kind === 'range')
          throw new AudienceError('expressionGroupDuring', path);
        const expanded = applyTimeDefaults(group.expression);
        count(expanded, path);
        const inner =
          at.kind === 'instant' ? { ...context, now: at.at } : context;
        return {
          kind: 'inGroup',
          group: node.group,
          at,
          expanded: walk(
            expanded.root,
            inner,
            at,
            path,
            new Set([...chain, group.id]),
          ),
        };
      }
      case 'roster':
        return {
          ...node,
          production: resolveProdRef(node.production, context),
          at: resolveTime(node.at ?? { kind: 'now' }, context, evalAt),
        };
      case 'rsvp':
      case 'notResponded':
        return {
          ...node,
          target:
            'event' in node.target
              ? { ...node.target }
              : {
                  ...node.target,
                  production: resolveProdRef(node.target.production, context),
                },
          evalAt,
        };
      case 'attended':
        return { ...node, evalAt };
      case 'attendanceScore':
        return {
          ...node,
          scope:
            node.scope.kind === 'production'
              ? {
                  kind: 'production',
                  production: resolveProdRef(node.scope.production, context),
                }
              : resolveRange(node.scope, context),
          ...(node.measure === 'absencePoints'
            ? {}
            : { weighted: node.weighted ?? true }),
          rounding: context.catalog.absenceRounding,
          evalAt,
        };
      case 'performed': {
        const { where, ...rest } = node;
        return {
          ...rest,
          within: resolveRange(node.within, context),
          ...(where
            ? { where: walk(where, context, evalAt, [...path, 'where'], chain) }
            : {}),
          evalAt,
        };
      }
      case 'auditionStage': {
        const { season, ...rest } = node;
        return {
          ...rest,
          ...(season ? { season: resolveSeasonRef(season, context) } : {}),
        };
      }
      case 'customField': {
        const field = context.catalog.customFields.find(
          (f) => f.id === node.field,
        );
        if (!field)
          throw new AudienceError('unknownReference', [...path, 'field']);
        return { ...node, key: field.key, type: field.type };
      }
      case 'people':
        return { ...node };
    }
  }
  return {
    version: 1,
    root: walk(
      defaulted.root,
      ctx,
      { kind: 'instant', at: ctx.now },
      ['root'],
      new Set(),
    ),
  };
}
