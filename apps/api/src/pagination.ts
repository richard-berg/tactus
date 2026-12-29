import { z } from '@hono/zod-openapi';

const encode = (id: string) => Buffer.from(id).toString('base64url');
const uuid = z.uuid();

// Buffer also accepts padding, whitespace and standard base64. Require the
// canonical encoding of exactly one UUID, even when decoding would succeed.
export const PageQuery = z.object({
  cursor: z
    .string()
    .length(48)
    .transform((value, ctx) => {
      const id = Buffer.from(value, 'base64url').toString('utf8');
      if (!uuid.safeParse(id).success || encode(id) !== value) {
        ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
        return z.NEVER;
      }
      return id;
    })
    .openapi({
      type: 'string',
      description: 'Opaque cursor from the previous page.',
    })
    .optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
    asOf: z.iso.datetime(),
  });
}

/** Supply at most limit + 1 rows in ascending UUID order, strictly after the decoded cursor. */
export function page<T extends { id: string }>(
  rows: T[],
  limit: number,
  asOf: string,
) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: last && rows.length > limit ? encode(last.id) : null,
    asOf,
  };
}
