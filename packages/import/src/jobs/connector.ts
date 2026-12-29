import { setTimeout as delay } from 'node:timers/promises';
import { FixedClock, type Clock } from '@tactus/clock';
import { sourceSecretMatches, type JobContext } from '@tactus/commands';
import type { schema } from '@tactus/db';
import {
  type GuardedClientOptions,
  type GuardedClient,
} from '@tactus/http-guard';
import type { Logger } from '@tactus/observability';
import { SecretStoreError, type SecretReader } from '@tactus/secrets';
import { ImportError, type ConnectorContext } from '../framework/index.ts';
import type { RegisteredConnector } from './tasks.ts';
import { failure } from './errors.ts';

export type Source = typeof schema.importSource.$inferSelect;
type Context = ConnectorContext<unknown, unknown>;
export interface ConnectorDeps {
  clock: Clock;
  logger: Logger;
  secrets: SecretReader;
  http(options: GuardedClientOptions): GuardedClient;
}

const ceiling = 30 * 60 * 1000;

/** Own the deadline and the virtual sleep offset for one job only. */
export class Deadline {
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly clock: Clock;
  readonly sleep: (ms: number) => Promise<void>;
  constructor(clock: Clock, limitMs = ceiling) {
    this.timer = setTimeout(() => {
      this.timeout();
    }, limitMs);
    let elapsed = 0;
    this.clock = { now: () => clock.now().add({ milliseconds: elapsed }) };
    this.sleep = async (ms) => {
      this.signal.throwIfAborted();
      if (clock instanceof FixedClock) {
        elapsed += ms;
        if (elapsed >= limitMs) this.timeout();
        this.signal.throwIfAborted();
      } else await delay(ms, undefined, { signal: this.signal });
    };
  }
  timeout() {
    this.controller.abort(new ImportError('timeout', { retryable: true }));
  }
  async wait<T>(work: Promise<T>): Promise<T> {
    const stop = Promise.withResolvers<never>();
    const abort = () => {
      stop.reject(this.signal.reason);
    };
    this.signal.addEventListener('abort', abort, { once: true });
    if (this.signal.aborted) abort();
    try {
      return await Promise.race([work, stop.promise]);
    } finally {
      this.signal.removeEventListener('abort', abort);
    }
  }
  close() {
    clearTimeout(this.timer);
    // A cancellation poll can still be waiting for a pool connection or a
    // database lock when the main operation finishes.
    if (!this.signal.aborted)
      this.controller.abort(new ImportError('cancelled'));
  }
}

export async function contextFor(
  deps: ConnectorDeps,
  job: JobContext,
  deadline: Deadline,
  source: Source,
  connector: RegisteredConnector,
  client: GuardedClient,
  checkpoint: () => Promise<void>,
  progress: Context['progress'],
  currentRef?: () => Promise<string | null>,
): Promise<Context> {
  const { signal, clock, sleep } = deadline;
  const sourceId = source.id;
  // Fetches can wait behind other connectors. Checks intentionally keep the
  // original reference so their result remains tied to the checked version.
  const secretRef = currentRef ? await currentRef() : source.secretRef;
  if (!secretRef || !sourceSecretMatches(sourceId, secretRef))
    throw new ImportError('credentials_missing');
  const config = connector.configSchema.safeParse(source.config);
  if (!config.success) throw new ImportError('unexpected_response');
  let value: string;
  try {
    value = await deadline.wait(deps.secrets.get(secretRef));
  } catch (error) {
    // A rotation may have committed and destroyed the secret between the
    // database read and the store read. Retry only a new, bound reference.
    if (
      !currentRef ||
      !(error instanceof SecretStoreError) ||
      error.code !== 'not_found'
    )
      throw error;
    const replacement = await currentRef();
    if (
      !replacement ||
      replacement === secretRef ||
      !sourceSecretMatches(sourceId, replacement)
    )
      throw error;
    value = await deadline.wait(deps.secrets.get(replacement));
  }
  let credentials: unknown;
  try {
    credentials = connector.credentialsSchema.parse(JSON.parse(value));
  } catch {
    throw new ImportError('auth_failed');
  }
  signal.throwIfAborted();
  return {
    config: config.data,
    credentials,
    signal,
    clock,
    sleep,
    progress,
    log: deps.logger.child({
      task: job.task,
      sourceId,
      connector: connector.kind,
      attempt: job.attempt,
    }),
    http: {
      async fetch(url, init) {
        await checkpoint();
        signal.throwIfAborted();
        try {
          return await client.fetch(url, {
            ...init,
            signal: init?.signal
              ? AbortSignal.any([init.signal, signal])
              : signal,
          });
        } catch (error) {
          throw failure(error);
        }
      },
    },
  };
}

const defaultResponseCap = 32 * 1024 * 1024;

export function guardedClient(
  deps: ConnectorDeps,
  connectors: readonly RegisteredConnector[],
) {
  // A single client serves all sources. Never exceed any connector's cap.
  const maxResponseBytes = Math.min(
    ...connectors.map((c) => c.maxResponseBytes ?? defaultResponseCap),
  );
  return deps.http({
    timeoutMs: 120000,
    connectTimeoutMs: 10000,
    maxResponseBytes,
    maxRedirects: 5,
    userAgent: 'Tactus-Importer/0.0.0 (+https://jointactus.com)',
  });
}
