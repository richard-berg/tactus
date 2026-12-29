// Redaction by data class (ADR-017, invariant 10). Every log field, binding, and error passes through
// redact() before it reaches a sink. It matches keys, not values, so callers must not interpolate
// values into strings: the logger accepts only literal messages, and database errors are scrubbed
// by shape because their messages echo row values.

declare const opaque: unique symbol;

/** Which keys to redact. Build it with `redactionPolicy()`. */
export interface RedactionPolicy {
  readonly [opaque]: true;
}

export const REDACTED = '[redacted]';
const CIRCULAR = '[circular]';
const TRUNCATED = '[truncated]';
const UNSERIALIZABLE = '[unserializable]';
const MAX_DEPTH = 10;

/** Secrets (ADR-021). */
const CREDENTIAL_KEYS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'password',
  'secret',
  'token',
  'api_key',
  'access_token',
  'refresh_token',
  'id_token',
  'client_secret',
  'private_key',
];

/**
 * Custom-field values (#116) are redacted wholesale, whatever their contents: each value's class is
 * in its org's CustomFieldDef, and the logger has no per-org definitions and must never need a
 * database read.
 */
const CUSTOM_FIELDS_KEY = 'custom';

const normalize = (key: string) => key.toLowerCase().replace(/[_-]/g, '');

const DEFAULT_KEYS: ReadonlySet<string> = new Set(
  [...CREDENTIAL_KEYS, CUSTOM_FIELDS_KEY].map(normalize),
);

const policies = new WeakMap<RedactionPolicy, ReadonlySet<string>>();

/**
 * A policy that redacts the given columns, by TypeScript property (`key`) and SQL name (`name`),
 * plus credentials and custom fields. Pass it `sensitiveColumns(schema)` from `@tactus/db`.
 */
export function redactionPolicy(
  columns: Iterable<{ key: string; name: string }>,
): RedactionPolicy {
  const keys = new Set(DEFAULT_KEYS);
  for (const { key, name } of columns) {
    for (const k of [key, name].map(normalize)) if (k !== '') keys.add(k);
  }
  const policy = Object.freeze({}) as RedactionPolicy;
  policies.set(policy, keys);
  return policy;
}

/**
 * A JSON-safe copy of `value` with sensitive, credential, and custom-field properties replaced by
 * `'[redacted]'` at any depth. Never mutates its input and never throws.
 */
export function redact(value: unknown, policy: RedactionPolicy): unknown {
  return new Redactor(policies.get(policy) ?? DEFAULT_KEYS).walk(value, 0);
}

// Drizzle's DrizzleQueryError message is `Failed query: <sql>\nparams: <params>`.
const FAILED_QUERY = 'Failed query: ';
const PARAMS = '\nparams:';
/**
 * A whole V8 stack-frame line. Params are joined raw, so a value can contain `\n    at `; only
 * lines shaped like real frames are kept after the params.
 */
const STACK_FRAME =
  /^ {4}at (?:.* \((?:.*:\d+:\d+|native|<anonymous>|index \d+)\)|.*:\d+:\d+|<anonymous>)$/;

/** Longer lines aren't frames. `STACK_FRAME` takes quadratic time on a line made to be slow. */
const MAX_FRAME_LENGTH = 1024;

/** Where the run of stack-frame lines that ends `text` begins, if it begins after `from`. */
export function trailingFrames(text: string, from: number): number {
  let start = text.length;
  for (;;) {
    const newline = text.lastIndexOf('\n', start - 1);
    if (
      newline < from ||
      start - newline > MAX_FRAME_LENGTH ||
      !STACK_FRAME.test(text.slice(newline + 1, start))
    ) {
      return start;
    }
    start = newline;
  }
}

/**
 * Drops the params of any Drizzle query-failure text: everything from `\nparams:` to the end,
 * except the stack frames that end the string.
 */
export function scrubString(text: string): string {
  const query = text.indexOf(FAILED_QUERY);
  if (query < 0) return text;
  const params = text.indexOf(PARAMS, query + FAILED_QUERY.length);
  if (params < 0) return text;
  return text.slice(0, params) + text.slice(trailingFrames(text, params));
}

/** Replaces `original` in an error's stack, or drops the stack when it can't be found. */
function restack(stack: unknown, original: unknown, safe: string): unknown {
  if (typeof stack !== 'string' || typeof original !== 'string') {
    return undefined;
  }
  const at = stack.indexOf(original);
  if (at < 0) return undefined;
  return stack.slice(0, at) + safe + stack.slice(at + original.length);
}

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** What survives of a pg `DatabaseError`; `detail`, `where`, `hint`, `internalQuery` and the rest echo row values. */
const PG_ERROR_KEYS = [
  'message',
  'code',
  'severity',
  'constraint',
  'table',
  'column',
  'schema',
  'dataType',
  'routine',
];

/**
 * Data exceptions (SQLSTATE class 22) quote the rejected input in the message itself, as in
 * `invalid input syntax for type uuid: "<value>"`. Keep the text before the value.
 */
function pgMessage(code: string, message: unknown): unknown {
  if (!code.startsWith('22') || typeof message !== 'string') return message;
  const colon = message.indexOf(': ');
  return (colon < 0 ? message : message.slice(0, colon)).replace(
    /"(?:[^"]|"")*"/g,
    `"${REDACTED}"`,
  );
}

type Bag = Record<string, unknown>;

function isPgError(value: Bag): value is Bag & { code: string } {
  const { code, severity } = value;
  return (
    typeof code === 'string' &&
    SQLSTATE.test(code) &&
    typeof severity === 'string'
  );
}

function isDrizzleError(value: Bag): value is Bag & { query: string } {
  return typeof value['query'] === 'string' && Array.isArray(value['params']);
}

