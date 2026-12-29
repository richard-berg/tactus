import { FixedClock, type Temporal } from '@tactus/clock';
import {
  schema,
  setSessionContext,
  uuidv7,
  type SessionContext,
} from '@tactus/db';
import { domainEventSchema } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ClientBase, PoolClient } from 'pg';
import type { z } from 'zod';
import type { CommandContext, HandlerContext } from './context.ts';
import type { CommandDefinition, CommandTx, Schema } from './define.ts';
import {
  CommandConflictError,
  CommandError,
  CommandForbidden,
  CommandInputError,
  CommandMisuseError,
  CommandRejected,
  CommandWithoutEventError,
  TimeTravelActiveError,
} from './errors.ts';
import { extensions } from './internal.ts';
import { postgresError, UNIQUE_VIOLATION } from './pg-error.ts';
// #114's extensions: the `system` opt-in and `tx.enqueue()`. Loaded with the runner, so every
// `runCommand()` applies them.
import './jobs.ts';
import './system-purposes.ts';
// #40's trigger hook: a command's events enqueue its org's audience refresh.
import './audience/hook.ts';

const EXCLUSION_VIOLATION = '23P01';

function sessionContext(
  ctx: Pick<CommandContext, 'orgId' | 'actor' | 'requestId'>,
  now: Temporal.Instant,
): SessionContext {
  const { orgId, requestId } = ctx;
  return ctx.actor.kind === 'anonymous' || ctx.actor.kind === 'system'
    ? { orgId, actor: ctx.actor, requestId, now }
    : { orgId, actor: ctx.actor, requestId, now };
}

const setTenant = (client: ClientBase, orgId: string) =>
  client.query('select set_config($1, $2, true)', ['tactus.org_id', orgId]);

function mapError(error: unknown): unknown {
  // A diagnostic cause cannot change an already classified command error.
  if (error instanceof CommandError) return error;
  const pg = postgresError(error);
  if (pg?.code === UNIQUE_VIOLATION)
    return new CommandConflictError(pg.constraint);
  if (pg?.code === EXCLUSION_VIOLATION) {
    return new CommandRejected('fact_overlap', {
      status: 409,
      problemDetails:
        pg.constraint === undefined ? {} : { constraint: pg.constraint },
    });
  }
  return error;
}

/**
 * A writer can be suspended outside Postgres when its job expires. Disconnect
 * the transaction on abort and revoke every query path (including prepared
 * Drizzle queries, emit and enqueue) before releasing the pool client.
 */
async function transactionWork<T>(
  client: PoolClient,
  signal: AbortSignal | undefined,
  work: (connection: PoolClient) => Promise<T>,
): Promise<T> {
  if (!signal) return work(client);
  signal.throwIfAborted();
  const query = Proxy.revocable(client.query.bind(client), {});
  const connection = Object.create(client, {
    query: { value: query.proxy },
  }) as PoolClient;
  const stopped = Promise.withResolvers<never>();
  const abort = () => {
    query.revoke();
    stopped.reject(signal.reason);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work(connection), stopped.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
    query.revoke();
  }
}

/**
 * Runs a command (ADR-022): refuses under time travel, validates the input, then, in one
 * transaction with the session context set from one instant, authorizes it and runs its handler.
 * State and domain events commit or roll back together. It doesn't retry and logs nothing.
 */
