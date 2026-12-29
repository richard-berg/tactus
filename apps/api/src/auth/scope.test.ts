import { getEventListeners } from 'node:events';
import { getHeapStatistics } from 'node:v8';
import { FixedClock } from '@tactus/clock';
import { encodeInstant, SESSION_SETTINGS } from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { Client, type PoolClient, type QueryResult } from 'pg';
import { describe, expect, test, vi } from 'vitest';
import { authClient, withAuthScope } from './scope.ts';

const anonymous = { kind: 'anonymous' } as const;
const person = { kind: 'person', personId: SYNTHETIC_ACTOR } as const;
const outside = 'auth database call outside a request scope';
const queryText = 'select $1::text as value';

function result(text: string): QueryResult<Record<string, unknown>> {
  const command = text.startsWith('select ') ? 'SELECT' : text.toUpperCase();
  return { command, rowCount: 0, oid: 0, rows: [], fields: [] };
}

/** Answer on a later turn of the event loop, never in a microtask, as the real driver does. */
function answerLater(text: string) {
  return new Promise<ReturnType<typeof result>>((resolve) => {
    setImmediate(() => {
      resolve(result(text));
    });
  });
}

/** Record the pg protocol on an unconnected client. Use the real setSessionContext(). */
function fixture(requestId = SYNTHETIC_REQUEST_ID) {
  const clock = new FixedClock(SYNTHETIC_NOW);
  const query = vi.fn<
    (text: string, values?: unknown[]) => Promise<ReturnType<typeof result>>
  >((text) => Promise.resolve(result(text)));
  const release = vi.fn<PoolClient['release']>();
  const client = Object.assign(new Client(), { query, release });
  const connect = vi.fn<() => Promise<PoolClient>>().mockResolvedValue(client);
  const statements = () =>
    query.mock.calls.map(([text]) =>
      text.includes('set_config') ? 'context' : text,
    );
  return {
    deps: { pool: { connect } },
    ctx: { wallClock: clock, requestId },
    client,
    query,
    release,
    connect,
    statements,
  };
}

test('adapter access outside a request fails closed', () => {
  expect(authClient).toThrow(outside);
});

test.each([anonymous, person])(
  'sets the global $kind audit context before access and commits on the same client',
  async (actor) => {
    const { deps, ctx, connect, query, release, statements } = fixture();
    const now = vi.spyOn(ctx.wallClock, 'now');
    const value = await withAuthScope(deps, ctx, actor, async () => {
      expect(statements()).toEqual(['begin', 'context']);
      expect(release).not.toHaveBeenCalled();
      const db = authClient();
      await db.query(queryText, ['synthetic']);
      expect(authClient()).toBe(db);
      return 42;
    });
    expect(value).toBe(42);
    expect(now).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(statements()).toEqual(['begin', 'context', queryText, 'commit']);
    expect(query.mock.calls[1]?.[1]).toEqual([
      SESSION_SETTINGS.orgId,
      '',
      SESSION_SETTINGS.actorKind,
      actor.kind,
      SESSION_SETTINGS.actorId,
      actor.kind === 'person' ? SYNTHETIC_ACTOR : '',
      SESSION_SETTINGS.actorPurpose,
      '',
      SESSION_SETTINGS.requestId,
      ctx.requestId,
      SESSION_SETTINGS.now,
      encodeInstant(SYNTHETIC_NOW),
    ]);
    expect(query.mock.calls[2]?.[1]).toEqual(['synthetic']);
    expect(release.mock.calls).toEqual([[false]]);
    expect(authClient).toThrow(outside);
  },
);

