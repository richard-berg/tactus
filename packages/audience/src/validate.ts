import { Temporal } from '@tactus/clock';
import {
  parseAudienceExpression,
  AUDIENCE_LIMITS,
  type AudienceExpression,
  type AudienceIssue,
  type AudienceIssueCode,
  type CustomFieldTest,
  type CustomFieldType,
  type Expr,
  type ProdRef,
  type Range,
  type SeasonRef,
  type TimeRef,
} from '@tactus/domain';
import type { AudienceCatalog } from './types.ts';
import { kindNodes } from './walk.ts';

const OPS: Record<CustomFieldType, readonly CustomFieldTest['op'][]> = {
  text: ['isSet', 'isNotSet', 'eq', 'neq', 'contains'],
  number: ['isSet', 'isNotSet', 'eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  date: ['isSet', 'isNotSet', 'eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  select: ['isSet', 'isNotSet', 'eq', 'neq', 'in'],
  multi_select: ['isSet', 'isNotSet', 'hasAny', 'hasAll'],
  boolean: ['isSet', 'isNotSet', 'eq'],
  person_ref: ['isSet', 'isNotSet', 'eq', 'neq'],
};

function isDate(value: unknown): boolean {
  if (
    typeof value !== 'string' ||
    !/^(19|2[0-9])[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(value)
  )
    return false;
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' });
    return true;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return false;
  }
}

function customIssues(
  field: AudienceCatalog['customFields'][number],
  test: CustomFieldTest,
): AudienceIssueCode[] {
  const issues: AudienceIssueCode[] = [];
  if (field.entity !== 'org_person') issues.push('fieldNotOnPerson');
  if (field.dataClass === 'sensitive') issues.push('sensitiveField');
  if (field.retired) issues.push('retiredField');
  if (!OPS[field.type].includes(test.op))
    return [...issues, 'opNotForFieldType'];
  const values =
    'value' in test ? [test.value] : 'values' in test ? test.values : [];
  for (const value of values) {
    const valid =
      field.type === 'number'
        ? typeof value === 'number'
        : field.type === 'boolean'
          ? typeof value === 'boolean'
          : field.type === 'date'
            ? isDate(value)
            : field.type === 'person_ref'
              ? typeof value === 'string' &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
                  value,
                )
              : typeof value === 'string';
    if (!valid) issues.push('valueNotForFieldType');
    else if (
      (field.type === 'select' || field.type === 'multi_select') &&
      !field.options?.some(
        (option) => option.value === value && !option.retired,
      )
    )
      issues.push('unknownOption');
  }
  return [...new Set(issues)];
}

/** Includes references through groups, but stops on cycles; the save-time DAG check is separate. */
function groupFeatures(
  expr: Expr,
  catalog: AudienceCatalog,
): { relative: boolean; history: boolean; tooLarge: boolean } {
  let relative = false;
  let history = false;
  const pending: Expr[] = [expr];
  const seen = new Set<string>();
  let count = 0;
  while (pending.length) {
    const expression = pending.pop();
    if (!expression) break;
    for (const node of kindNodes(expression)) {
      if (++count > AUDIENCE_LIMITS.maxExpandedNodes)
        return { relative, history, tooLarge: true };
      if (
        node.kind === 'current' ||
        node.kind === 'next' ||
        node.kind === 'previous' ||
        node.kind === 'last'
      )
        relative = true;
      if (node.kind === 'performed' || node.kind === 'attendanceScore')
        history = true;
      if (
        node.kind === 'inGroup' &&
        typeof node.group === 'string' &&
        !seen.has(node.group)
      ) {
        seen.add(node.group);
        const group = catalog.groups.find((g) => g.id === node.group);
        if (group?.expression) pending.push(group.expression.root);
      }
    }
  }
  return { relative, history, tooLarge: false };
}

