import { dataClassOf, schema } from '@tactus/db';
import type { TemplateKind } from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { getTableColumns } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

export interface MergeField {
  path: string;
  type: 'string' | 'instant' | 'number' | 'boolean' | 'list';
  item?: readonly MergeField[];
  skipRecipientIfEmpty?: boolean;
  dataClass: 'directory' | 'personal';
  sources: readonly { table: PgTable; column: string }[];
  description: string;
}

export interface MergeFieldCatalog {
  kind: TemplateKind | `report:${string}`;
  version: number;
  fields: readonly MergeField[];
}

function checkFields(fields: readonly MergeField[], prefix = ''): void {
  const paths = new Set<string>();
  for (const field of fields) {
    const path = field.path;
    const reject = () => {
      throw new AppError('Invalid template catalog field', {
        details: { path: prefix + path },
      });
    };
    if (
      !path
        .split('.')
        .every(
          (key) =>
            /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key) &&
            !Object.hasOwn(Object.prototype, key) &&
            key !== 'prototype',
        ) ||
      paths.has(path) ||
      [...paths].some(
        (p) => p.startsWith(path + '.') || path.startsWith(p + '.'),
      ) ||
      !['directory', 'personal'].includes(field.dataClass) ||
      (field.skipRecipientIfEmpty && field.type !== 'list') ||
      (field.type === 'list') !== Boolean(field.item)
    )
      reject();
    paths.add(path);
    for (const source of field.sources) {
      if (!Object.values(schema).some((table) => table === source.table))
        reject();
      const column = Object.values(getTableColumns(source.table)).find(
        (c) => c.name === source.column,
      );
      const cls = column && dataClassOf(column);
      if (
        !cls ||
        cls === 'sensitive' ||
        (cls === 'personal' && field.dataClass !== 'personal')
      )
        reject();
      Object.freeze(source);
    }
    if (field.item) checkFields(field.item, prefix + path + '.');
    Object.freeze(field.sources);
    Object.freeze(field);
  }
  Object.freeze(fields);
}

export function defineCatalog(
  kind: MergeFieldCatalog['kind'],
  version: number,
  fields: readonly MergeField[],
): MergeFieldCatalog {
  checkFields(fields);
  return Object.freeze({ kind, version, fields });
}

function own(raw: unknown, key: string): unknown {
  if (typeof raw !== 'object' || raw === null) return undefined;
  // Do not invoke getters or retain any object, prototype or method supplied by a loader.
  return Object.getOwnPropertyDescriptor(raw, key)?.value;
}

// Build namespaces in Maps so no path segment can traverse an inherited
// property. Object.fromEntries defines own data properties without invoking
// setters, even if a caller constructs a catalog outside defineCatalog().
class Namespace extends Map<string, unknown> {
  child(key: string): Namespace {
    const current = this.get(key);
    if (current instanceof Namespace) return current;
    const child = new Namespace();
    this.set(key, child);
    return child;
  }

  toRecord(): Record<string, unknown> {
    return Object.fromEntries(
      Array.from(
        this,
        ([key, value]) =>
          [key, value instanceof Namespace ? value.toRecord() : value] as const,
      ),
    );
  }
}

export function hasEmptyList(
  paths: ReadonlySet<string>,
  raw: unknown,
): boolean {
  for (const path of paths) {
    let value = raw;
    for (const key of path.split('.')) value = own(value, key);
    if (!Array.isArray(value) || !value.length) return true;
  }
  return false;
}

export function project(
  fields: readonly MergeField[],
  raw: unknown,
  instant: (iso: string) => unknown,
): Record<string, unknown> {
  const output = new Namespace();
  for (const field of fields) {
    const parts = field.path.split('.');
    let value = raw;
    for (const key of parts) value = own(value, key);
    if (value === undefined) continue;
    if (field.type === 'instant' && typeof value === 'string') {
      value = instant(value);
    } else if (field.type === 'list' && field.item && Array.isArray(value)) {
      const item = field.item;
      value = Array.from({ length: value.length }, (_, i) =>
        project(item, own(value, String(i)), instant),
      );
    } else if (field.type === 'list' || typeof value !== field.type) {
      continue;
    }
    let target = output;
    const last = parts.pop();
    for (const key of parts) target = target.child(key);
    if (last) target.set(last, value);
  }
  return output.toRecord();
}

export function projectMergeData(
  catalog: MergeFieldCatalog,
  raw: unknown,
): Record<string, unknown> {
  return project(catalog.fields, raw, (iso) => iso);
}
