import { AsyncLocalStorage } from 'node:async_hooks';
import { addAbortListener } from 'node:events';
import { setSessionContext } from '@tactus/db';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { RequestContext } from '../context.ts';

type AuthActor =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'person'; readonly personId: string };

type AuthContext = Pick<RequestContext, 'clock' | 'requestId'> & {
  readonly signal?: AbortSignal;
};

interface AuthClient {
  readonly query: <Row extends QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<QueryResult<Row>>;
}

interface Scope {
  client: PoolClient | undefined;
  readonly signal: AbortSignal | undefined;
  readonly adapter: AuthClient;
}

const scopes = new AsyncLocalStorage<Scope>();

function outsideScope() {
  return new Error('auth database call outside a request scope');
}

/** The adapter gets a guarded query interface. The pool client never escapes. */
export function authClient(): AuthClient {
  const scope = scopes.getStore();
  if (!scope?.client || scope.signal?.aborted) throw outsideScope();
  return scope.adapter;
}

/** pg cannot cancel a queued checkout. Transfer ownership to exactly one path. */
async function waitFor<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  onLateResult?: (value: T) => void,
): Promise<T> {
  if (!signal) return work;
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const listener = addAbortListener(signal, () => {
    reject(signal.reason);
  });
  try {
    void work.then((value) => {
      if (signal.aborted) onLateResult?.(value);
      else resolve(value);
    }, reject);
    return await promise;
  } finally {
    listener[Symbol.dispose]();
  }
}

async function runScoped<T>(
  client: PoolClient,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const pending = new Set<Promise<unknown>>();
  const scope: Scope = {
    client,
    signal,
    adapter: {
      query<Row extends QueryResultRow>(text: string, values?: unknown[]) {
        // Even a saved query must belong to this exact async context.
        if (!scope.client || authClient() !== scope.adapter)
          throw outsideScope();
        const query = scope.client.query<Row>(text, values);
        pending.add(query);
        const done = () => pending.delete(query);
        void query.then(done, done);
        return query;
      },
    },
  };

  let result: T;
  let unfinished: number;
  try {
    result = await waitFor(scopes.run(scope, fn), signal);
  } finally {
    // Work the callback left running can still send a query after the callback settles and before
    // this line runs. pg needs a network round trip to answer, so that query is still pending here.
    scope.client = undefined;
    unfinished = pending.size;
    // Never race rollback or pool reuse against a query already submitted to pg.
    await Promise.allSettled(pending);
  }
  if (unfinished !== 0) throw new Error('unfinished auth database query');
  return result;
}

/**
 * ADR-022: only Better Auth sessions, verification and person.email_verified.
 * The adapter enforces those write limits. Creation and domain writes require commands.
 * Use anonymous for code requests, verification and lookup, and the person for sign-out.
 *
 * The callback must await every query it starts. One still running when it settles rolls everything
 * back, the callback's own writes included.
 *
 * pg-pool leaves a checked-out client with no 'error' listener, so a lost connection would end the
 * process. Whoever opens the pool must add one to each client, as the worker's openPool() does.
 */
export async function withAuthScope<T>(
  deps: { readonly pool: { connect(): Promise<PoolClient> } },
  ctx: AuthContext,
  actor: AuthActor,
  fn: () => Promise<T>,
): Promise<T> {
  const { signal, requestId } = ctx;
  signal?.throwIfAborted();
  const client = await waitFor(deps.pool.connect(), signal, (late) => {
    late.release(false);
  });
  let destroy = false;
  try {
    signal?.throwIfAborted();
    await client.query('begin');
    try {
      signal?.throwIfAborted();
      const audit = { orgId: null, requestId, now: ctx.clock.now() };
      await setSessionContext(
        client,
        actor.kind === 'person'
          ? { ...audit, actor: { kind: 'person', id: actor.personId } }
          : { ...audit, actor: { kind: 'anonymous' } },
      );
      signal?.throwIfAborted();
      const result = await runScoped(client, signal, fn);
      signal?.throwIfAborted();
      // PostgreSQL reports ROLLBACK on COMMIT if a query error was swallowed.
      const committed = await client.query('commit');
      if (committed.command !== 'COMMIT')
        throw new Error('auth transaction did not commit');
      return result;
    } catch (error) {
      try {
        await client.query('rollback');
      } catch {
        destroy = true;
      }
      throw error;
    }
  } finally {
    client.release(destroy);
  }
}
