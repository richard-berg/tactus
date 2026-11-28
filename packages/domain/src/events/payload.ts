import { z } from 'zod';

/** Schemas made by `directoryText()`. Only these strings may appear in an event or job payload. */
const directoryStrings = new WeakSet<z.core.$ZodType>();

/**
 * A string that holds a `directory` value (ADR-017), such as a name or title: the only free text
 * an event or job payload may carry.
 */
export function directoryText(options: { max?: number } = {}): z.ZodString {
  const schema = z.string().max(options.max ?? 200);
  directoryStrings.add(schema);
  return schema;
}

/** String formats that carry no free text. */
const SAFE_STRING_FORMATS = new Set(['uuid', 'datetime', 'date']);

/** The leaf types of the payload rule (C2); wrappers are handled in `visit()`. */
const SAFE_LEAVES = new Set(['enum', 'literal', 'boolean', 'number', 'null']);

interface Def {
  type: string;
  format?: string;
  local?: boolean;
  shape?: Record<string, z.core.$ZodType>;
  element?: z.core.$ZodType;
  innerType?: z.core.$ZodType;
  catchall?: z.core.$ZodType;
}

const defOf = (schema: z.core.$ZodType): Def => schema._zod.def;

function visit(schema: z.core.$ZodType, path: string): void {
  const def = defOf(schema);
  switch (def.type) {
    case 'object': {
      if (def.catchall !== undefined && defOf(def.catchall).type !== 'never') {
        throw Object.assign(
          new TypeError('an event payload field allows unknown keys'),
          { path },
        );
      }
      for (const [key, value] of Object.entries(def.shape ?? {})) {
        visit(value, `${path}.${key}`);
      }
      return;
    }
    case 'array':
      if (def.element === undefined) break;
      visit(def.element, `${path}[]`);
      return;
    case 'optional':
    case 'nullable':
      if (def.innerType === undefined) break;
      visit(def.innerType, path);
      return;
    case 'string':
      if (directoryStrings.has(schema)) return;
      if (
        def.format !== undefined &&
        SAFE_STRING_FORMATS.has(def.format) &&
        def.local !== true
      ) {
        return;
      }
      break;
    default:
      if (SAFE_LEAVES.has(def.type)) return;
  }
  throw Object.assign(
    new TypeError(
      'an event payload field may hold only IDs, enums, instants, numbers, flags, or directoryText()',
    ),
    { path },
  );
}

/**
 * Throws a `TypeError`, with the field path as its `path` property, unless every leaf of `shape` is
 * allowed by the payload rule (C2): `z.uuid()`, `z.enum()`, `z.literal()`, `z.boolean()`,
 * `z.number()` / `z.int()`, `z.null()`, `z.iso.datetime()` (UTC), `z.iso.date()`, or
 * `directoryText()`, inside any `z.object()`, `z.array()`, `.optional()`, or `.nullable()`. Shared
 * with job payloads (#114).
 */
export function assertPayloadShape(shape: z.ZodRawShape): void {
  for (const [key, value] of Object.entries(shape)) visit(value, key);
}