export async function runCommand<I, O, E extends { type: string }>(
  pool: { connect(): Promise<PoolClient> },
  ctx: CommandContext,
  command: CommandDefinition<string, I, O, E>,
  input: unknown,
  options: {
    events?: z.ZodType<E>;
    signal?: AbortSignal | undefined;
    replayMailer?: NonNullable<HandlerContext['replayMailer']>;
    templateTestMail?: NonNullable<HandlerContext['templateTestMail']>;
    job?: NonNullable<HandlerContext['job']>;
    reports?: NonNullable<HandlerContext['reports']>;
  } = {},
): Promise<O> {
  // 1. Invariant 16: before parsing, connecting, or reading the clock.
  if (ctx.timeTravel !== null) throw new TimeTravelActiveError();

  // 2.
  if (command.scope === 'org' && ctx.orgId === null) {
    throw new CommandMisuseError('scope_needs_org');
  }
  if (command.scope === 'platform' && ctx.orgId !== null) {
    throw new CommandMisuseError('scope_forbids_org');
  }
  const registered = command as unknown as CommandDefinition;
  for (const check of extensions.preConnectChecks) check(registered, ctx);

  // 3. Zod's paths and codes only: its messages can quote the input.
  const parsed = command.input.safeParse(input);
  if (!parsed.success) {
    throw new CommandInputError(
      parsed.error.issues.map((issue) => ({
        path: issue.path.filter(
          (key): key is string | number => typeof key !== 'symbol',
        ),
        code: issue.code,
      })),
    );
  }

  // 4. The one read of the caller's clock.
  const now = ctx.clock.now();
  const handlerCtx: HandlerContext = {
    requestId: ctx.requestId,
    actor: ctx.actor,
    orgId: ctx.orgId,
    source: ctx.source,
    ...(ctx.imports === undefined ? {} : { imports: ctx.imports }),
    ...(options.replayMailer && { replayMailer: options.replayMailer }),
    ...(options.templateTestMail && {
      templateTestMail: options.templateTestMail,
    }),
    ...(options.job && { job: options.job }),
    ...(options.reports && { reports: options.reports }),
    clock: new FixedClock(now),
    now,
  };
  // Without `options.events`, E is the default `DomainEvent`.
  const eventSchema = (options.events ?? domainEventSchema) as z.ZodType<E>;

  // 5.
  options.signal?.throwIfAborted();
  const client = await pool.connect();
  let destroy = false;
  try {
    options.signal?.throwIfAborted();
    // The state and history deletes in a wipe must see the same committed rows.
    await client.query(
      command.scope === 'org' && command.wipeIsolation
        ? 'begin isolation level repeatable read'
        : 'begin',
    );
    try {
      const result = await transactionWork(
        client,
        options.signal,
        async (connection) => {
          await setSessionContext(connection, sessionContext(ctx, now));
          const tx = commandTx(connection, command, handlerCtx, eventSchema);

          // 6.
          if (extensions.authorizeOverride?.(registered, ctx) !== true) {
            await command.authorize(tx, handlerCtx, parsed.data);
          }
          const result = await command.handler(tx, handlerCtx, parsed.data);
          await runPostHandlerHooks(connection, command.scope, tx, handlerCtx);

          // 7. Invariant 41: an org command that wrote must have emitted.
          if (
            command.scope === 'org' &&
            !command.allowNoEvent &&
            tx.emitted() === 0
          ) {
            const { rows } = await connection.query<{ wrote: boolean }>(
              'select pg_current_xact_id_if_assigned() is not null as wrote',
            );
            if (rows[0]?.wrote === true) throw new CommandWithoutEventError();
          }
          return result;
        },
      );

      // 8.
      options.signal?.throwIfAborted();
      await client.query('commit');
      return result;
    } catch (error) {
      // 9.
      // A cancelled query might still be in flight. Discarding this connection
      // rolls back the transaction without waiting behind that query.
      if (options.signal?.aborted) destroy = true;
      else
        await client.query('rollback').catch(() => {
          destroy = true;
        });
      throw mapError(error);
    }
  } finally {
    client.release(destroy);
  }
}

type InternalTx<E extends { type: string }> = CommandTx<E> & {
  emitted(): number;
  /** The types of the events emitted in each org. */
  emittedByOrg(): ReadonlyMap<string, readonly string[]>;
};

/** A platform command's tenant is clear outside `forOrg()`, so each org is set for its hooks. */
async function runPostHandlerHooks<E extends { type: string }>(
  client: PoolClient,
  scope: CommandDefinition['scope'],
  tx: InternalTx<E>,
  handlerCtx: HandlerContext,
): Promise<void> {
  for (const [orgId, types] of tx.emittedByOrg()) {
    if (scope === 'platform') await setTenant(client, orgId);
    for (const hook of extensions.postHandlerHooks) {
      await hook(
        tx as unknown as CommandTx,
        { ...handlerCtx, orgId },
        orgId,
        types,
      );
    }
    if (scope === 'platform') await setTenant(client, '');
  }
}

