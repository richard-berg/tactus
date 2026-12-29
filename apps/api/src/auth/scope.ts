import { types } from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { addAbortListener } from 'node:events';
import { setSessionContext } from '@tactus/db';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { RequestContext } from '../context.ts';

type AuthActor =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'person'; readonly personId: string };

type AuthContext = Pick<RequestContext, 'wallClock' | 'requestId'> & {
  readonly signal?: AbortSignal;
  readonly readOnly?: boolean;
};

interface AuthClient {
  readonly readOnly: boolean;
  readonly query: <Row extends QueryResultRow = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<QueryResult<Row>>;
  readonly rows: (text: string, values: unknown[]) => Promise<unknown[][]>;
}

interface Scope {
  client: PoolClient | undefined;
  readonly signal: AbortSignal | undefined;
  readonly adapter: AuthClient;
  readonly actor: AuthActor;
  failed: boolean;
}

export function authActor(): AuthActor {
  authClient();
  const scope = scopes.getStore();
  if (!scope) throw outsideScope();
  return scope.actor;
}

/** A caught adapter failure must still prevent the enclosing commit. */
export function failAuthScope(): void {
  authClient();
  const scope = scopes.getStore();
  if (!scope) throw outsideScope();
  scope.failed = true;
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
  actor: AuthActor,
  readOnly: boolean,
): Promise<T> {
  const pending = new Set<Promise<unknown>>();

  function track<R>(work: Promise<R>): Promise<R> {
    pending.add(work);
    const done = () => pending.delete(work);
    void work.then(done, done);
    return work;
  }

  function current(): PoolClient {
    if (!scope.client || authClient() !== scope.adapter || scope.failed)
      throw outsideScope();
    return scope.client;
  }

  const scope: Scope = {
    client,
    signal,
    actor,
    failed: false,
    adapter: {
      readOnly,
      query<Row extends QueryResultRow>(text: string, values?: unknown[]) {
        return track(current().query<Row>(text, values));
      },

      rows(text, values) {
        // pg-proxy consumes positional rows. Preserve the original PostgreSQL
        // timestamptz text for @tactus/db's custom instant decoder.
        const work = current().query<unknown[]>({
          text,
          values,
          rowMode: 'array',
          types: {
            getTypeParser(oid): (value: string) => unknown {
              // The auth projection contains only text, UUIDs, timestamps,
              // booleans and bigint counters. Drizzle parses instants and counters.
              return oid === types.builtins.BOOL
                ? (raw) => raw === 't'
                : (raw) => raw;
            },
          },
        });
        return track(work).then((result) => result.rows);
      },
    },
  };

  let result: T;
  let unfinished: number;
  try {
    result = await waitFor(scopes.run(scope, fn), signal);
  } finally {
    scope.client = undefined;
    unfinished = pending.size;
    await Promise.allSettled(pending);
  }

  if (unfinished !== 0) throw new Error('unfinished auth database query');
  if (scope.failed) throw new Error('auth transaction failed');
  return result;
}

/**
 * ADR-022: Better Auth sessions, verification, person.email_verified and the
 * scoped removal of unproven links at first verification. The passkey plugin
 * also registers and removes owned credentials and updates counters on sign-in.
 * The adapter enforces those write limits. Creation and domain writes require commands.
 * Use anonymous for sign-in and lookup, the person for passkey management and sign-out.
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
  const { signal, requestId, readOnly = false } = ctx;
  signal?.throwIfAborted();
  const client = await waitFor(deps.pool.connect(), signal, (late) => {
    late.release(false);
  });
  let destroy = false;
  try {
    signal?.throwIfAborted();
    await client.query(readOnly ? 'begin read only' : 'begin');
    try {
      signal?.throwIfAborted();
      const audit = { orgId: null, requestId, now: ctx.wallClock.now() };
      await setSessionContext(
        client,
        actor.kind === 'person'
          ? { ...audit, actor: { kind: 'person', id: actor.personId } }
          : { ...audit, actor: { kind: 'anonymous' } },
      );
      signal?.throwIfAborted();
      const result = await runScoped(client, signal, fn, actor, readOnly);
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
