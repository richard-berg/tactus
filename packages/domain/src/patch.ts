import { z } from 'zod';

/** Require a field besides the row ID. An explicit null clears a value, while undefined omits it. */
export function patchOf<S extends z.ZodRawShape>(
  idKey: keyof S & string,
  shape: S,
) {
  return z
    .object(shape)
    .refine(
      (value) =>
        Object.entries(value).some(
          ([key, v]) => key !== idKey && v !== undefined,
        ),
      { error: 'Expected at least one field' },
    );
}
