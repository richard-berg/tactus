import { EdgeApiOrigin, EdgeSecret } from '@tactus/domain/edge';
import { z } from 'zod';

const bindings = z.object({
  API_ORIGIN: EdgeApiOrigin,
  EDGE_SECRET: EdgeSecret,
});
const connectingIp = z.union([z.ipv4(), z.ipv6()]);

// The runtime supplies the destination host and frames the outgoing body.
const drop = new Set([
  'host',
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'forwarded',
  'true-client-ip',
  'x-real-ip',
  'x-tactus-client-ip',
  'x-tactus-edge-auth',
]);

function upstreamHeaders(incoming: Headers, secret: string): Headers {
  const headers = new Headers();
  for (const [name, value] of incoming) {
    const key = name.toLowerCase();
    if (
      drop.has(key) ||
      key.startsWith('cf-') ||
      key.startsWith('x-forwarded-')
    )
      continue;
    headers.append(name, value);
  }
  headers.set('x-tactus-edge-auth', secret);
  const ip = connectingIp.safeParse(incoming.get('cf-connecting-ip'));
  if (ip.success) headers.set('x-tactus-client-ip', ip.data);
  return headers;
}

function failure(status: 404 | 502): Response {
  return new Response(null, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function proxy(
  request: Request,
  env: z.input<typeof bindings>,
): Promise<Response> {
  try {
    const incoming = new URL(request.url);
    if (!incoming.pathname.startsWith('/api/')) return failure(404);

    const config = bindings.safeParse(env);
    if (!config.success) return failure(502);

    // Assign only path and query. Never resolve a client-controlled URL against
    // the origin, where a leading double slash could replace the authority.
    const target = new URL(config.data.API_ORIGIN);
    target.pathname = incoming.pathname;
    target.search = incoming.search;

    const init = {
      method: request.method,
      headers: upstreamHeaders(request.headers, config.data.EDGE_SECRET),
      body: request.body,
      duplex: 'half', // Required by Fetch implementations that enforce streaming uploads.
      signal: request.signal,
      cache: 'no-store',
      redirect: 'manual',
    } as const;
    // Keep the original response stream, Location and individual Set-Cookie fields.
    return await fetch(target, init);
  } catch {
    // Construction and transport errors can include the request URL or credentials.
    return failure(502);
  }
}