test('parallel requests cannot borrow each other’s client even while both are active', async () => {
  const a = fixture();
  const b = fixture('01920000-0000-7000-8000-0000000000f2');
  const ready = Promise.withResolvers<ReturnType<typeof authClient>>();
  const resume = Promise.withResolvers<undefined>();
  const first = withAuthScope(a.deps, a.ctx, anonymous, async () => {
    const db = authClient();
    ready.resolve(db);
    await resume.promise;
    expect(authClient()).toBe(db);
    await db.query(queryText, ['first']);
  });
  try {
    const other = await ready.promise;
    expect(authClient).toThrow(outside);
    expect(() => other.query(queryText)).toThrow(outside);
    await withAuthScope(b.deps, b.ctx, person, async () => {
      expect(authClient()).not.toBe(other);
      expect(() => other.query(queryText)).toThrow(outside);
      await authClient().query(queryText, ['second']);
    });
    expect(a.release).not.toHaveBeenCalled();
  } finally {
    resume.resolve(undefined);
    await first;
  }
  for (const [request, value] of [
    [a, 'first'],
    [b, 'second'],
  ] as const) {
    expect(request.statements()).toEqual([
      'begin',
      'context',
      queryText,
      'commit',
    ]);
    expect(request.query.mock.calls[1]?.[1]).toContain(request.ctx.requestId);
    expect(request.query.mock.calls[2]?.[1]).toEqual([value]);
    expect(request.release.mock.calls).toEqual([[false]]);
  }
});

test.each(['commit', 'rollback'])(
  'revokes inherited context and saved queries before %s and after release',
  async (finish) => {
    const { deps, ctx, query, release, statements } = fixture();
    const failure = new Error('synthetic failure');
    const during = Promise.withResolvers<undefined>();
    const after = Promise.withResolvers<undefined>();
    let duringCheck: Promise<void> | undefined;
    let afterCheck: Promise<void> | undefined;
    query.mockImplementation(async (text) => {
      if (text === finish) {
        during.resolve(undefined);
        await duringCheck;
      }
      return result(text);
    });
    const scope = withAuthScope(deps, ctx, anonymous, async () => {
      const { query: saved } = authClient();
      const check = () => {
        expect(authClient).toThrow(outside);
        expect(() => saved(queryText)).toThrow(outside);
      };
      duringCheck = during.promise.then(check);
      afterCheck = after.promise.then(check);
      await saved(queryText, ['synthetic']);
      if (finish === 'rollback') throw failure;
    });
    if (finish === 'rollback') await expect(scope).rejects.toBe(failure);
    else await scope;
    expect(statements()).toEqual(['begin', 'context', queryText, finish]);
    expect(release.mock.calls).toEqual([[false]]);
    after.resolve(undefined);
    await afterCheck;
    expect(authClient).toThrow(outside);
  },
);

// Work the callback didn't wait for can get a query in just before the scope closes. pg answers only
// after a network round trip, so the query is still pending then, and nothing may commit.
test.each<[string, (late: () => void) => Promise<number>]>([
  [
    'queued before the callback returns a fulfilled promise',
    (late) => {
      queueMicrotask(late);
      return Promise.resolve(42);
    },
  ],
  [
    'queued behind the work that settles the callback',
    (late) => {
      const done = Promise.withResolvers<number>();
      void Promise.resolve()
        .then(() => {
          done.resolve(42);
        })
        .then(late);
      return done.promise;
    },
  ],
  [
    'chained to the callback’s own promise',
    (late) => {
      const done = Promise.withResolvers<number>();
      void done.promise.then(late);
      queueMicrotask(() => {
        done.resolve(42);
      });
      return done.promise;
    },
  ],
])('a detached query %s rolls everything back', async (_when, fn) => {
  const { deps, ctx, query, release, statements } = fixture();
  query.mockImplementation(answerLater);
  const late = vi.fn(() => {
    void authClient().query(queryText, ['late']);
  });
  await expect(
    withAuthScope(deps, ctx, anonymous, () => fn(late)),
  ).rejects.toThrow('unfinished auth database query');
  expect(late.mock.results).toEqual([{ type: 'return', value: undefined }]);
  expect(statements()).toEqual(['begin', 'context', queryText, 'rollback']);
  expect(release.mock.calls).toEqual([[false]]);
});

test('a detached query behind a rejected callback rolls back with the callback’s error', async () => {
  const { deps, ctx, query, release, statements } = fixture();
  query.mockImplementation(answerLater);
  const failure = new Error('synthetic failure');
  await expect(
    withAuthScope(deps, ctx, anonymous, () => {
      const done = Promise.withResolvers<number>();
      done.promise.catch(() => {
        void authClient().query(queryText, ['late']);
      });
      queueMicrotask(() => {
        done.reject(failure);
      });
      return done.promise;
    }),
  ).rejects.toBe(failure);
  expect(statements()).toEqual(['begin', 'context', queryText, 'rollback']);
  expect(release.mock.calls).toEqual([[false]]);
});

