import { encodeImportKey } from '@tactus/domain/import-wizard';
import { createHash } from 'node:crypto';
import { Temporal } from '@tactus/clock';
import { unexpectedResponse } from './import-error.ts';
import { dataProperty } from './validation.ts';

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
  const descriptor = dataProperty(value, key);
  if (!descriptor) unexpectedResponse();

  const result: unknown = descriptor.value;
  return result;
}

function encode(value: unknown, ancestors: Set<object>): string {
  if (value === null) return 'null';

  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) unexpectedResponse();
    return JSON.stringify(value);
  }

  if (typeof value !== 'object') unexpectedResponse();

  const temporal = temporalString(value);
  if (temporal !== undefined) return JSON.stringify(temporal);

  if (ancestors.has(value)) unexpectedResponse();
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      // A dense array has one own property per element plus length.
      if (Reflect.ownKeys(value).length !== value.length + 1)
        unexpectedResponse();

      const elements: string[] = [];

      for (let index = 0; index < value.length; index += 1) {
        elements.push(encode(property(value, String(index)), ancestors));
      }

      return `[${elements.join(',')}]`;
    }

    const prototype: unknown = Object.getPrototypeOf(value);

    if (prototype !== Object.prototype && prototype !== null)
      unexpectedResponse();

    const keys: string[] = [];

    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') unexpectedResponse();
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
    unexpectedResponse();
  }
}

export function fingerprint(value: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(value), 'utf8')
    .digest('hex');
}

export function subjectKey(...parts: string[]): string {
  try {
    return encodeImportKey(parts);
  } catch {
    unexpectedResponse();
  }
}
