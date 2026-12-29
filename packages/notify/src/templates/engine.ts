import type {
  TemplateIssue,
  TemplateIssueCode,
  RenderedPreview,
} from '@tactus/domain';
import { Temporal } from '@tactus/clock';
import { AppError } from '@tactus/observability';
import { IntlMessageFormat } from 'intl-messageformat';
import {
  CaptureTag,
  Context,
  Drop,
  ForTag,
  Liquid,
  LiquidError,
  TypeGuards,
  UndefinedVariableError,
  evalToken,
  toValue,
  type Emitter,
  type Template,
} from 'liquidjs';
import MarkdownIt, { type StateBlock, type StateInline } from 'markdown-it';
import en from '../messages/en.json' with { type: 'json' };
import { project, type MergeFieldCatalog } from './catalogs/define.ts';
import { parsePart, PARSE_LIMIT } from './validate.ts';

export type { TemplateIssue, TemplateIssueCode };
export type TemplateMode = 'markdown' | 'system';
export interface TemplateSource {
  subject: string;
  body: string;
}
export interface SystemTemplateSource {
  subject: string;
  text: string;
  html: string;
}
export type RenderedMessage = RenderedPreview;

interface Options {
  locale: string;
  timeZone: string;
}
interface RenderOptions extends Options {
  escape: 'plain' | 'markdown' | 'html';
}

export class TemplateRenderError extends AppError<'Template rendering failed'> {
  readonly code: TemplateIssueCode;
  readonly issue: TemplateIssue;
  constructor(
    code: TemplateIssueCode,
    part: TemplateIssue['part'] = 'body',
    [line = 1, column = 1]: number[] = [],
  ) {
    super('Template rendering failed', { details: { code } });
    this.code = code;
    this.issue = { code, part, line, column };
  }
}