test('cancellation before checkout avoids the pool and cancellation during checkout releases the client', async () => {
  const { deps, ctx, connect, query, release } = fixture();
  const fn = vi.fn(() => Promise.resolve());
  const controller = new AbortController();
  const request = { ...ctx, signal: controller.signal };
  const pending = withAuthScope(deps, request, anonymous, fn);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  await expect(withAuthScope(deps, request, anonymous, fn)).rejects.toBe(
    controller.signal.reason,
  );
  expect(connect).toHaveBeenCalledTimes(1);
  expect(query).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
  expect(release.mock.calls).toEqual([[false]]);
});

test('aborting a blocked checkout rejects before a late client arrives and releases it without SQL', async () => {
  const { deps, ctx, client, connect, query, release } = fixture();
  const checkout = Promise.withResolvers<PoolClient>();
  connect.mockReturnValueOnce(checkout.promise);
  const fn = vi.fn(() => Promise.resolve());
  const controller = new AbortController();
  const scope = withAuthScope(
    deps,
    { ...ctx, signal: controller.signal },
    anonymous,
    fn,
  );
  expect(connect).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(scope).rejects.toBe(controller.signal.reason);
  expect(release).not.toHaveBeenCalled();
  checkout.resolve(client);
  await checkout.promise;
  expect(release.mock.calls).toEqual([[false]]);
  expect(query).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
});

test('cancellation rolls back without waiting for a blocked callback and rejects its later access', async () => {
  const { deps, ctx, statements, release } = fixture();
  const controller = new AbortController();
  const started = Promise.withResolvers<undefined>();
  const resume = Promise.withResolvers<undefined>();
  const finished = Promise.withResolvers<undefined>();
  const scope = withAuthScope(
    deps,
    { ...ctx, signal: controller.signal },
    anonymous,
    async () => {
      const db = authClient();
      started.resolve(undefined);
      await resume.promise;
      try {
        expect(authClient).toThrow(outside);
        expect(() => db.query(queryText)).toThrow(outside);
        finished.resolve(undefined);
      } catch (error) {
        finished.reject(error);
      }
    },
  );
  await started.promise;
  controller.abort();
  try {
    await expect(scope).rejects.toBe(controller.signal.reason);
    expect(statements()).toEqual(['begin', 'context', 'rollback']);
    expect(release.mock.calls).toEqual([[false]]);
  } finally {
    resume.resolve(undefined);
    await finished.promise;
  }
});

test.each(['complete', 'abort'])(
  'a directly returned query keeps the client until pg settles on %s',
  async (action) => {
    const { deps, ctx, query, release, statements } = fixture();
    const controller = new AbortController();
    const submitted = Promise.withResolvers<undefined>();
    const complete = Promise.withResolvers<ReturnType<typeof result>>();
    query.mockImplementation((text) => {
      if (text !== queryText) return Promise.resolve(result(text));
      submitted.resolve(undefined);
      return complete.promise;
    });
    const scope = withAuthScope(
      deps,
      { ...ctx, signal: controller.signal },
      anonymous,
      () => authClient().query(queryText, ['synthetic']),
    );
    await submitted.promise;
    const response = result('SELECT');
    try {
      if (action === 'abort') controller.abort();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(statements()).toEqual(['begin', 'context', queryText]);
      expect(release).not.toHaveBeenCalled();
    } finally {
      complete.resolve(response);
    }
    if (action === 'abort')
      await expect(scope).rejects.toBe(controller.signal.reason);
    else await expect(scope).resolves.toBe(response);
    expect(statements()).toEqual([
      'begin',
      'context',
      queryText,
      action === 'abort' ? 'rollback' : 'commit',
    ]);
    expect(release.mock.calls).toEqual([[false]]);
  },
);

