/** The Postgres error behind `error`, which Drizzle may have wrapped, or undefined. */
export function postgresError(
  error: unknown,
): { code: string; constraint: string | undefined } | undefined {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && typeof current === 'object' && current;
    depth++
  ) {
    const candidate = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      typeof candidate.code === 'string' &&
      /^[0-9A-Z]{5}$/.test(candidate.code)
    ) {
      return {
        code: candidate.code,
        constraint:
          typeof candidate.constraint === 'string'
            ? candidate.constraint
            : undefined,
      };
    }
    current = candidate.cause;
  }
  return undefined;
}

/**
 * `error` with Drizzle's query-error wrapper removed, so a caller can read the SQLSTATE. Returns
 * `error` itself when nothing in its cause chain carries one.
 */
export function unwrapPostgresError(error: unknown): unknown {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && typeof current === 'object' && current;
    depth += 1
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

export const UNIQUE_VIOLATION = '23505';

/** Whether `error` is a unique violation of `constraint`. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const pg = postgresError(error);
  return pg?.code === UNIQUE_VIOLATION && pg.constraint === constraint;
}
