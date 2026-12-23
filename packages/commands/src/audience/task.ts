// The per-org refresh job (#40), apart from its handler so the trigger hook can enqueue it without
// loading any command.
import { defineTask } from '../jobs.ts';
import { z } from 'zod';

export const refreshOrgTask = defineTask('audience.refresh_org', {
  orgId: z.uuid(),
});

/** One pending refresh per org: a burst of changes keeps the first job's `run_at`. */
export const refreshOrgJobOptions = (orgId: string) =>
  ({
    jobKey: `audience.refresh_org:${orgId}`,
    jobKeyMode: 'preserve_run_at',
  }) as const;
