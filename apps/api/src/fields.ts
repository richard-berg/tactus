import type { z } from '@hono/zod-openapi';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

// Keep provenance beside the contract. The schema test checks every leaf,
// including derived values and both ends of each fact.
export const fieldSources = new WeakMap<z.core.$ZodType, AnyPgColumn[]>();
export function field<T extends z.ZodType>(type: T, ...columns: AnyPgColumn[]) {
  fieldSources.set(type, columns);
  return type;
}
