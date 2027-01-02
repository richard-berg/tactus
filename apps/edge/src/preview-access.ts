// Offline trusted gateway model (#385). Never load this policy from a preview image.
// The trusted controller supplies the canonical target and freshly verified access records.
import { Temporal, type Clock } from '@tactus/clock';
import { EdgeApiOrigin } from '@tactus/domain/edge';
import { z } from 'zod';

const scope = {
  pr: z.int().positive(),
  // Rotate on reopening. An update to an open PR preserves the same isolation boundary.
  instance: z.uuid(),
};
const target = z.strictObject({
  ...scope,
  origin: EdgeApiOrigin.refine((origin) => {
    const host = new URL(origin).hostname;
    return (
      !host.endsWith('.') && host !== 'run.app' && !host.endsWith('.run.app')
    );
  }),
  repository: z.literal('tactus-project/tactus'),
  sameRepository: z.literal(true),
  open: z.literal(true),
  synthetic: z.literal(true),
  mail: z.literal('capture'),
});
type Target = z.output<typeof target>;
const instant = z.instanceof(Temporal.Instant);
const identity = { ...scope, subject: z.uuid() };
const snapshot = z.strictObject({
  target,
  session: z.strictObject({
    ...identity,
    active: z.literal(true),
    expiresAt: instant,
  }),
  access: z.discriminatedUnion('kind', [
    z.strictObject({
      ...identity,
      kind: z.enum(['contributor', 'agent']),
      authorized: z.literal(true),
    }),
    z.strictObject({
      ...identity,
      kind: z.literal('reviewer'),
      revoked: z.literal(false),
      issuedAt: instant,
      expiresAt: z.exactOptional(instant),
    }),
  ]),
});

/** An invitation identifies a destination. The separate grant belongs to the verified subject. */
export function previewLink(input: unknown): string | null {
  const parsed = target.safeParse(input);
  return parsed.success ? parsed.data.origin + '/' : null;
}

function authorize(
  origin: string,
  input: unknown,
  now: Temporal.Instant,
): Target | null {
  const current = snapshot.safeParse(input);
  if (!current.success) return null;
  const { target, session, access } = current.data;
  if (
    origin !== target.origin ||
    session.subject !== access.subject ||
    Temporal.Instant.compare(now, session.expiresAt) >= 0 ||
    [session, access].some(
      ({ pr, instance }) => pr !== target.pr || instance !== target.instance,
    )
  )
    return null;

  if (access.kind === 'reviewer') {
    const expiresAt = access.expiresAt ?? access.issuedAt.add({ hours: 72 });
    if (
      Temporal.Instant.compare(now, access.issuedAt) < 0 ||
      Temporal.Instant.compare(now, expiresAt) >= 0
    )
      return null;
  }
  return target;
}

interface PreviewGateway {
  wallClock: Clock;
  // No cached allow decisions. The trusted broker authenticates the request and reads
  // the current target, session, entitlement and PR lifecycle together on every request.
  lookup(request: Request): Promise<unknown>;
  // Dispatch through the trusted mapping only. Never give the PR the lookup or its result.
  serve(
    scope: Pick<Target, 'pr' | 'instance'>,
    request: Request,
  ): Promise<Response>;
}

// Preserve the synthetic app's own sessions, never the broker session or identity headers.
const appCookie = /^__Host-tactus_(session|passkey)=/;
function applicationRequest(request: Request): Request {
  const headers = new Headers();
  for (const name of [
    'accept',
    'accept-language',
    'content-type',
    'origin',
    'sec-fetch-site',
    'tactus-as-of',
    'idempotency-key',
  ]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const cookies = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => appCookie.test(cookie) && !cookie.includes(','));
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  const init = {
    method: request.method,
    body: request.body,
    duplex: 'half',
    signal: request.signal,
    headers,
    cache: 'no-store',
    redirect: 'manual',
    referrerPolicy: 'no-referrer',
  } as const;
  return new Request(request.url, init);
}

function protectedResponse(result?: Response) {
  const headers = new Headers(result?.headers);
  headers.delete('set-cookie');
  for (const cookie of result?.headers.getSetCookie() ?? []) {
    if (appCookie.test(cookie)) headers.append('set-cookie', cookie);
  }
  // A PR may return directives that override ordinary browser cache controls
  // or try to expose a credentialed response to another origin.
  for (const name of [
    'CDN-Cache-Control',
    'Cloudflare-CDN-Cache-Control',
    'Surrogate-Control',
    'Access-Control-Allow-Origin',
    'Access-Control-Allow-Credentials',
  ])
    headers.delete(name);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.append(
    'Content-Security-Policy',
    "worker-src 'none'; frame-ancestors 'none'",
  );
  return new Response(result?.body, { status: result?.status ?? 404, headers });
}

/** Apply before any path dispatch or cache, including assets, health probes and the inbox. */
export async function guardPreview(
  request: Request,
  gateway: PreviewGateway,
): Promise<Response> {
  try {
    if (request.headers.has('Service-Worker')) return protectedResponse();
    const current = await gateway.lookup(request);
    const route = authorize(
      new URL(request.url).origin,
      current,
      gateway.wallClock.now(),
    );
    if (!route) return protectedResponse();
    return protectedResponse(
      await gateway.serve(
        { pr: route.pr, instance: route.instance },
        applicationRequest(request),
      ),
    );
  } catch {
    // Neither lookup errors nor downstream failures may expose a URL, identity or credential.
    return protectedResponse();
  }
}
