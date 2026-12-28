import { createHash } from 'node:crypto';
import { Temporal } from '@tactus/clock';
import { ImportError } from './import-error.ts';

function invalid(): never {
  throw new ImportError('unexpected_response');
}

function temporalString(value: object): string | undefined {
  if (
    value instanceof Temporal.Instant ||
    value instanceof Temporal.ZonedDateTime ||
    value instanceof Temporal.PlainDate ||
    value instanceof Temporal.PlainDateTime ||
    value instanceof Temporal.PlainTime ||
    value instanceof Temporal.PlainYearMonth ||
    value instanceof Temporal.PlainMonthDay ||
    value instanceof Temporal.Duration
  ) {
    return value.toString();
  }

  return undefined;
}

function property(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);

  if (
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value')
  ) {
    invalid();
  }

  const result: unknown = descriptor.value;
  return result;
}

function encode(value: unknown, ancestors: Set<object>): string {
  if (value === null) return 'null';

  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid();
    return JSON.stringify(value);
  }

  if (typeof value !== 'object') invalid();

  const temporal = temporalString(value);
  if (temporal !== undefined) return JSON.stringify(temporal);

  if (ancestors.has(value)) invalid();
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      // A dense array has one own property per element plus length.
      if (Reflect.ownKeys(value).length !== value.length + 1) invalid();

      const elements: string[] = [];

      for (let index = 0; index < value.length; index += 1) {
        elements.push(encode(property(value, String(index)), ancestors));
      }

      return `[${elements.join(',')}]`;
    }

    const prototype: unknown = Object.getPrototypeOf(value);

    if (prototype !== Object.prototype && prototype !== null) invalid();

    const keys: string[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') invalid();
      keys.push(key);
    }

    keys.sort();

    // Write members directly so integer-like keys retain lexical order.
    const members = keys.map((key) => {
      const encoded = encode(property(value, key), ancestors);
      return `${JSON.stringify(key)}:${encoded}`;
    });

    return `{${members.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  try {
    return encode(value, new Set<object>());
  } catch {
    throw new ImportError('unexpected_response');
  }
}

export function fingerprint(value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(value), 'utf8')
    .digest('hex');
}

export function subjectKey(...parts: string[]): string {
  try {
    if (parts.length === 0) invalid();

    return parts
      .map((part) => {
        if (typeof part !== 'string') invalid();
        return encodeURIComponent(part);
      })
      .join('/');
  } catch {
    throw new ImportError('unexpected_response');
  }
}
