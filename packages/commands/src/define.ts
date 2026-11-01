import type { schema } from '@tactus/db';
import type { DomainEvent } from '@tactus/domain';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { z } from 'zod';
import type { HandlerContext } from './context.ts';

export type Schema = typeof schema;

/** A Drizzle transaction on the command's connection, plus the command operations. #114 adds `enqueue()`. */
export type CommandTx<E extends { type: string } = DomainEvent> =
  NodePgDatabase<Schema> & {
    /** Appends a domain event in the current tenant, with the next `seq`. */
    emit(event: E): Promise<void>;
    /** Platform commands only: run `fn` with `orgId` as the tenant, then clear it. Not nestable. */
    forOrg<T>(
      orgId: string,
      fn: (tx: CommandTx<E>, ctx: HandlerContext) => Promise<T>,
    ): Promise<T>;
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
  readonly input: z.ZodType<I>;
  /** Runs inside the transaction, after the session context is set. Throw `CommandForbidden` to refuse. */
  authorize(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<void>;
  handler(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<O>;
  /** For derived or bookkeeping writes only, such as #40's refresh status. */
  readonly allowNoEvent: boolean;
}

export interface CommandSpec<
  T extends string,
  I,
  O,
  E extends { type: string },
> {
  type: T;
  scope: CommandScope;
  input: z.ZodType<I>;
  authorize(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<void>;
  handler(tx: CommandTx<E>, ctx: HandlerContext, input: I): Promise<O>;
  allowNoEvent?: boolean;
}

/**
 * Defines a command. `authorize` is required, so no command can forget it. Add every product
 * command to `commands` in `src/registry.ts`; a structure test fails otherwise.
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
  return { ...spec, [COMMAND]: true, allowNoEvent: spec.allowNoEvent ?? false };
}

export function isCommandDefinition(
  value: unknown,
): value is CommandDefinition {
  return typeof value === 'object' && value !== null && COMMAND in value;
}