function isError(value: object): value is Error {
  return (
    value instanceof Error ||
    Object.prototype.toString.call(value) === '[object Error]'
  );
}

function binary(byteLength: number) {
  return `[binary ${String(byteLength)} bytes]`;
}

class Redactor {
  readonly #keys: ReadonlySet<string>;
  readonly #ancestors: object[] = [];

  constructor(keys: ReadonlySet<string>) {
    this.#keys = keys;
  }

  walk(value: unknown, depth: number): unknown {
    try {
      switch (typeof value) {
        case 'string':
          return scrubString(value);
        case 'number':
        case 'boolean':
        case 'undefined':
          return value;
        case 'bigint':
          return value.toString();
        case 'function':
        case 'symbol':
          return undefined;
      }
      if (typeof value !== 'object' || value === null) return null;
      if (this.#ancestors.includes(value)) return CIRCULAR;
      if (depth > MAX_DEPTH) return TRUNCATED;
      this.#ancestors.push(value);
      try {
        return this.#object(value, depth);
      } finally {
        this.#ancestors.pop();
      }
    } catch {
      return UNSERIALIZABLE;
    }
  }

  /** One property of `owner`: redacted by key, or walked. A throwing getter spoils only this property. */
  #property(owner: object, key: string, depth: number): unknown {
    if (this.#keys.has(normalize(key))) return REDACTED;
    try {
      return this.walk((owner as Bag)[key], depth + 1);
    } catch {
      return UNSERIALIZABLE;
    }
  }

  #properties(owner: object, keys: Iterable<string>, depth: number) {
    const entries: [string, unknown][] = [];
    for (const key of keys) {
      entries.push([key, this.#property(owner, key, depth)]);
    }
    return entries;
  }

  #object(value: object, depth: number): unknown {
    if (ArrayBuffer.isView(value)) return binary(value.byteLength);
    // Browsers can hide SharedArrayBuffer outside cross-origin isolation.
    if (
      value instanceof ArrayBuffer ||
      (typeof SharedArrayBuffer === 'function' &&
        value instanceof SharedArrayBuffer)
    ) {
      return binary(value.byteLength);
    }
    if (isError(value)) return this.#error(value, depth);
    if (Array.isArray(value)) {
      return value.map((item: unknown) => this.walk(item, depth + 1));
    }
    if (value instanceof Map) return this.#map(value, depth);
    if (value instanceof Set) {
      return [...value].map((item: unknown) => this.walk(item, depth + 1));
    }
    const bag = value as Bag;
    if (isPgError(bag)) return Object.fromEntries(this.#pg(bag, depth));
    const { toJSON } = bag;
    if (typeof toJSON === 'function') {
      const json: unknown = toJSON.call(value);
      if (json !== value) return this.walk(json, depth);
    }
    return Object.fromEntries(
      this.#properties(value, Object.keys(value), depth),
    );
  }

  #map(map: Map<unknown, unknown>, depth: number): unknown {
    const entries = [...map.entries()];
    const redactValue = (key: unknown, item: unknown) =>
      typeof key === 'string' && this.#keys.has(normalize(key))
        ? REDACTED
        : this.walk(item, depth + 1);
    if (entries.every(([key]) => typeof key === 'string')) {
      return Object.fromEntries(
        entries.map(([key, item]) => [key, redactValue(key, item)]),
      );
    }
    return entries.map(([key, item]) => [
      this.walk(key, depth + 1),
      redactValue(key, item),
    ]);
  }

  /** The pg fields that don't echo row values, with any value quoted in the message removed. */
  #pg(bag: Bag & { code: string }, depth: number): [string, unknown][] {
    return this.#properties(
      bag,
      PG_ERROR_KEYS.filter((key) => key in bag),
      depth,
    ).map(([key, value]) => [
      key,
      key === 'message' ? pgMessage(bag.code, value) : value,
    ]);
  }

  /** `{ type, message, stack, cause?, errors? }` plus own enumerable properties, all redacted. */
  #error(error: Error, depth: number): unknown {
    const bag = error as unknown as Bag;
    const out: [string, unknown][] = [['type', errorType(error)]];
    const { message, stack } = bag;

    if (isPgError(bag)) {
      const fields = this.#pg(bag, depth);
      const safe = fields.find(([key]) => key === 'message')?.[1];
      out.push(
        ...fields.filter(([key]) => key === 'message'),
        [
          'stack',
          safe === message
            ? this.walk(stack, depth + 1)
            : typeof safe === 'string'
              ? restack(stack, message, safe)
              : undefined,
        ],
        ...fields.filter(([key]) => key !== 'message'),
      );
      return Object.fromEntries(out);
    }

    const drizzle = isDrizzleError(bag);
    if (drizzle) {
      const safe = `${FAILED_QUERY}${bag.query}`;
      out.push(
        ['message', safe],
        ['stack', this.walk(restack(stack, message, safe) ?? stack, depth + 1)],
      );
    } else {
      out.push(...this.#properties(error, ['message', 'stack'], depth));
    }

    if ('cause' in error) {
      out.push(...this.#properties(error, ['cause'], depth));
    }
    if (Array.isArray(bag['errors'])) {
      out.push(...this.#properties(error, ['errors'], depth));
    }
    const taken = new Set(out.map(([key]) => key));
    const own = Object.keys(error).filter(
      (key) => !taken.has(key) && !(drizzle && key === 'params'),
    );
    out.push(...this.#properties(error, own, depth));
    return Object.fromEntries(out);
  }
}

function errorType(error: Error): unknown {
  try {
    const ctor: unknown = error.constructor;
    if (typeof ctor === 'function' && ctor.name !== '') return ctor.name;
    return scrubString(error.name);
  } catch {
    return UNSERIALIZABLE;
  }
}