test('a query that resolves a pre-existing callback promise commits once', async () => {
  const { deps, ctx, statements, release } = fixture();
  const done = Promise.withResolvers<number>();
  const scope = withAuthScope(deps, ctx, anonymous, () => {
    const db = authClient();
    void db.query(queryText, ['synthetic']).then(() => {
      done.resolve(42);
    }, done.reject);
    return done.promise;
  });
  await expect(scope).resolves.toBe(42);
  expect(statements()).toEqual(['begin', 'context', queryText, 'commit']);
  expect(release.mock.calls).toEqual([[false]]);
  expect(authClient).toThrow(outside);
});

test('an unfinished query must settle before rollback and release', async () => {
  const { deps, ctx, query, release, statements } = fixture();
  const submitted = Promise.withResolvers<undefined>();
  const complete = Promise.withResolvers<ReturnType<typeof result>>();
  query.mockImplementation(async (text) => {
    if (text !== queryText) return result(text);
    submitted.resolve(undefined);
    return complete.promise;
  });
  const scope = withAuthScope(deps, ctx, anonymous, () => {
    void authClient().query(queryText, ['synthetic']);
    return Promise.resolve();
  });
  await submitted.promise;
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(statements()).toEqual(['begin', 'context', queryText]);
    expect(release).not.toHaveBeenCalled();
  } finally {
    complete.resolve(result('SELECT'));
  }
  await expect(scope).rejects.toThrow('unfinished auth database query');
  expect(statements()).toEqual(['begin', 'context', queryText, 'rollback']);
  expect(release.mock.calls).toEqual([[false]]);
});

test.each(['begin', 'context', 'commit'])(
  '%s failure propagates, rolls back an open transaction and releases once',
  async (step) => {
    const { deps, ctx, query, release, statements } = fixture();
    const failure = new Error('synthetic pg failure');
    query.mockImplementation((text) => {
      if (text === step || (step === 'context' && text.includes('set_config')))
        return Promise.reject(failure);
      return Promise.resolve(result(text));
    });
    const fn = vi.fn(() => Promise.resolve());
    await expect(withAuthScope(deps, ctx, anonymous, fn)).rejects.toBe(failure);
    expect(fn).toHaveBeenCalledTimes(step === 'commit' ? 1 : 0);
    expect(statements()).toEqual(
      step === 'begin'
        ? ['begin']
        : step === 'context'
          ? ['begin', 'context', 'rollback']
          : ['begin', 'context', 'commit', 'rollback'],
    );
    expect(release).toHaveBeenCalledTimes(1);
  },
);

test('a rollback command tag from COMMIT cannot be reported as success', async () => {
  const { deps, ctx, query, release } = fixture();
  query.mockImplementation((text) =>
    Promise.resolve(result(text === 'commit' ? 'ROLLBACK' : text)),
  );
  await expect(
    withAuthScope(deps, ctx, person, () => Promise.resolve(42)),
  ).rejects.toThrow('auth transaction did not commit');
  expect(release).toHaveBeenCalledTimes(1);
});

