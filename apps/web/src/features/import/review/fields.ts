import type { MessageDescriptor } from 'react-intl';
import { r } from './messages.ts';

// Supported subset of the generated OpenAPI value schemas. No arbitrary
// validators, scripts, HTML, or label text come from proposal data.
export interface Field {
  type?: string;
  format?: string;
  enum?: string[];
  properties?: Record<string, Field>;
  required?: string[];
  oneOf?: Field[];
  anyOf?: Field[];
  items?: Field;
  minItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

export const labels = new Map<string, MessageDescriptor>(Object.entries(r));

// A JSON Schema pattern can match a substring. HTML requires a whole-value
// match. Keep any anchors in the schema and allow text around the match.
export function inputPattern(pattern: string | undefined) {
  if (pattern === undefined) return undefined;
  const source = pattern.replace(/\/u$/u, '');
  return '[\\s\\S]*(?:' + source + ')[\\s\\S]*';
}

export function variants(field: Field) {
  return (
    field.oneOf ??
    field.anyOf?.filter((option) => option.type === 'object') ??
    []
  );
}

export function optionName(field: Field) {
  return field.properties?.['action']?.enum?.[0] ?? 'assignSeason';
}

export function supported(field: Field): boolean {
  const choices = variants(field);
  if (choices.length)
    return choices.every(
      (option) => labels.has(optionName(option)) && supported(option),
    );
  if (field.properties)
    return Object.entries(field.properties).every(
      ([key, child]) => labels.has(key) && supported(child),
    );
  if (field.items) return supported(field.items);
  if (field.enum) return field.enum.every((value) => labels.has(value));
  if (field.anyOf)
    return field.anyOf.every(
      (option) =>
        option.type === 'null' ||
        option.type === 'string' ||
        option.type === 'number',
    );
  return (
    field.type === 'string' ||
    field.type === 'number' ||
    field.type === 'integer' ||
    field.type === 'boolean'
  );
}

export type Value = string | number | boolean | null | RecordValue | Value[];
export interface RecordValue {
  [key: string]: Value;
}

export function record(value: Value | undefined): RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : {};
}

export function newRow(field: Field, current: RecordValue = {}) {
  const result: RecordValue = {};
  for (const [key, prop] of Object.entries(field.properties ?? {})) {
    const value =
      prop.enum?.[0] ??
      current[key] ??
      (prop.type === 'boolean' ? false : undefined);
    if (value !== undefined) result[key] = value;
    else if (prop.anyOf?.some((option) => option.type === 'null'))
      result[key] = null;
  }
  return result;
}
