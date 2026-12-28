import type { AddressInfo } from 'node:net';
import {
  createAdaptorServer,
  type HttpBindings,
  type Http2Bindings,
} from '@hono/node-server';
import { z } from 'zod';

export const DEFAULT_PORT = 8080;
export const PORT_MESSAGE = 'PORT must be an integer from 1 to 65535';

const PortSchema = z
  .string()
  .regex(/^[0-9]+$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(65535));

/** `PORT` from the environment (ADR-014): unset means 8080. Throws a RangeError with {@link PORT_MESSAGE}. */
export function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const parsed = PortSchema.safeParse(value);
  if (!parsed.success) throw new RangeError(PORT_MESSAGE);
  return parsed.data;
}

export interface RunningServer {
  /** The bound port, which differs from the requested one when that was 0. */
  readonly port: number;
  /** Stops accepting connections and resolves once in-flight requests have finished. */
  close(): Promise<void>;
}

export interface App {
  fetch(
    request: Request,
    env: HttpBindings | Http2Bindings,
  ): Response | Promise<Response>;
}

/** Serves `app` on `port` (0 for an ephemeral port) and resolves once it's listening. */
export async function startServer(
  app: App,
  options: { port: number; hostname?: string },
): Promise<RunningServer> {
  const server = createAdaptorServer({
    fetch: (request, env) => app.fetch(request, env),
  });
  await new Promise<void>((resolve, reject) => {
    const listening = () => {
      server.off('error', reject);
      resolve();
    };
    server.once('error', reject);
    if (options.hostname === undefined) server.listen(options.port, listening);
    else server.listen(options.port, options.hostname, listening);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
