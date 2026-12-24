import { AsyncLocalStorage } from 'node:async_hooks';
import { addAbortListener } from 'node:events';
import { promiseHooks } from 'node:v8';
import { compileFunction, createContext, Script } from 'node:vm';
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
  /** The query() call that is inside pg now. pg can settle a promise or throw before it returns. */
  submission: symbol | undefined;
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

// Node types hook disposers and compiled functions as Function.
function assertCallable(fn: unknown): asserts fn is () => void {
  if (typeof fn !== 'function')
    throw new Error('invalid promise hook function');
}

// Only a stateless no-op runs on this private queue. No scope, promise or
// marker flag is stored on the VM global, even when callers share a promise.
const markerQueue = createContext(undefined, {
  microtaskMode: 'afterEvaluate',
});
const mark = compileFunction('', [], { parsingContext: markerQueue });
const checkpoint = new Script('');

function drainMarkers() {
  checkpoint.runInContext(markerQueue);
}

/**
 * V8 cannot replay settlements from before the hook was installed. An older
 * promise has settled if its marker runs when we drain the private queue.
 * Use native then so a wrapped method cannot move the marker to another queue.
 */
function settlementMarker(work: Promise<unknown>): Promise<unknown> {
  assertCallable(mark);
  const marker = Promise.prototype.then.call(work, mark, mark);
  drainMarkers();
  // For pending work, drain again at settlement, even after cancellation.
  void Promise.prototype.then.call(work, drainMarkers, drainMarkers);
  return marker;
}

/** The usual async callback creates its promise during the synchronous call. */
function startWork<T>(scope: Scope, fn: () => Promise<T>) {
  // A symbol is the submission during which the promise settled.
  const states = new WeakMap<
    Promise<unknown>,
    'pending' | 'settled' | symbol
  >();
  const stop = promiseHooks.createHook({
    init(promise) {
      states.set(promise, 'pending');
    },
    settled(promise) {
      states.set(promise, scope.submission ?? 'settled');
    },
  });
  assertCallable(stop);
  try {
    const work = scopes.run(scope, fn);
    const state = states.get(work) ?? states.get(settlementMarker(work));
    if (state !== 'pending') scope.client = undefined;
    return { work, settledIn: typeof state === 'symbol' ? state : undefined };
  } finally {
    stop();
  }
}

async function runScoped<T>(
  client: PoolClient,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  /** Unsettled queries, each with the submission that made it. */
  const pending = new Map<Promise<unknown>, symbol>();
  const scope: Scope = {
    client,
    submission: undefined,
    signal,
    adapter: {
      query<Row extends QueryResultRow>(text: string, values?: unknown[]) {
        // Even a saved query must belong to this exact async context.
        if (!scope.client || authClient() !== scope.adapter)
          throw outsideScope();
        const outer = scope.submission;
        const submission = Symbol('submission');
        scope.submission = submission;
        try {
          const query = scope.client.query<Row>(text, values);
          pending.set(query, submission);
          const done = () => pending.delete(query);
          void query.then(done, done);
          return query;
        } finally {
          scope.submission = outer;
        }
      },
    },
  };

  try {
    const { work, settledIn } = startWork(scope, fn);
    // If already settled, a directly returned query is itself complete, unless another query's
    // submission settled it. Otherwise the hook below takes the snapshot at the actual settlement.
    let interruptedSubmission =
      settledIn !== undefined && settledIn !== pending.get(work);
    let unfinished = pending.size > (pending.has(work) ? 1 : 0);
    const stop = promiseHooks.onSettled((promise) => {
      if (pending.size) pending.delete(promise);
      if (promise === work) {
        // Revoke before any queued reactions, even ones registered inside fn.
        scope.client = undefined;
        interruptedSubmission = scope.submission !== undefined;
        unfinished = pending.size !== 0;
      }
    });
    assertCallable(stop);
    try {
      const result = await waitFor(work, signal);
      signal?.throwIfAborted();
      if (!interruptedSubmission && !unfinished) return result;
    } catch (error) {
      // Settlement inside pg invalidates either outcome of the callback.
      if (!interruptedSubmission || signal?.aborted) throw error;
    } finally {
      stop();
    }
    throw new Error('unfinished auth database query');
  } finally {
    scope.client = undefined;
    // Never race rollback or pool reuse against a query already submitted to pg.
    if (pending.size !== 0) await Promise.allSettled(pending.keys());
  }
}

/**
 * ADR-022: only Better Auth sessions, verification and person.email_verified.
 * The adapter enforces those write limits. Creation and domain writes require commands.
 * Use anonymous for code requests, verification and lookup, and the person for sign-out.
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
