import {
  EchoTag,
  ForTag,
  Output,
  LiquidError,
  TypeGuards,
  Value,
  evalQuotedToken,
  toValueSync,
  type Liquid,
  type Template,
  type Token,
} from 'liquidjs';
import type { MergeField, MergeFieldCatalog } from './catalogs/index.ts';

export type TemplateIssueCode =
  | 'syntax'
  | 'unknown_field'
  | 'dynamic_access'
  | 'forbidden_tag'
  | 'unknown_filter'
  | 'too_large'
  | 'catalog_version';
export interface TemplateIssue {
  code: TemplateIssueCode;
  part: 'subject' | 'body';
  line: number;
  column: number;
  path?: string;
}

interface Shape {
  properties?: Map<string, Shape>;
  item?: Shape;
  // Strict record lookups either succeed with a record or fail before
  // default runs. In contrast, first/last can return a missing item.
  presence?: 'present' | 'empty' | 'nil' | 'false' | 'maybe';
  mixedRecord?: boolean;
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
  }
  return root;
}

function lookup(root: Shape, path: (string | number)[]): Shape | undefined {
  let node: Shape | undefined = root;
  for (const key of path) {
    if (!node) return undefined;
    node = typeof key === 'number' ? node.item : node.properties?.get(key);
  }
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

export const PARSE_LIMIT = 20_000;

export function parsePart(
  liquid: Liquid,
  source: string,
  catalog: MergeFieldCatalog,
  part: TemplateIssue['part'],
  issues: TemplateIssue[],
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

  // Liquid stores assign and capture bindings in ctx.bottom(), including
  // reassignments inside loops. A loop's iterator and forloop temporarily
  // shadow those bindings. Strict rendering still rejects unexecuted writes.
  const bottom = shape(catalog.fields);

  // Inspect Liquid's static-analysis arguments directly. globalVariableSegmentsSync()
  // drops local aliases and loop variables, and flattens a dynamic root like [key].
  function inspect(token: Token, scope: Shape): Shape {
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
    const local = typeof root === 'string' && scope.properties?.has(root);
    const result = lookup(local ? scope : bottom, path);
    if (!result) issue('unknown_field', token, path.join('.'));
    return result ?? {};
  }

  function expression(value: Value, scope: Shape, node: Template): Shape {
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
          const field = result.item && lookup(result.item, path.split('.'));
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

  function visit(nodes: Template[], scope: Shape) {
    for (const node of nodes) {
      let value: Shape | undefined;
      for (const arg of node.arguments?.() ?? []) {
        const type =
          arg instanceof Value
            ? expression(arg, scope, node)
            : inspect(arg, scope);
        value ??= type;
      }
      if (node instanceof ForTag) {
        if (
          Object.hasOwn(Object.prototype, node.variable) ||
          node.variable === 'prototype'
        )
          issue('unknown_field', node.token, node.variable);
        if (!value?.item) issue('unknown_field', node.collection);
        const locals = new Map(scope.properties);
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
        visit(node.templates, { properties: locals });
        visit(node.elseTemplates, scope);
      } else if (node.children) {
        visit(toValueSync<Template[]>(node.children(false, true)), scope);
      }
      for (const local of (node as Template).localScope?.() ?? []) {
        if (
          Object.hasOwn(Object.prototype, local.content) ||
          local.content === 'prototype'
        )
          issue('unknown_field', local, local.content);
        bottom.properties ??= new Map();
        bottom.properties.set(local.content, value ?? {});
      }
      // Liquid charges filters and ranges, but its default emitter does not
      // charge static text inside loops and captures against memoryLimit.
      if (TypeGuards.isHTMLToken(node.token)) {
        const size = node.token.size();
        const render = node.render.bind(node);
        node.render = (ctx, emitter): unknown => {
          ctx.memoryLimit.use(size);
          return render(ctx, emitter);
        };
      }
    }
  }

  if (source.length > PARSE_LIMIT) {
    issue('too_large');
    return [];
  }
  try {
    const templates = liquid.parse(source);
    visit(templates, {});
    return templates;
  } catch (error) {
    if (error instanceof LiquidError) {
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