test('rollback failure discards the client and preserves the original error', async () => {
  const { deps, ctx, query, release, statements } = fixture();
  query.mockImplementation((text) => {
    if (text === 'rollback')
      return Promise.reject(new Error('synthetic rollback failure'));
    return Promise.resolve(result(text));
  });
  const failure = new Error('synthetic callback failure');
  await expect(
    withAuthScope(deps, ctx, person, () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(statements()).toEqual(['begin', 'context', 'rollback']);
  expect(release.mock.calls).toEqual([[true]]);
});

test('two chained queries keep the same client until a pre-existing callback promise settles', async () => {
  const { deps, ctx, client, connect, query, statements, release } = fixture();
  const done = Promise.withResolvers<number>();
  const scope = withAuthScope(deps, ctx, anonymous, () => {
    const db = authClient();
    void db
      .query(queryText, ['first'])
      .then(() => db.query(queryText, ['second']))
      .then(() => {
        done.resolve(42);
      }, done.reject);
    return done.promise;
  });
  await expect(scope).resolves.toBe(42);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(query.mock.contexts[2]).toBe(client);
  expect(query.mock.contexts[3]).toBe(client);
  expect(query.mock.calls.slice(2, 4)).toEqual([
    [queryText, ['first']],
    [queryText, ['second']],
  ]);
  expect(statements()).toEqual([
    'begin',
    'context',
    queryText,
    queryText,
    'commit',
  ]);
  expect(release.mock.calls).toEqual([[false]]);
  expect(authClient).toThrow(outside);
});

test.each(['resolve', 'reject', 'abort'] as const)(
  'a pre-existing promise keeps access open until it settles or the request is cancelled, on %s',
  async (action) => {
    const { deps, ctx, statements, release } = fixture();
    const controller = new AbortController();
    const done = Promise.withResolvers<number>();
    const failure = new Error('synthetic failure');
    let check: Promise<void> | undefined;
    const scope = withAuthScope(
      deps,
      { ...ctx, signal: controller.signal },
      anonymous,
      () => {
        const db = authClient();
        check = Promise.resolve().then(() => {
          try {
            expect(authClient()).toBe(db);
            if (action === 'resolve') done.resolve(42);
            else if (action === 'reject') done.reject(failure);
            else {
              controller.abort(failure);
              expect(authClient).toThrow(outside);
              expect(() => db.query(queryText)).toThrow(outside);
            }
          } finally {
            done.resolve(42);
          }
        });
        return done.promise;
      },
    );
    if (action === 'resolve') await expect(scope).resolves.toBe(42);
    else await expect(scope).rejects.toBe(failure);
    await check;
    expect(statements()).toEqual([
      'begin',
      'context',
      action === 'resolve' ? 'commit' : 'rollback',
    ]);
    expect(release.mock.calls).toEqual([[false]]);
  },
);

test.each(['resolve', 'reject'])(
  'callback %s inside pg submission drains the query before rollback and release',
  async (action) => {
    const { deps, ctx, query, release, statements } = fixture();
    const submitted = Promise.withResolvers<undefined>();
    const complete = Promise.withResolvers<ReturnType<typeof result>>();
    const failure = new Error('synthetic callback rejection');
    query.mockImplementation((text) => {
      if (text !== queryText) return Promise.resolve(result(text));
      if (action === 'resolve') submitted.resolve(undefined);
      else submitted.reject(failure);
      return complete.promise;
    });
    const scope = withAuthScope(deps, ctx, anonymous, () => {
      queueMicrotask(() => {
        void authClient().query(queryText, ['synthetic']);
      });
      return submitted.promise;
    });
    try {
      if (action === 'resolve') await submitted.promise;
      else await expect(submitted.promise).rejects.toBe(failure);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(statements()).toEqual(['begin', 'context', queryText]);
      expect(release).not.toHaveBeenCalled();
    } finally {
      complete.resolve(result('SELECT'));
    }
    if (action === 'resolve')
      await expect(scope).rejects.toThrow('unfinished auth database query');
    else await expect(scope).rejects.toBe(failure);
    expect(statements()).toEqual(['begin', 'context', queryText, 'rollback']);
    expect(release.mock.calls).toEqual([[false]]);
  },
);

test('a directly returned query that is already fulfilled commits once', async () => {
  const { deps, ctx, release, statements } = fixture();
  const response = await withAuthScope(deps, ctx, anonymous, () =>
    authClient().query(queryText, ['synthetic']),
  );
  expect(response).toEqual(result(queryText));
  expect(statements()).toEqual(['begin', 'context', queryText, 'commit']);
  expect(release.mock.calls).toEqual([[false]]);
});

test('a synchronous pg submission error propagates without blocking rollback or release', async () => {
  const { deps, ctx, query, release, statements } = fixture();
  const failure = new Error('synthetic submission failure');
  query.mockImplementation((text) => {
    if (text === queryText) throw failure;
    return Promise.resolve(result(text));
  });
  await expect(
    withAuthScope(deps, ctx, anonymous, () => authClient().query(queryText)),
  ).rejects.toBe(failure);
  expect(statements()).toEqual(['begin', 'context', queryText, 'rollback']);
  expect(release.mock.calls).toEqual([[false]]);
});

test('cancelling scopes on one pending promise keeps native VM context usage bounded', async () => {
  const gate = Promise.withResolvers<undefined>();
  const baseline = getHeapStatistics().number_of_native_contexts;
  try {
    for (let i = 0; i < 32; i++) {
      const { deps, ctx, release, statements } = fixture();
      const controller = new AbortController();
      const entered = Promise.withResolvers<undefined>();
      const scope = withAuthScope(
        deps,
        { ...ctx, signal: controller.signal },
        anonymous,
        () => {
          entered.resolve(undefined);
          return gate.promise;
        },
      );
      await entered.promise;
      controller.abort();
      await expect(scope).rejects.toBe(controller.signal.reason);
      expect(statements()).toEqual(['begin', 'context', 'rollback']);
      expect(release.mock.calls).toEqual([[false]]);
    }
    expect(getHeapStatistics().number_of_native_contexts).toBeLessThanOrEqual(
      baseline + 1,
    );
  } finally {
    gate.resolve(undefined);
  }
});

/** Two awaited queries, as a library call makes them. */
async function libraryCall() {
  await authClient().query(queryText, ['first']);
  await authClient().query(queryText, ['second']);
  return 42;
}

test.each<[string, () => Promise<number>]>([
  ['an async function', async () => libraryCall()],
  ['a then()', () => Promise.resolve().then(libraryCall)],
  [
    'a promise constructor',
    () =>
      new Promise((resolve) => {
        resolve(libraryCall());
      }),
  ],
])('%s that returns pending work keeps the scope open', async (_from, fn) => {
  const { deps, ctx, query, release, statements } = fixture();
  query.mockImplementation(answerLater);
  await expect(withAuthScope(deps, ctx, anonymous, fn)).resolves.toBe(42);
  expect(statements()).toEqual([
    'begin',
    'context',
    queryText,
    queryText,
    'commit',
  ]);
  expect(release.mock.calls).toEqual([[false]]);
});

test('a callback that throws synchronously leaves its detached work no access', async () => {
  const { deps, ctx, statements } = fixture();
  const failure = new Error('synthetic callback failure');
  let late: Promise<void> | undefined;
  await expect(
    withAuthScope(deps, ctx, anonymous, () => {
      const db = authClient();
      late = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
        expect(authClient).toThrow(outside);
        expect(() => db.query(queryText)).toThrow(outside);
      });
      throw failure;
    }),
  ).rejects.toBe(failure);
  await late;
  expect(statements()).toEqual(['begin', 'context', 'rollback']);
});

