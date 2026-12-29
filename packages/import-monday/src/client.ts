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
    const response = await ctx.http.fetch('https://api.monday.com/v2', {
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

    const { status } = response;
    if (
      ctx.signal.aborted ||
      status === 401 ||
      status === 403 ||
      status >= 500
    ) {
      // Release the guarded stream before retrying. A cleanup failure must
      // not replace the HTTP status or expose a provider error.
      await response.body?.cancel().catch(() => {});
      checkSignal(ctx);
      if (status >= 500) return undefined;
      throw new ImportError('auth_failed');
    }

    const raw: unknown = await response.json().catch((error: unknown) => {
      // Keep HTTP 429 actionable even when it has no JSON body. For a
      // successful response classify() rejects missing or malformed JSON.
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    return { response, raw };
  } catch (error) {
    checkSignal(ctx);
    // The worker translates guard failures while obtaining headers.
    if (error instanceof ImportError) {
      if (error.code === 'unreachable' || error.code === 'timeout')
        return undefined;
      throw error;
    }
    // Once headers arrive, the guarded stream itself reports these codes.
    // Never retain the transport error or its potentially sensitive message.
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined;
    if (code === 'response_too_large') throw new ImportError('too_large');
    if (
      code === 'connect_failed' ||
      code === 'timeout' ||
      code === 'dns_failure' ||
      error instanceof TypeError
    )
      return undefined;
    throw new ImportError('unexpected_response');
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
      const reply = await post(ctx, request);
      checkSignal(ctx);
      if (!reply) {
        if (++failures > 2)
          throw new ImportError('unreachable', { retryable: true });
        continue;
      }
      const body = envelope.safeParse(reply.raw).data;
      const delay = classify(ctx, reply.response, body);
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
