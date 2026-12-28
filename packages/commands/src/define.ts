import { isSystemPurpose, type schema, type SystemPurpose } from '@tactus/db';
import type { DomainEvent } from '@tactus/domain';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { z } from 'zod';
import type { HandlerContext } from './context.ts';
import type { EnqueueOptions, TaskDefinition } from './jobs.ts';

export type Schema = typeof schema;

/** A Drizzle transaction on the command's connection, plus the command operations. */
export type CommandTx<E extends { type: string } = DomainEvent> =
  NodePgDatabase<Schema> & {
    /** Appends a domain event in the current tenant, with the next `seq`. */
    emit(event: E): Promise<void>;
    /** Platform commands only: run `fn` with `orgId` as the tenant, then clear it. Not nestable. */
    forOrg<T>(
      orgId: string,
      fn: (tx: CommandTx<E>, ctx: HandlerContext) => Promise<T>,
    ): Promise<T>;
    /**
     * Enqueues one job in this transaction (#114), so it exists only if the command commits. The
     * job carries the current tenant, the actor, the request ID, and the source in a `JobEnvelope`.
     * Throws `CommandMisuseError` if the payload fails the task's schema or an option is invalid.
     */
    enqueue<S extends z.ZodRawShape>(
      task: TaskDefinition<string, S>,
      payload: z.input<z.ZodObject<S>>,
      options?: EnqueueOptions,
    ): Promise<void>;
  };

export type CommandScope = 'org' | 'platform';

const COMMAND = Symbol.for('tactus.command');

/** `<area>.<verb>` in lower snake case, such as `production.create`. */
export const COMMAND_TYPE_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

// Methods (not function-typed properties) so a definition with specific types is assignable to the
// registry's `CommandDefinition`.
export interface CommandDefinition<
  T extends string = string,
  I = unknown,
  O = unknown,
  E extends { type: string } = { type: string },
> {
  readonly [COMMAND]: true;
  readonly type: T;
  readonly scope: CommandScope;
  readonly wipeIsolation?: true;
  readonly input: z.ZodType<I>;
  /** Runs inside the transaction, after the session context is set. Throw `CommandForbidden` to refuse. */
  authorize(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<void>;
  handler(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<O>;
  /** For derived or bookkeeping writes only, such as #40's refresh status. */
  readonly allowNoEvent: boolean;
  /** The `system` purposes that may run this command, skipping `authorize` (#114). Usually empty. */
  readonly system: readonly SystemPurpose[];
}

export interface CommandSpec<
  T extends string,
  I,
  O,
  E extends { type: string },
> {
  type: T;
  scope: CommandScope;
  /** Org wipes need a single snapshot from the start of the transaction. */
  wipeIsolation?: true;
  input: z.ZodType<I>;
  authorize(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<void>;
  handler(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<O>;
  allowNoEvent?: boolean;
  /**
   * The `system` actor purposes this command accepts, such as `seed.synthetic` or
   * `job.audience.refresh_org`. A listed purpose skips `authorize`: the list is the authorization.
   * Without one, the command refuses every `system` actor.
   */
  system?: readonly SystemPurpose[];
}

/**
 * Defines a command. `authorize` is required, so no command can forget it. Add every product
 * command to `commands` in `src/registry.ts`; a structure test fails otherwise. Throws a
 * `TypeError` on a malformed type or `system` purpose.
 */
export function defineCommand<
  T extends string,
  I,
  O,
  E extends { type: string } = DomainEvent,
>(spec: CommandSpec<T, I, O, E>): CommandDefinition<T, I, O, E> {
  if (!COMMAND_TYPE_PATTERN.test(spec.type)) {
    throw new TypeError(
      'command type must be <area>.<verb> in lower snake case',
    );
  }
  if (spec.wipeIsolation && spec.scope !== 'org') {
    throw new TypeError('wipe isolation requires an org command');
  }
  const system = Object.freeze([...(spec.system ?? [])]);
  if (!system.every(isSystemPurpose)) {
    throw new TypeError(
      'system purposes must be dot-separated lower snake case, at most 64 characters',
    );
  }
  return {
    ...spec,
    [COMMAND]: true,
    allowNoEvent: spec.allowNoEvent ?? false,
    system,
  };
}

export function isCommandDefinition(
  value: unknown,
): value is CommandDefinition {
  return typeof value === 'object' && value !== null && COMMAND in value;
}