test.each(['begin', 'context'])(
  'cancellation during %s rolls back without running the callback',
  async (step) => {
    const { deps, ctx, query, release, statements } = fixture();
    const controller = new AbortController();
    const gone = new Error('synthetic disconnect');
    query.mockImplementation((text) => {
      if (text === step || (step === 'context' && text.includes('set_config')))
        controller.abort(gone);
      return Promise.resolve(result(text));
    });
    const fn = vi.fn(() => Promise.resolve());
    await expect(
      withAuthScope(deps, { ...ctx, signal: controller.signal }, anonymous, fn),
    ).rejects.toBe(gone);
    expect(fn).not.toHaveBeenCalled();
    expect(statements()).toEqual(
      step === 'begin'
        ? ['begin', 'rollback']
        : ['begin', 'context', 'rollback'],
    );
    expect(release.mock.calls).toEqual([[false]]);
  },
);

test('cancellation after the callback settles but before commit rolls back', async () => {
  const { deps, ctx, release, statements } = fixture();
  const controller = new AbortController();
  const gone = new Error('synthetic disconnect');
  const done = Promise.withResolvers<number>();
  const scope = withAuthScope(
    deps,
    { ...ctx, signal: controller.signal },
    anonymous,
    () => {
      setImmediate(() => {
        done.resolve(42);
        queueMicrotask(() => {
          controller.abort(gone);
        });
      });
      return done.promise;
    },
  );
  await expect(scope).rejects.toBe(gone);
  expect(statements()).toEqual(['begin', 'context', 'rollback']);
  expect(release.mock.calls).toEqual([[false]]);
});

test.each(['commit', 'reject', 'throw', 'abort'])(
  'no abort listener outlives a scope that ends by %s',
  async (end) => {
    const { deps, ctx } = fixture();
    const controller = new AbortController();
    const failure = new Error('synthetic failure');
    const scope = withAuthScope(
      deps,
      { ...ctx, signal: controller.signal },
      anonymous,
      () => {
        if (end === 'throw') throw failure;
        if (end === 'reject') return Promise.reject(failure);
        if (end === 'abort') {
          setImmediate(() => {
            controller.abort(failure);
          });
          return new Promise<number>(() => undefined);
        }
        return libraryCall();
      },
    );
    if (end === 'commit') await expect(scope).resolves.toBe(42);
    else await expect(scope).rejects.toBe(failure);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  },
);