function escapeMarkdown(input: string): string {
  return input
    .replace(/[\r\n\u2028\u2029]/gu, ' ')
    .replace(/[\\`*_{}[\]()#+\-.!|<>&=~]/gu, '\\$&');
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Only the loader projection creates these. Liquid keeps a Drop through
// assignments, list lookups and loops, and unwraps it for string operations.
// A literal string cannot gain provenance from an unexecuted branch.
class CatalogInstant extends Drop {
  readonly #iso: string;
  constructor(iso: string) {
    super();
    this.#iso = iso;
  }
  // LiquidJS reads size directly on a Drop without unwrapping it.
  get size(): number {
    return this.#iso.length;
  }
  override valueOf(): string {
    return this.#iso;
  }
  override toString(): string {
    return this.#iso;
  }
}

function scalarText(input: unknown): string {
  // Unwrap Liquid Drops (including nil, blank, empty and catalog instants)
  // only for text. The result must still be a scalar.
  const value: unknown = toValue(input);
  if (value == null) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  )
    return String(value);
  throw new TemplateRenderError('unknown_field');
}

// Liquid concatenates scalar lists without separators for text filters.
// Count those units without allocating a second copy of the joined string.
function textLength(value: unknown): number {
  if (!Array.isArray(value)) return scalarText(value).length;
  let length = 0;
  for (const item of value) length += textLength(item);
  return length;
}

function charge(context: Context, text: string): string {
  context.memoryLimit.use(text.length);
  context.renderLimit.check();
  return text;
}

// Output and expanding filters must be bounded even when their result is
// assigned and never printed. Check the deadline and account for each chunk
// before joining it, keeping surrogate pairs intact for encodeURIComponent.
function transformText(
  context: Context,
  value: unknown,
  transform?: (text: string) => string,
): string {
  context.renderLimit.check();
  let output = '';
  if (Array.isArray(value)) {
    for (const item of value) output += transformText(context, item, transform);
    return output;
  }
  const text = scalarText(value);
  if (!transform) return charge(context, text);
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 4096, text.length);
    if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end++;
    output += charge(context, transform(text.slice(start, end)));
    start = end;
  }
  return output;
}

// Liquid splits a single space on runs of ASCII whitespace. Scan once,
// without searching for a trailing whitespace suffix from every position.
function split(
  this: { context: Context },
  value: unknown,
  delimiter?: unknown,
): string[] {
  const ctx = this.context;
  const text = transformText(ctx, value);
  const separator = transformText(ctx, delimiter);
  if (separator !== ' ') {
    // Empty separators split by code point. Other separators are literal,
    // and Liquid drops trailing empty results while keeping interior ones.
    const pieces = separator === '' ? Array.from(text) : text.split(separator);
    ctx.memoryLimit.use(pieces.length);
    while (pieces.at(-1) === '') {
      if (pieces.length % 4096 === 0) ctx.renderLimit.check();
      pieces.pop();
    }
    ctx.renderLimit.check();
    return pieces;
  }
  const words: string[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i % 4096 === 0) ctx.renderLimit.check();
    const code = text.charCodeAt(i);
    if (i === text.length || code === 32 || (code >= 9 && code <= 13)) {
      if (i > start) {
        ctx.memoryLimit.use(1);
        words.push(text.slice(start, i));
      }
      start = i + 1;
    }
  }
  ctx.renderLimit.check();
  return words;
}

// LiquidJS disables strictVariables for map and keyed sort. Check every
// projected item before delegating, even when sort has no pairs to compare.
// Keep Liquid's ordering, Drop values and allocation accounting intact.
function requireItemFields(
  context: Context,
  value: unknown,
  property: unknown,
): void {
  if (!Array.isArray(value) || typeof property !== 'string')
    throw new TemplateRenderError('unknown_field');
  const path = property.split('.');
  for (const item of value) {
    context.renderLimit.check();
    let field: unknown = item;
    for (const key of path) {
      if (
        typeof field !== 'object' ||
        field === null ||
        !Object.hasOwn(field, key)
      )
        throw new TemplateRenderError('unknown_field');
      field = (field as Record<string, unknown>)[key];
    }
  }
}

function outputEscape(this: { context: Context }, value: unknown): string {
  const { escape } = this.context.getRegister<RenderOptions>('options');
  return transformText(
    this.context,
    value,
    escape === 'markdown'
      ? escapeMarkdown
      : escape === 'html'
        ? escapeHtml
        : undefined,
  );
}

// Capture builds a plain string. Only its eventual output has a destination
// context. Keep this setting per render and restore it even for nested captures.
class PlainCapture extends CaptureTag {
  override *render(ctx: Context): Generator<unknown, void, string> {
    const options = ctx.getRegister<RenderOptions>('options');
    ctx.setRegister('options', { ...options, escape: 'plain' });
    try {
      yield* super.render(ctx);
    } finally {
      ctx.setRegister('options', options);
    }
  }
}

// Liquid copies the list once per modifier, in this order, before the body
// can break. Reserve each copy in advance. A literal slice can narrow the
// bound, while dynamic counts (including offset:continue) may copy it all.
class MeteredFor extends ForTag {
  readonly #modifiers = ['offset', 'limit', 'reversed'].filter((name) =>
    Object.hasOwn(this.hash.hash, name),
  );

  override *render(
    ctx: Context,
    emitter: Emitter,
  ): ReturnType<ForTag['render']> {
    if (this.#modifiers.length) {
      // Validation restricts collections to list lookups, so this read is
      // side-effect free. Leave scope, continuation and iteration to Liquid.
      const list: unknown = yield evalToken(this.collection, ctx);
      if (Array.isArray(list)) {
        let size = list.length;
        for (const name of this.#modifiers) {
          const token = this.hash.hash[name];
          if (token && TypeGuards.isNumberToken(token)) {
            const count = Math.max(0, Math.trunc(token.content));
            if (name === 'offset') size = Math.max(0, size - count);
            if (name === 'limit') size = Math.min(size, count);
          }
          ctx.memoryLimit.use(size);
        }
        ctx.renderLimit.check();
      }
    }
    return yield* super.render(ctx, emitter);
  }
}

function localeOf(locale: string): string {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([locale])[0] ?? 'en';
  } catch {
    return 'en';
  }
}

function dateLocal(
  this: { context: Context },
  value: unknown,
  style: unknown,
  zone?: unknown,
): string {
  const { locale, timeZone } =
    this.context.getRegister<RenderOptions>('options');
  const presets = {
    date: { dateStyle: 'long' },
    time: { timeStyle: 'short' },
    datetime: { dateStyle: 'long', timeStyle: 'short' },
    weekday_date: { dateStyle: 'full' },
  } as const;
  if (
    !(value instanceof CatalogInstant) ||
    typeof style !== 'string' ||
    !Object.hasOwn(presets, style) ||
    (zone !== undefined && typeof zone !== 'string')
  )
    throw new TemplateRenderError('syntax');
  return charge(
    this.context,
    Temporal.Instant.from(value.valueOf())
      .toZonedDateTimeISO(zone ?? timeZone)
      .toLocaleString(locale, presets[style as keyof typeof presets]),
  );
}

function translate(
  this: { context: Context },
  input: unknown,
  ...args: unknown[]
): string {
  const key = typeof args[0] === 'string' ? args.shift() : input;
  if (typeof key !== 'string' || !Object.hasOwn(en, key))
    throw new TemplateRenderError('syntax');
  const values: Record<string, string | number | boolean> = {};
  for (const arg of args) {
    if (!Array.isArray(arg) || typeof arg[0] !== 'string')
      throw new TemplateRenderError('syntax');
    const value: unknown =
      arg[1] instanceof CatalogInstant ? arg[1].valueOf() : arg[1];
    if (
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    )
      throw new TemplateRenderError('syntax');
    values[arg[0]] = value;
  }
  const { locale } = this.context.getRegister<RenderOptions>('options');
  return charge(
    this.context,
    formatMessage(key as keyof typeof en, locale, values),
  );
}

export function formatMessage(
  key: keyof typeof en,
  locale: string,
  values: Record<string, string | number | boolean>,
): string {
  const result = new IntlMessageFormat(en[key], localeOf(locale)).format(
    values,
  );
  if (typeof result !== 'string') throw new TemplateRenderError('syntax');
  return result;
}

function forbidden(): never {
  throw new Error('Forbidden template tag');
}

function engine(mode: TemplateMode) {
  const liquid = new Liquid({
    strictVariables: true,
    strictFilters: true,
    ownPropertyOnly: true,
    jsTruthy: false,
    globals: {},
    dynamicPartials: false,
    relativeReference: false,
    fs: {
      exists: forbidden,
      existsSync: forbidden,
      readFile: forbidden,
      readFileSync: forbidden,
      resolve: forbidden,
    },
    parseLimit: PARSE_LIMIT,
    renderLimit: 100,
    memoryLimit: 1_000_000,
    outputEscape,
  });
  const tags = new Set([
    'if',
    'elsif',
    'else',
    'unless',
    'case',
    'when',
    'for',
    'break',
    'continue',
    'assign',
    'capture',
    'comment',
    'echo',
    'liquid',
  ]);
  for (const name of Object.keys(liquid.tags))
    if (!tags.has(name))
      liquid.registerTag(name, { parse: forbidden, render: forbidden });
  liquid.registerTag('capture', PlainCapture);
  liquid.registerTag('for', MeteredFor);
  const filters = new Set([
    'append',
    'prepend',
    'capitalize',
    'downcase',
    'upcase',
    'strip',
    'lstrip',
    'rstrip',
    'truncate',
    'truncatewords',
    'replace',
    'remove',
    'join',
    'first',
    'last',
    'size',
    'sort',
    'map',
    'where',
    'default',
    'plus',
    'minus',
    'times',
    'divided_by',
    'modulo',
    'round',
  ]);
  for (const [name, filter] of Object.entries(liquid.filters)) {
    if (!filters.has(name)) liquid.unregisterFilter(name);
    else if (
      name === 'upcase' ||
      name === 'downcase' ||
      name === 'capitalize'
    ) {
      // Liquid charges input length. Keep its whole-string Unicode casing
      // and account for any expansion, including in unused assignments.
      const apply = typeof filter === 'function' ? filter : filter.handler;
      liquid.registerFilter(name, function (value: unknown) {
        const result: unknown = apply.call(this, value);
        if (typeof result !== 'string') throw new TemplateRenderError('syntax');
        const growth = result.length - textLength(value);
        if (growth > 0) this.context.memoryLimit.use(growth);
        this.context.renderLimit.check();
        return result;
      });
    } else if (name === 'replace') {
      const apply = typeof filter === 'function' ? filter : filter.handler;
      liquid.registerFilter(
        name,
        function (
          value: unknown,
          pattern?: unknown,
          replacement?: unknown,
        ): unknown {
          const ctx = this.context;
          // Liquid joins list arguments even if the pattern never matches.
          const stringify = (item: unknown) => {
            if (!Array.isArray(item)) return scalarText(item);
            ctx.memoryLimit.use(item.length);
            return transformText(ctx, item);
          };
          const text = stringify(value);
          // Liquid charges the joined result after splitting. Reserve at most
          // one slot per input code unit plus both ends for an empty pattern.
          ctx.memoryLimit.use(text.length + 2);
          ctx.renderLimit.check();
          return apply.call(
            this,
            text,
            stringify(pattern),
            stringify(replacement),
          );
        },
      );
    } else if (name === 'map' || name === 'sort') {
      const apply = typeof filter === 'function' ? filter : filter.handler;
      liquid.registerFilter(
        name,
        function (value: unknown, property?: unknown): unknown {
          if (name === 'map' || property !== undefined)
            requireItemFields(this.context, value, property);
          return apply.call(this, value, property);
        },
      );
    } else if (name === 'default') {
      // LiquidJS unboxes the primary Drop before checking emptiness. Keep
      // a selected instant intact so date_local can verify its provenance.
      const select = typeof filter === 'function' ? filter : filter.handler;
      liquid.registerFilter(
        name,
        function (value: unknown, ...args: unknown[]): unknown {
          if (value instanceof CatalogInstant && value.valueOf() !== '')
            return value;
          return select.call(this, value, ...args);
        },
      );
    } else if (typeof filter !== 'function' && filter.raw)
      liquid.registerFilter(name, filter.handler);
  }
  liquid.registerFilter('split', split);
  // LiquidJS's url_encode does not meter allocations, and its escape meters
  // the unescaped input only. Preserve their respective encoding conventions.
  liquid.registerFilter('url_encode', function (value: unknown) {
    return transformText(this.context, value, (text) =>
      encodeURIComponent(text).replaceAll('%20', '+'),
    );
  });
  liquid.registerFilter('escape', function (value: unknown) {
    return transformText(this.context, value, (text) =>
      escapeHtml(text).replaceAll('&quot;', '&#34;'),
    );
  });
  // Liquid's built-in raw skips outputEscape. Preserve the spelling as a safe identity.
  liquid.registerFilter('raw', (value: unknown) => value);
  liquid.registerFilter('date_local', dateLocal);
  if (mode === 'system') liquid.registerFilter('t', translate);
  return liquid;
}

const markdown = engine('markdown');
const system = engine('system');
const compiled = Symbol('compiled');
export interface CompiledTemplate {
  readonly mode: TemplateMode;
  readonly requiredLists?: ReadonlySet<string>;
  readonly catalog: MergeFieldCatalog;
  readonly [compiled]: {
    subject: Template[];
    text: Template[];
    html?: Template[];
  };
}

export function compileTemplate(
  source: TemplateSource,
  catalog: MergeFieldCatalog,
): CompiledTemplate | { issues: TemplateIssue[] } {
  const issues: TemplateIssue[] = [];
  const requiredLists = new Set<string>();
  const subject = parsePart(
    markdown,
    source.subject,
    catalog,
    'subject',
    issues,
    requiredLists,
  );
  const text = parsePart(
    markdown,
    source.body,
    catalog,
    'body',
    issues,
    requiredLists,
  );
  return issues.length
    ? { issues }
    : {
        mode: 'markdown',
        catalog,
        requiredLists,
        [compiled]: { subject, text },
      };
}

export function compileSystemTemplate(
  source: SystemTemplateSource,
  catalog: MergeFieldCatalog,
): CompiledTemplate {
  const issues: TemplateIssue[] = [];
  const subject = parsePart(system, source.subject, catalog, 'subject', issues);
  const text = parsePart(system, source.text, catalog, 'body', issues);
  const html = parsePart(system, source.html, catalog, 'body', issues);
  if (issues[0]) throw new TemplateRenderError(issues[0].code);
  return { mode: 'system', catalog, [compiled]: { subject, text, html } };
}

// Liquid escapes can produce text PostgreSQL cannot store. Reject it during
// rendering so a bad template fails in planning, before the notification commit.
function checkedOutput(output: string): string {
  if (output.includes('\u0000') || !output.isWellFormed())
    throw new TemplateRenderError('syntax');
  return output;
}

function renderMarkdown(context: Context, text: string) {
  const md = new MarkdownIt('commonmark', {
    html: false,
    linkify: false,
    typographer: false,
  });
  md.validateLink = (url) => /^(?:https?:|mailto:)/i.test(url);

  // The block parser builds five index arrays over normalized lines before
  // emitting any tokens. Account for these even for blank lines.
  md.core.ruler.before('block', 'line_budget', ({ src }) => {
    for (let i = src.indexOf('\n'); i !== -1; i = src.indexOf('\n', i + 1))
      context.memoryLimit.use(5);
    context.renderLimit.check();
  });

  // A short list item can allocate several tokens, and one run of emphasis
  // markers can emit many at once. Meter them as they are created, before
  // post-processing or HTML serialization. Each token has 13 fields plus
  // slots in the parser's token and metadata arrays.
  function chargeToken() {
    context.memoryLimit.use(16);
    context.renderLimit.check();
  }
  md.block.State = class extends MarkdownIt.StateBlock {
    override push(...args: Parameters<StateBlock['push']>) {
      chargeToken();
      return super.push(...args);
    }
  };
  md.inline.State = class extends MarkdownIt.StateInline {
    override push(...args: Parameters<StateInline['push']>) {
      chargeToken();
      return super.push(...args);
    }
    override pushPending() {
      chargeToken();
      return super.pushPending();
    }
  };
  md.core.ruler.push('before_html', () => {
    context.renderLimit.check();
  });
  return charge(context, checkedOutput(md.render(text)));
}

export async function renderTemplate(
  t: CompiledTemplate,
  data: unknown,
  opts: Options,
): Promise<RenderedMessage> {
  let part: TemplateIssue['part'] = 'subject';
  try {
    const liquid = t.mode === 'markdown' ? markdown : system;
    const scope = project(
      t.catalog.fields,
      data,
      (iso) => new CatalogInstant(iso),
    );
    const locale = localeOf(opts.locale);
    const render = async (
      templates: Template[],
      escape: RenderOptions['escape'],
    ) => {
      const context = new Context(scope, liquid.options, {}, { liquid });
      context.setRegister('options', {
        locale,
        timeZone: opts.timeZone,
        escape,
      });
      const output = checkedOutput(
        String(await liquid.render(templates, context)),
      );
      context.renderLimit.check();
      return { output, context };
    };
    const parts = t[compiled];
    const header = await render(parts.subject, 'plain');
    const subject =
      header.output
        .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
        .trim()
        .match(/^.{0,200}/u)?.[0] ?? '';
    header.context.renderLimit.check();
    part = 'body';
    const { output: text, context } = await render(
      parts.text,
      t.mode === 'markdown' ? 'markdown' : 'plain',
    );
    const html = parts.html
      ? (await render(parts.html, 'html')).output
      : renderMarkdown(context, text);
    return { subject, text, html };
  } catch (error) {
    // Liquid errors include the template and may include member data. Never attach a cause.
    const position =
      error instanceof LiquidError ? error.token.getPosition() : undefined;
    if (error instanceof UndefinedVariableError)
      throw new TemplateRenderError('unknown_field', part, position);
    const cause = error instanceof LiquidError ? error.originalError : error;
    if (cause instanceof TemplateRenderError)
      throw new TemplateRenderError(cause.code, part, position);
    if (cause instanceof Error && cause.message.endsWith('limit exceeded'))
      throw new TemplateRenderError('too_large', part, position);
    throw new TemplateRenderError('syntax', part, position);
  }
}