function commandTx<E extends { type: string }>(
  client: PoolClient,
  command: CommandDefinition<string, unknown, unknown, E>,
  handlerCtx: HandlerContext,
  eventSchema: z.ZodType<E>,
): InternalTx<E> {
  const db = drizzle({ client, schema });
  let seq = 0;
  let tenant = command.scope === 'org' ? handlerCtx.orgId : null;
  let inForOrg = false;
  const emittedByOrg = new Map<string, string[]>();

  const emit = async (event: E): Promise<void> => {
    if (tenant === null) throw new CommandMisuseError('emit_without_tenant');
    const parsed = eventSchema.safeParse(event);
    if (!parsed.success) throw new CommandMisuseError('invalid_event');
    const { type, ...payload } = parsed.data;
    seq += 1;
    const actor = handlerCtx.actor;
    await db.insert(schema.domainEvent).values({
      orgId: tenant,
      id: uuidv7(handlerCtx.clock),
      type,
      payload,
      source: handlerCtx.source,
      command: command.type,
      seq,
      actorKind: actor.kind,
      actorId: 'id' in actor ? actor.id : null,
      actorPurpose: actor.kind === 'system' ? actor.purpose : null,
      requestId: handlerCtx.requestId,
      xactId: sql`pg_current_xact_id()::text::bigint`,
      occurredAt: handlerCtx.now,
    });
    emittedByOrg.set(tenant, [...(emittedByOrg.get(tenant) ?? []), type]);
  };

  const forOrg = async <T>(
    orgId: string,
    fn: (tx: CommandTx<E>, ctx: HandlerContext) => Promise<T>,
  ): Promise<T> => {
    if (command.scope === 'org') {
      throw new CommandMisuseError('for_org_in_org_command');
    }
    if (inForOrg) throw new CommandMisuseError('nested_for_org');
    inForOrg = true;
    tenant = orgId;
    const clear = async () => {
      tenant = null;
      inForOrg = false;
      await setTenant(client, '');
    };
    try {
      await setTenant(client, orgId);
      const result = await fn(tx, { ...handlerCtx, orgId });
      await clear();
      return result;
    } catch (error) {
      // If the transaction is aborted, clearing fails too; the rollback discards the tenant anyway.
      await clear().catch(() => undefined);
      throw error;
    }
  };

  // `enqueue()` comes from #114's tx operation (jobs.ts), mixed in below.
  const tx = Object.assign(db, {
    emit,
    forOrg,
    emitted: () => seq,
    emittedByOrg: () => emittedByOrg,
  }) as unknown as InternalTx<E>;
  for (const operation of extensions.txOperations) {
    Object.assign(
      tx,
      operation(tx as unknown as CommandTx, client, handlerCtx),
    );
  }
  return tx;
}

/**
 * Runs `fn` with the session context set and one database snapshot across all its reads.
 * Under time travel the transaction is also `READ ONLY`.
 */
export async function withReadTransaction<T>(
  pool: { connect(): Promise<PoolClient> },
  ctx: Pick<
    CommandContext,
    'clock' | 'wallClock' | 'timeTravel' | 'requestId' | 'actor' | 'orgId'
  >,
  fn: (db: NodePgDatabase<Schema>) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const client = await pool.connect();
  let destroy = false;
  try {
    signal?.throwIfAborted();
    await client.query(
      ctx.timeTravel === null
        ? 'begin isolation level repeatable read'
        : 'begin isolation level repeatable read, read only',
    );
    try {
      const result = await transactionWork(
        client,
        signal,
        async (connection) => {
          await setSessionContext(
            connection,
            sessionContext(ctx, ctx.wallClock.now()),
          );
          return fn(drizzle({ client: connection, schema }));
        },
      );
      signal?.throwIfAborted();
      await client.query('commit');
      return result;
    } catch (error) {
      if (signal?.aborted) destroy = true;
      else
        await client.query('rollback').catch(() => {
          destroy = true;
        });
      throw error;
    }
  } finally {
    client.release(destroy);
  }
}

export { CommandForbidden };
