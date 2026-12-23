// The refresh trigger (#40): a command that emitted a product event enqueues its org's refresh, in
// its own transaction. run.ts imports this module, so every `runCommand()` applies it.
import { eventDefinitions } from '@tactus/domain';
import { extensions } from '../internal.ts';
import { refreshOrgJobOptions, refreshOrgTask } from './task.ts';

/** How long after the first change of a burst the refresh runs. */
const DEBOUNCE_SECONDS = 10;

/** Every product event but the refresh's own, so a refresh can't trigger another. */
const triggers = new Set(
  eventDefinitions
    .map((definition) => definition.type)
    .filter((type) => type !== 'audience.membership_changed'),
);

extensions.postHandlerHooks.push(async (tx, ctx, orgId, types) => {
  if (!types.some((type) => triggers.has(type))) return;
  await tx.enqueue(
    refreshOrgTask,
    { orgId },
    {
      ...refreshOrgJobOptions(orgId),
      runAt: ctx.now.add({ seconds: DEBOUNCE_SECONDS }),
    },
  );
});