describe('on PostgreSQL', () => {
  const PERSON = '01920000-0000-7000-8000-0000000000b1';
  const write = () =>
    authClient().query(
      'update person set hide_declined_events = true where id = $1',
      [PERSON],
    );

  async function database(freshDb: FreshDb) {
    const migrator = await freshDb.migrator();
    await migrator.query('select set_config($1, $2, false)', [
      SESSION_SETTINGS.now,
      encodeInstant(SYNTHETIC_NOW),
    ]);
    await migrator.query(
      'insert into person (id, given_name, hide_declined_events) values ($1, $2, false)',
      [PERSON, 'Synthetic'],
    );
    const pool = freshDb.appPool({ max: 1 });
    const lost = vi.fn();
    pool.on('connect', (client) => client.on('error', lost));
    const written = async () => {
      const { rows } = await migrator.query<Record<string, unknown>>(
        `select actor_kind, actor_id, request_id, new_row -> 'hide_declined_events' as value
         from global_audit_log where row_id = $1 and op = 'update'`,
        [PERSON],
      );
      const person = await migrator.query<{ value: boolean }>(
        'select hide_declined_events as value from person where id = $1',
        [PERSON],
      );
      return { value: person.rows[0]?.value, audit: rows };
    };
    const { ctx } = fixture();
    return { pool, ctx, lost, written };
  }

  dbTest.for([anonymous, person])(
    'commits a write with its audit row for a $kind actor',
    async (actor, { freshDb }) => {
      const { pool, ctx, written } = await database(freshDb);
      await withAuthScope({ pool }, ctx, actor, write);
      expect(await written()).toEqual({
        value: true,
        audit: [
          {
            actor_kind: actor.kind,
            actor_id: actor.kind === 'person' ? SYNTHETIC_ACTOR : null,
            request_id: ctx.requestId,
            value: true,
          },
        ],
      });
      expect(pool.idleCount).toBe(1);
    },
  );

  dbTest(
    'a failure after a write leaves neither the change nor its audit row, and a usable client',
    async ({ freshDb }) => {
      const { pool, ctx, written } = await database(freshDb);
      const failure = new Error('synthetic failure');
      const failures: [() => Promise<unknown>, string][] = [
        [
          async () => {
            await write();
            throw failure;
          },
          failure.message,
        ],
        [
          async () => {
            await write();
            await authClient()
              .query('select 1/0')
              .catch(() => undefined);
          },
          'auth transaction did not commit',
        ],
        [
          async () => {
            await authClient().query('select 1');
            void write();
          },
          'unfinished auth database query',
        ],
        [
          () => {
            const done = write();
            void done.then(write);
            return done;
          },
          'unfinished auth database query',
        ],
      ];
      for (const [fn, message] of failures) {
        await expect(
          withAuthScope({ pool }, ctx, anonymous, fn),
        ).rejects.toThrow(message);
        expect(await written()).toEqual({ value: false, audit: [] });
        expect([pool.totalCount, pool.idleCount]).toEqual([1, 1]);
      }
    },
  );

  dbTest(
    'a lost connection rejects, and the pool discards the client',
    async ({ freshDb }) => {
      const { pool, ctx, lost, written } = await database(freshDb);
      const other = await freshDb.app();
      await expect(
        withAuthScope({ pool }, ctx, anonymous, async () => {
          await write();
          const { rows } = await authClient().query<{ pid: number }>(
            'select pg_backend_pid() as pid',
          );
          await other.query('select pg_terminate_backend($1)', [rows[0]?.pid]);
          await vi.waitFor(() => {
            expect(lost).toHaveBeenCalled();
          });
          await write();
        }),
      ).rejects.toThrow();
      expect(pool.totalCount).toBe(0);
      expect(await written()).toEqual({ value: false, audit: [] });
      await withAuthScope({ pool }, ctx, anonymous, write);
      expect((await written()).value).toBe(true);
    },
  );
});
