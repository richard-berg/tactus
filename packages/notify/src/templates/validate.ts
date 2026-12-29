import { isDeepStrictEqual } from 'node:util';
import type { TemplateIssue, TemplateIssueCode } from '@tactus/domain';
import {
  BreakTag,
  CaseTag,
  ContinueTag,
  EchoTag,
  ForTag,
  IfTag,
  Output,
  LiquidError,
  TypeGuards,
  UnlessTag,
  Value,
  evalQuotedToken,
  toValueSync,
  type Liquid,
  type Template,
  type Token,
} from 'liquidjs';
import type { MergeField, MergeFieldCatalog } from './catalogs/index.ts';

interface Shape {
  properties?: Map<string, Shape>;
  item?: Shape;
  skipPath?: string;
  // Strict record lookups either succeed with a record or fail before
  // default runs. In contrast, first/last can return a missing item.
  presence?: 'present' | 'empty' | 'nil' | 'false' | 'maybe';
  mixedRecord?: boolean;
}

// Liquid stores assign/capture bindings in ctx.bottom(). Only loop
// iterators and forloop shadow those bindings in a nested scope.
interface Scope {
  bottom: Shape;
  locals: Shape;
  loopExits?: { breaks: Shape[]; continues: Shape[] };
}

function shape(fields: readonly MergeField[]): Shape {
  const root: Shape = {};
  for (const field of fields) {
    let node = root;
    for (const part of field.path.split('.')) {
      node.properties ??= new Map();
      const child: Shape = node.properties.get(part) ?? {};
      node.properties.set(part, child);
      node = child;
    }
    if (field.item) node.item = shape(field.item);
    if (field.skipRecipientIfEmpty) node.skipPath = field.path;
  }
  return root;
}

function lookup(
  root: Shape,
  path: (string | number)[],
  requiredLists: Set<string> | undefined,
): Shape | undefined {
  let node: Shape | undefined = root;
  for (const key of path) {
    if (!node) return undefined;
    if (node.skipPath) requiredLists?.add(node.skipPath);
    node = typeof key === 'number' ? node.item : node.properties?.get(key);
  }
  if (node?.skipPath) requiredLists?.add(node.skipPath);
  return node;
}

// A list of scalars (e.g. map: 'title') can be printed. A namespace or a
// list containing records requires a field selection or a reduction first.
function containsObject(shape: Shape): boolean {
  return (
    !!shape.properties ||
    !!shape.mixedRecord ||
    (!!shape.item && containsObject(shape.item))
  );
}

function presence(value: Shape) {
  return value.presence ?? (value.properties ? 'present' : 'maybe');
}

// When either branch can win, only expose fields available on both. Keep
// object output forbidden even when the two branches have different kinds.
function sharedShape(a: Shape, b: Shape): Shape {
  if (a === b) return a;
  const state = presence(a) === presence(b) ? presence(a) : 'maybe';
  if (a.properties && b.properties) {
    const properties = new Map<string, Shape>();
    for (const [key, child] of a.properties) {
      const other = b.properties.get(key);
      if (other) properties.set(key, sharedShape(child, other));
    }
    return { properties, presence: state };
  }
  if (a.item && b.item)
    return { item: sharedShape(a.item, b.item), presence: state };
  return {
    mixedRecord: containsObject(a) || containsObject(b),
    presence: state,
  };
}

function defaultShape(
  value: Shape,
  fallback: Shape,
  allowFalse: boolean | undefined,
): Shape {
  switch (presence(value)) {
    case 'present':
      return value;
    case 'nil':
    case 'empty':
      return fallback;
    case 'false':
      if (allowFalse !== undefined) return allowFalse ? value : fallback;
      return sharedShape(value, fallback);
    case 'maybe':
      // With allow_false a retained value may itself be false, so a
      // subsequent default can still select a different fallback.
      return sharedShape(
        allowFalse === false ? { ...value, presence: 'present' } : value,
        fallback,
      );
  }
}

