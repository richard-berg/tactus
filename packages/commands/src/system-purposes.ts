// The per-command `system` opt-in (#114, C5), registered on #28's extension points. run.ts imports
// this module, so every `runCommand()` applies it.
import type { CommandContext } from './context.ts';
import type { CommandDefinition } from './define.ts';
import { CommandForbidden } from './errors.ts';
import { extensions } from './internal.ts';

/** Whether `command` lists the `system` actor's purpose. */
function listsPurpose(
  command: CommandDefinition,
  ctx: CommandContext,
): boolean {
  return (
    ctx.actor.kind === 'system' && command.system.includes(ctx.actor.purpose)
  );
}

// A system actor runs only commands that list its purpose. Commands with no list accept none.
extensions.preConnectChecks.push((command, ctx) => {
  if (ctx.actor.kind === 'system' && !listsPurpose(command, ctx)) {
    throw new CommandForbidden();
  }
});

// The list is the authorization: a listed purpose skips `authorize`.
extensions.authorizeOverride = listsPurpose;