export function validateAudience(
  expr: AudienceExpression,
  catalog: AudienceCatalog,
  opts: { subjectAllowed?: boolean } = {},
): AudienceIssue[] {
  const parsed = parseAudienceExpression(expr);
  if (!parsed.ok) return parsed.issues;
  const issues: AudienceIssue[] = [];
  const add = (code: AudienceIssueCode, path: AudienceIssue['path']) =>
    issues.push({ code, path });
  const reference = (
    id: string,
    rows: readonly { id: string }[],
    path: AudienceIssue['path'],
  ) => {
    if (!rows.some((row) => row.id === id)) add('unknownReference', path);
  };
  function prod(ref: ProdRef, path: AudienceIssue['path']): void {
    if (ref.kind === 'id')
      reference(ref.id, catalog.productions, [...path, 'id']);
    if ('ensemble' in ref && ref.ensemble)
      reference(ref.ensemble, catalog.ensembles, [...path, 'ensemble']);
    if (
      (ref.kind === 'subject' || ref.kind === 'subjectPrevious') &&
      !opts.subjectAllowed
    )
      add('subjectRefOutsideRule', path);
  }
  function season(ref: SeasonRef, path: AudienceIssue['path']): void {
    if (ref.kind === 'id') reference(ref.id, catalog.seasons, [...path, 'id']);
    if (ref.kind === 'subject' && !opts.subjectAllowed)
      add('subjectRefOutsideRule', path);
  }
  function range(ref: Range, path: AudienceIssue['path']): void {
    if (ref.kind === 'season') season(ref.season, [...path, 'season']);
    if (ref.kind === 'productionDates')
      prod(ref.production, [...path, 'production']);
  }
  function time(at: TimeRef | undefined, path: AudienceIssue['path']): void {
    if (at?.kind === 'during') range(at.range, [...path, 'range']);
  }
  let nodes = 0;
  function walk(
    node: Expr,
    path: AudienceIssue['path'],
    history: boolean,
    fact: boolean,
    chain: ReadonlySet<string>,
  ): void {
    if (++nodes > AUDIENCE_LIMITS.maxExpandedNodes) {
      if (nodes === AUDIENCE_LIMITS.maxExpandedNodes + 1) add('tooLarge', path);
      return;
    }
    if ('at' in node) time(node.at, [...path, 'at']);
    switch (node.kind) {
      case 'and':
      case 'or':
        node.of.forEach((child, index) => {
          walk(child, [...path, 'of', index], history, fact, chain);
        });
        break;
      case 'not':
        walk(node.of, [...path, 'of'], history, fact, chain);
        break;
      case 'performed':
        range(node.within, [...path, 'within']);
        if (node.where) walk(node.where, [...path, 'where'], true, fact, chain);
        break;
      case 'inSection':
        reference(node.section, catalog.sections, [...path, 'section']);
        break;
      case 'holdsPosition':
        reference(node.position, catalog.positions, [...path, 'position']);
        break;
      case 'inGroup': {
        reference(node.group, catalog.groups, [...path, 'group']);
        const group = catalog.groups.find((g) => g.id === node.group);
        if (group?.kind !== 'expression') break;
        if (!group.expression) {
          add('invalidShape', path);
          break;
        }
        const at = node.at ?? { kind: history ? 'atFact' : 'now' };
        const atFact = at.kind === 'atFact' || (at.kind === 'now' && fact);
        if (at.kind === 'during') add('expressionGroupDuring', path);
        if (atFact) {
          const features = groupFeatures(group.expression.root, catalog);
          if (features.relative) add('relativeRefAtFact', path);
          if (features.history) add('nestedHistory', path);
          if (features.tooLarge) add('tooLarge', path);
        }
        if (!chain.has(node.group)) {
          const result = parseAudienceExpression(group.expression);
          if (!result.ok) add('invalidShape', path);
          else
            walk(
              result.value.root,
              path,
              false,
              atFact,
              new Set([...chain, node.group]),
            );
        }
        break;
      }
      case 'roster':
        prod(node.production, [...path, 'production']);
        if ('stateDef' in node.state)
          reference(node.state.stateDef, catalog.rosterStateDefs, [
            ...path,
            'state',
            'stateDef',
          ]);
        break;
      case 'rsvp':
      case 'notResponded':
        if ('event' in node.target)
          reference(node.target.event, catalog.events, [
            ...path,
            'target',
            'event',
          ]);
        else prod(node.target.production, [...path, 'target', 'production']);
        break;
      case 'attended':
        reference(node.event, catalog.events, [...path, 'event']);
        if ('valueDefs' in node.values)
          node.values.valueDefs.forEach((id, i) => {
            reference(id, catalog.attendanceValueDefs, [
              ...path,
              'values',
              'valueDefs',
              i,
            ]);
          });
        break;
      case 'attendanceScore':
        if (node.scope.kind === 'production')
          prod(node.scope.production, [...path, 'scope', 'production']);
        else range(node.scope, [...path, 'scope']);
        break;
      case 'auditionStage':
        if (node.season) season(node.season, [...path, 'season']);
        break;
      case 'customField': {
        reference(node.field, catalog.customFields, [...path, 'field']);
        const field = catalog.customFields.find((f) => f.id === node.field);
        if (field)
          customIssues(field, node.test).forEach((code) =>
            add(code, [...path, 'test']),
          );
        break;
      }
    }
  }
  walk(parsed.value.root, ['root'], false, false, new Set());
  return issues;
}