// Numeric results always win over a fallback, including zero.
const numericFilters = new Set([
  'size',
  'plus',
  'minus',
  'times',
  'divided_by',
  'modulo',
  'round',
]);

type CaseKey = string | number | boolean | null;

function caseKey(token?: Token): CaseKey | undefined {
  if (!token) return;
  if (TypeGuards.isQuotedToken(token)) return evalQuotedToken(token);
  if (TypeGuards.isNumberToken(token)) return token.content;
  if (TypeGuards.isLiteralToken(token)) {
    if (typeof token.content === 'boolean') return token.content;
    if (token.literal === 'nil' || token.literal === 'null') return null;
  }
  // blank and empty use Liquid's comparison rules and can match multiple keys.
}

export const PARSE_LIMIT = 20_000;

export function parsePart(
  liquid: Liquid,
  source: string,
  catalog: MergeFieldCatalog,
  part: TemplateIssue['part'],
  issues: TemplateIssue[],
  requiredLists?: Set<string>,
): Template[] {
  function issue(code: TemplateIssueCode, token?: Token, path?: string) {
    const [line = 1, column = 1] = token?.getPosition() ?? [];
    issues.push({
      code,
      part,
      line,
      column,
      ...(path && /^[\w.-]+$/.test(path) ? { path } : {}),
    });
  }

  // Inspect Liquid's static-analysis arguments directly. globalVariableSegmentsSync()
  // drops local aliases and loop variables, and flattens a dynamic root like [key].
  function inspect(token: Token, scope: Scope): Shape {
    if (TypeGuards.isRangeToken(token)) {
      inspect(token.lhs, scope);
      inspect(token.rhs, scope);
    }
    if (TypeGuards.isQuotedToken(token))
      return { presence: evalQuotedToken(token) ? 'present' : 'empty' };
    if (TypeGuards.isNumberToken(token)) return { presence: 'present' };
    if (TypeGuards.isLiteralToken(token)) {
      if (token.content === true) return { presence: 'present' };
      if (token.content === false) return { presence: 'false' };
      return {
        presence: ['nil', 'null'].includes(token.literal) ? 'nil' : 'empty',
      };
    }
    if (!TypeGuards.isPropertyAccessToken(token)) return {};
    const path = token.literalPath;
    if (
      !path ||
      path.some((key) => typeof key !== 'string' && typeof key !== 'number')
    ) {
      issue('dynamic_access', token, token.props[0]?.getText());
      return {};
    }
    const root = path[0];
    const local =
      typeof root === 'string' && scope.locals.properties?.has(root);
    const result = lookup(
      local ? scope.locals : scope.bottom,
      path,
      requiredLists,
    );
    if (!result) issue('unknown_field', token, path.join('.'));
    return result ?? {};
  }

  function expression(value: Value, scope: Scope, node: Template): Shape {
    const types = value.initial.postfix.map((token) => inspect(token, scope));
    let result: Shape = types.length === 1 ? (types[0] ?? {}) : {};
    const objectIssue = (token = value.initial.postfix[0]) => {
      const path =
        token && TypeGuards.isPropertyAccessToken(token)
          ? token.literalPath?.join('.')
          : undefined;
      issue('unknown_field', token, path);
    };
    // Liquid appends outputEscape to Output expressions. Echo invokes it
    // separately. Validate the value *before* the implicit output filter.
    const filters =
      node instanceof Output ? value.filters.slice(0, -1) : value.filters;
    for (const filter of filters) {
      let firstArg: Shape | undefined;
      let allowFalse: boolean | undefined = false;
      for (const arg of filter.args) {
        const token = Array.isArray(arg) ? arg[1] : arg;
        if (token) {
          const argument = inspect(token, scope);
          // Liquid passes named arguments as [key, value] tuples.
          firstArg ??= Array.isArray(arg)
            ? {
                item: sharedShape({ presence: 'present' }, argument),
                presence: 'present',
              }
            : argument;
          if (Array.isArray(arg) && arg[0] === 'allow_false') {
            allowFalse =
              TypeGuards.isLiteralToken(token) &&
              typeof token.content === 'boolean'
                ? token.content
                : undefined;
          }
          // default can return its argument as an alias. Property filters
          // check their keys below, and where compares its second argument.
          // Scalar arguments must never stringify a record or list of records.
          if (
            containsObject(argument) &&
            !['default', 'map', 'sort', 'where'].includes(filter.name)
          )
            objectIssue(token);
        }
      }
      // A property filter is another path read, even though its key is a string.
      if (['sort', 'where', 'map'].includes(filter.name)) {
        const key = filter.args[0];
        if (key && !Array.isArray(key) && TypeGuards.isQuotedToken(key)) {
          const path = evalQuotedToken(key);
          const field =
            result.item && lookup(result.item, path.split('.'), requiredLists);
          if (!field) issue('unknown_field', key, path);
          if (filter.name === 'map')
            result = { item: field ?? {}, presence: presence(result) };
          if (filter.name === 'where')
            result = { ...result, presence: 'maybe' };
        } else if (key || filter.name !== 'sort') {
          issue('dynamic_access', value.initial.postfix[0]);
        } else if (!result.item && !result.mixedRecord) {
          // sort wraps any non-list value except nil, even false or ''.
          const state = presence(result);
          result = {
            item: result,
            presence:
              state === 'nil'
                ? 'empty'
                : state === 'maybe'
                  ? 'maybe'
                  : 'present',
          };
        }
      } else if (filter.name === 'first' || filter.name === 'last') {
        if (
          result.properties ||
          presence(result) === 'empty' ||
          presence(result) === 'nil'
        ) {
          result = { presence: result.item ? 'nil' : 'empty' };
        } else if (result.item) {
          result =
            presence(result) === 'present'
              ? result.item
              : { ...result.item, presence: 'maybe' };
        } else if (!result.mixedRecord) {
          result = {};
        }
      } else if (filter.name === 'default') {
        result = defaultShape(
          result,
          firstArg ?? { presence: 'nil' },
          allowFalse,
        );
      } else if (filter.name !== 'raw') {
        // Scalar string filters either coerce records to [object Object]
        // or return them unchanged (e.g. truncate on short input).
        if (containsObject(result) && !['size', 't'].includes(filter.name))
          objectIssue();
        if (filter.name === 'split') {
          result = {
            item: {},
            presence: presence(result) === 'empty' ? 'empty' : 'maybe',
          };
        } else {
          result = numericFilters.has(filter.name)
            ? { presence: 'present' }
            : {};
        }
      }
    }
    if (
      (node instanceof Output || node instanceof EchoTag) &&
      containsObject(result)
    )
      objectIssue();
    return result;
  }

  // Each matching when runs, including repeated labels. Track one state
  // per literal target. A dynamic when may also match a previous clause,
  // so join the possible states instead of enumerating combinations.
  function visitCase(node: CaseTag, scope: Scope): Shape[] {
    expression(node.value, scope, node);
    const tokens = node.value.initial.postfix;
    const target =
      !node.value.filters.length && tokens.length === 1
        ? caseKey(tokens[0])
        : undefined;
    const paths = new Map<CaseKey, Shape | undefined>();
    let unmatched = scope.bottom;
    const state = (key: CaseKey) =>
      paths.has(key) ? paths.get(key) : unmatched;
    const outcomes: Shape[] = [];
    let certain = false;
    for (const branch of node.branches) {
      const labels = branch.values.map(caseKey);
      const keys = labels.filter((key) => key !== undefined);
      const dynamic = labels.includes(undefined);
      const matches = target !== undefined && keys.includes(target);
      certain ||= matches;
      const possible =
        target !== undefined && (matches || dynamic)
          ? [state(target)]
          : dynamic
            ? [unmatched, ...paths.values()]
            : keys.map(state);
      const inputs = possible.filter((shape) => shape !== undefined);
      const incoming = {
        ...scope,
        bottom: inputs.length ? inputs.reduce(sharedShape) : scope.bottom,
      };
      if (!inputs.length || (target !== undefined && !matches && !dynamic))
        delete incoming.loopExits;
      for (const token of branch.values) inspect(token, incoming);
      const end = visit(branch.templates, incoming);
      const result = inputs.length ? end : undefined;
      if (dynamic && !matches && result) {
        if (target !== undefined) {
          paths.set(target, sharedShape(incoming.bottom, result));
        } else {
          // A data-dependent match can affect every existing path.
          for (const path of paths.values()) if (path) outcomes.push(path);
          outcomes.push(result);
          unmatched = sharedShape(incoming.bottom, result);
          paths.clear();
        }
      }
      for (const key of keys) paths.set(key, result);
    }
    const fallback = { ...scope };
    if (certain) delete fallback.loopExits;
    const otherwise = visit(node.elseTemplates, fallback);
    if (otherwise && !certain) outcomes.push(otherwise);
    const ends = target === undefined ? paths.values() : [paths.get(target)];
    for (const end of ends) if (end) outcomes.push(end);
    return outcomes;
  }

  // Revisit the whole tree only when an iteration changes a binding seen
  // on entry. A shared work budget bounds deeply nested loops and chains
  // of aliases, without recursively expanding nested iterations.
  const loopHeads = new Map<ForTag, Shape>();
  const analysis = { changed: true, firstPass: true, remaining: PARSE_LIMIT };
  const exhausted = new Error('Template analysis limit exceeded');

  function visit(nodes: Template[], incoming: Scope): Shape | undefined {
    // Assignments replace top-level bindings, so sibling branches can
    // share nested catalog shapes but must have separate binding maps.
    const scope: Scope = {
      ...incoming,
      bottom: { properties: new Map(incoming.bottom.properties) },
    };
    let fallsThrough = true;
    for (const node of nodes) {
      if (--analysis.remaining < 0) throw exhausted;
      let value: Shape | undefined;
      // LiquidJS yields undefined for flags like reversed, despite its types.
      const args: Iterable<Value | Token | undefined> =
        node instanceof CaseTag ? [] : (node.arguments?.() ?? []);
      for (const arg of args) {
        if (arg === undefined) continue;
        // Liquid supplies the previous loop position for offset:continue.
        // Keep every other argument and property read in the normal scope.
        if (
          node instanceof ForTag &&
          arg === node.hash.hash.offset &&
          arg.getText() === 'continue'
        )
          continue;
        const type =
          arg instanceof Value
            ? expression(arg, scope, node)
            : inspect(arg, scope);
        value ??= type;
      }
      let outcomes: Shape[] | undefined;
      if (node instanceof CaseTag) {
        outcomes = visitCase(node, scope);
      } else if (node instanceof IfTag || node instanceof UnlessTag) {
        outcomes = [];
        for (const branch of node.branches) {
          const end = visit(branch.templates, scope);
          if (end) outcomes.push(end);
        }
        // An omitted else leaves the incoming bindings unchanged.
        const otherwise = visit(node.elseTemplates ?? [], scope);
        if (otherwise) outcomes.push(otherwise);
      } else if (node instanceof ForTag) {
        if (
          Object.hasOwn(Object.prototype, node.variable) ||
          node.variable === 'prototype'
        )
          issue('unknown_field', node.token, node.variable);
        if (!value?.item) issue('unknown_field', node.collection);
        const locals = new Map(scope.locals.properties);
        locals.set(node.variable, value?.item ?? {});
        locals.set('forloop', {
          properties: new Map(
            [
              'index',
              'index0',
              'rindex',
              'rindex0',
              'first',
              'last',
              'length',
            ].map((name) => [name, {}]),
          ),
        });
        const previous = loopHeads.get(node);
        const entry = previous
          ? sharedShape(scope.bottom, previous)
          : scope.bottom;
        const exits: NonNullable<Scope['loopExits']> = {
          breaks: [],
          continues: [],
        };
        const body = visit(node.templates, {
          bottom: entry,
          locals: { properties: locals },
          loopExits: exits,
        });
        if (body) exits.continues.push(body);
        const limit = node.hash.hash.limit;
        const once =
          limit && TypeGuards.isNumberToken(limit) && limit.content <= 1;
        if (!once && exits.continues.length) {
          const next = exits.continues.reduce(sharedShape, entry);
          if (!isDeepStrictEqual(next, entry)) {
            loopHeads.set(node, next);
            analysis.changed = true;
          }
        }
        outcomes = [...exits.breaks, ...exits.continues];
        // Without an explicit else the renderer checks any skipped writes
        // when the collection is empty, as for post-loop aliases.
        if (node.elseTemplates.length) {
          const otherwise = visit(node.elseTemplates, scope);
          if (otherwise) outcomes.push(otherwise);
        }
      } else if (
        scope.loopExits &&
        (node instanceof BreakTag || node instanceof ContinueTag)
      ) {
        // An early exit can determine the final iteration's bindings but
        // cannot reach later reads within this iteration.
        const exits =
          node instanceof BreakTag
            ? scope.loopExits.breaks
            : scope.loopExits.continues;
        exits.push({ properties: new Map(scope.bottom.properties) });
        outcomes = [];
      } else if (node.children) {
        const end = visit(
          toValueSync<Template[]>(node.children(false, true)),
          scope,
        );
        outcomes = end ? [end] : [];
      }
      if (outcomes) {
        if (outcomes.length) scope.bottom = outcomes.reduce(sharedShape);
        else {
          // Continue validating source even when execution has left the block.
          fallsThrough = false;
          delete scope.loopExits;
        }
      }
      for (const local of (node as Template).localScope?.() ?? []) {
        if (
          Object.hasOwn(Object.prototype, local.content) ||
          local.content === 'prototype'
        )
          issue('unknown_field', local, local.content);
        scope.bottom.properties ??= new Map();
        scope.bottom.properties.set(local.content, value ?? {});
      }
      // Liquid charges filters and ranges, but its default emitter does not
      // charge static text inside loops and captures against memoryLimit.
      if (analysis.firstPass && TypeGuards.isHTMLToken(node.token)) {
        const size = node.token.size();
        const render = node.render.bind(node);
        node.render = (ctx, emitter): unknown => {
          ctx.memoryLimit.use(size);
          return render(ctx, emitter);
        };
      }
    }
    return fallsThrough ? scope.bottom : undefined;
  }

  if (source.length > PARSE_LIMIT) {
    issue('too_large');
    return [];
  }
  try {
    const templates = liquid.parse(source);
    const initial = { bottom: shape(catalog.fields), locals: {} };
    const before = issues.length;
    while (analysis.changed && issues.length === before) {
      analysis.changed = false;
      visit(templates, initial);
      analysis.firstPass = false;
    }
    return templates;
  } catch (error) {
    if (error === exhausted) issue('too_large');
    else if (error instanceof LiquidError) {
      const cause = error.originalError?.message ?? '';
      if (cause.startsWith('undefined filter: '))
        issue(
          'unknown_filter',
          error.token,
          cause.slice('undefined filter: '.length),
        );
      else if (
        cause === 'Forbidden template tag' ||
        /^tag "[^"]+" not found/.test(cause)
      )
        issue(
          'forbidden_tag',
          error.token,
          TypeGuards.isTagToken(error.token) ? error.token.name : undefined,
        );
      else issue('syntax', error.token);
    } else issue('syntax');
    return [];
  }
}
