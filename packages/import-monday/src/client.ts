import type { MondayConfig, MondayCredentials } from '@tactus/domain';
import { ImportError, type ConnectorContext } from '@tactus/import';
import { z } from 'zod';
import { complexity, queries, results } from './protocol.ts';

export type Context = ConnectorContext<MondayConfig, MondayCredentials>;

type Variables = {
  Check: { ws: string };
  Boards: { ws: [string]; page: number };
  Items: { board: [string]; limit: number };
  MoreItems: { cursor: string; limit: number };
};

const authCodes = new Set([
  'Unauthorized',
  'UNAUTHORIZED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'UserUnauthorizedException',
  'USER_ACCESS_DENIED',
  'missingRequiredPermissions',
  'InvalidTokenException',
  'AUTHENTICATION_ERROR',
  'AUTHORIZATION_ERROR',
]);
const limitCodes = new Set([
  'COMPLEXITY_BUDGET_EXHAUSTED',
  'ComplexityException',
  'COMPLEXITY_LIMIT_EXCEEDED',
  'RATE_LIMIT_EXCEEDED',
  'Rate Limit Exceeded',
  'IP_RATE_LIMIT_EXCEEDED',
  'DAILY_LIMIT_EXCEEDED',
  'FIELD_LIMIT_EXCEEDED',
  'maxConcurrencyExceeded',
]);

const seconds = z.number().nonnegative().optional();
const envelope = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        extensions: z
          .object({
            code: z.string().optional(),
            status_code: z.int().optional(),
            retry_in_seconds: seconds,
            reset_in_x_seconds: seconds,
          })
          .optional(),
      }),
    )
    .optional(),
  retry_in_seconds: seconds,
});

export function checkSignal(ctx: Context): void {
  if (ctx.signal.aborted) throw new ImportError('cancelled');
}

async function post(ctx: Context, body: string) {
  checkSignal(ctx);
  try {
    return await ctx.http.fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: ctx.credentials.token,
        'API-Version': '2025-07',
      },
      body,
      signal: ctx.signal,
      redirect: 'error',
    });
  } catch (error) {
    checkSignal(ctx);
    // The worker maps guard failures to ImportError. Never retry a blocked
    // destination, a size violation or a failed job checkpoint.
    if (
      error instanceof ImportError &&
      error.code !== 'unreachable' &&
      error.code !== 'timeout'
    ) {
      throw error;
    }
    return undefined;
  }
}

function classify(
  ctx: Context,
  response: Response,
  body: z.infer<typeof envelope> | undefined,
) {
  let limited = response.status === 429;
  let retry = body?.retry_in_seconds;
  for (const { extensions } of body?.errors ?? []) {
    const code = extensions?.code ?? '';
    const status = extensions?.status_code;
    // Treat even extensions.code as untrusted. Never log arbitrary strings.
    if (authCodes.has(code) || limitCodes.has(code)) {
      ctx.log.warn({ code }, 'Monday query failed');
    }
    if (authCodes.has(code) || status === 401 || status === 403) {
      throw new ImportError('auth_failed');
    }
    if (limitCodes.has(code) || status === 429) limited = true;
    retry ??= extensions?.retry_in_seconds ?? extensions?.reset_in_x_seconds;
  }
  if (limited) {
    const partial = z.object({ complexity }).safeParse(body?.data);
    const header = response.headers.get('Retry-After');
    return Math.min(
      60,
      retry ??
        partial.data?.complexity.reset_in_x_seconds ??
        (header && /^\d+$/u.test(header) ? Number(header) : 1),
    );
  }
  if (!response.ok || !body || body.errors?.length)
    throw new ImportError('unexpected_response');
  return undefined;
}

/** One budget per check or fetch. The next request waits only for the
 * remainder of the window after time spent writing the preceding page. */
export function client(ctx: Context) {
  let resetAt = 0;
  function query<K extends keyof Variables>(
    operationName: K,
    variables: Variables[K],
  ): Promise<z.infer<(typeof results)[K]>>;
  async function query(
    operationName: keyof Variables,
    variables: Variables[keyof Variables],
  ) {
    const request = JSON.stringify({
      operationName,
      query: queries[operationName],
      variables,
    });
    let limits = 0;
    let failures = 0;
    checkSignal(ctx);
    const remaining = resetAt - ctx.clock.now().epochMilliseconds;
    if (remaining > 0) await ctx.sleep(remaining);
    for (;;) {
      const response = await post(ctx, request);
      checkSignal(ctx);
      if (!response || response.status >= 500) {
        if (++failures > 2)
          throw new ImportError('unreachable', { retryable: true });
        continue;
      }
      if (response.status === 401 || response.status === 403)
        throw new ImportError('auth_failed');
      const raw: unknown = await response.json().catch(() => undefined);
      checkSignal(ctx);
      const body = envelope.safeParse(raw).data;
      const delay = classify(ctx, response, body);
      if (delay !== undefined) {
        if (++limits > 3)
          throw new ImportError('rate_limited', { retryable: true });
        await ctx.sleep(Math.ceil(delay * 1000));
        continue;
      }
      const parsed = results[operationName].safeParse(body?.data);
      if (!parsed.success) throw new ImportError('unexpected_response');
      const { after, reset_in_x_seconds } = parsed.data.complexity;
      resetAt =
        after < 1_000_000
          ? ctx.clock.now().epochMilliseconds +
            Math.min(60, reset_in_x_seconds) * 1000
          : 0;
      return parsed.data;
    }
  }
  return query;
}
