import {
  browserReportingEnvironment,
  EdgeApiOrigin,
  SENTRY_PLACEHOLDER_DSN,
} from '@tactus/domain/edge';
import { z } from 'zod';

const MAX_BYTES = 200 * 1024;
// Keep only protocol fields. SDK metadata can contain request and trace data.
const headerSchema = z.object({
  dsn: z.literal(SENTRY_PLACEHOLDER_DSN),
  event_id: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
  sent_at: z.iso.datetime().optional(),
});

// Only the operator's binding supplies the key, authority and numeric project.
// Reject passwords, extra path components and URL parser normalization tricks.
const ingest = z.string().transform((dsn, ctx) => {
  const match = /^https:\/\/[\w-]+@([^/@]+)\/([1-9]\d*)$/.exec(dsn);
  const origin = EdgeApiOrigin.safeParse('https://' + (match?.[1] ?? ''));
  if (!origin.success || !match?.[2]) {
    ctx.addIssue({ code: 'custom' });
    return z.NEVER;
  }
  return new URL('/api/' + match[2] + '/envelope/', origin.data);
});

function empty(status: number, retryAfter?: string | null): Response {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  if (status === 429 && retryAfter && /^\d+$/.test(retryAfter))
    headers.set('Retry-After', retryAfter);
  if (status === 405) headers.set('Allow', 'POST');
  return new Response(null, { status, headers });
}

async function readEnvelope(request: Request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BYTES)
    return empty(413);
  if (!request.body) return empty(400);
  // Content-Length may be missing or wrong. Bound memory while streaming.
  const reader = request.body.getReader();
  const body = new Uint8Array(MAX_BYTES);
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return body.subarray(0, size);
    if (size + chunk.value.length > MAX_BYTES) {
      await reader.cancel();
      return empty(413);
    }
    body.set(chunk.value, size);
    size += chunk.value.length;
  }
}

function rewrite(body: Uint8Array, dsn: string) {
  const newline = body.indexOf(10);
  if (newline < 1 || newline === body.length - 1) return null;
  try {
    const line = new TextDecoder('utf-8', { fatal: true }).decode(
      body.subarray(0, newline),
    );
    const header = headerSchema.parse(JSON.parse(line));
    const prefix = new TextEncoder().encode(JSON.stringify({ ...header, dsn }));
    // Everything from the first newline onwards is opaque, even binary items.
    const result = new Uint8Array(prefix.length + body.length - newline);
    result.set(prefix);
    result.set(body.subarray(newline), prefix.length);
    return result;
  } catch {
    return null;
  }
}

export async function sentryTunnel(
  request: Request,
  dsn: string | undefined,
): Promise<Response> {
  if (request.method !== 'POST') return empty(405);
  const target = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (
    dsn === undefined ||
    target.protocol !== 'https:' ||
    browserReportingEnvironment(target.host) === 'local' ||
    (origin !== null && origin !== target.origin)
  )
    return empty(204);
  const url = ingest.safeParse(dsn);
  if (!url.success) return empty(502);
  try {
    const incoming = await readEnvelope(request);
    if (incoming instanceof Response) return incoming;
    const body = rewrite(incoming, dsn);
    if (!body) return empty(400);
    const upstream = await fetch(url.data, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      cache: 'no-store',
      signal: request.signal,
    });
    // Never relay diagnostics, cookies or a redirect target to the browser.
    return empty(upstream.status, upstream.headers.get('Retry-After'));
  } catch {
    return empty(502);
  }
}
