// Extension points for #114 (the `system` actor and job enqueueing). Internal to @tactus/commands:
// the package root doesn't export this file, and a structure test fails if anything outside
// packages/commands/src/ imports it, so no app code can skip `authorize`.
import type { ClientBase } from 'pg';
import type { CommandContext, HandlerContext } from './context.ts';
import type { CommandDefinition, CommandTx } from './define.ts';

export interface Extensions {
  /** Run at step 2 of `runCommand()`, before connecting. Throw to refuse. */
  readonly preConnectChecks: ((
    command: CommandDefinition,
    ctx: CommandContext,
  ) => void)[];
  /** When it returns true, `runCommand()` skips the command's `authorize`. */
  authorizeOverride:
    ((command: CommandDefinition, ctx: CommandContext) => boolean) | null;
  /** Mixed into the `CommandTx` at step 6. */
  readonly txOperations: ((
    tx: CommandTx,
    client: ClientBase,
    ctx: HandlerContext,
  ) => Partial<CommandTx>)[];
  /**
   * Run after the handler, once for each org it emitted events in, with that org as the tenant and
   * the events' types (#40).
   */
  readonly postHandlerHooks: ((
    tx: CommandTx,
    ctx: HandlerContext,
    orgId: string,
    types: readonly string[],
  ) => Promise<void>)[];
}

export const extensions: Extensions = {
  preConnectChecks: [],
  authorizeOverride: null,
  txOperations: [],
  postHandlerHooks: [],
};
