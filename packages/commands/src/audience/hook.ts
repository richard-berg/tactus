// The refresh trigger (#40) queues an org refresh in the command transaction.
import { eventDefinitions } from '@tactus/domain';
import { extensions } from '../internal.ts';
import { refreshOrgJobOptions, refreshOrgTask } from './task.ts';

/** How long after the first change of a burst the refresh runs. */
const DEBOUNCE_SECONDS = 10;

/** Neither a refresh itself nor an outbox-only replay changes an audience input. */
const triggers = new Set(
  eventDefinitions
    .map((definition) => definition.type)
    .filter(
      (type) =>
        type !== 'audience.membership_changed' &&
        type !== 'scheduled_run.replayed',
    ),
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
